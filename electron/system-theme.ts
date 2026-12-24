import { ChildProcess, exec, spawn } from 'child_process';
import { existsSync, FSWatcher, watch } from 'fs';
import { readFile } from 'fs/promises';
import { homedir } from 'os';
import * as path from 'path';
import { createInterface, Interface } from 'readline';
import { promisify } from 'util';
import { BrowserWindow, ipcMain, nativeTheme } from 'electron';
import electronLog from 'electron-log/main';
import { IPC } from './shared-with-frontend/ipc-events.const';
import {
  OsColorScheme,
  parseOsColorSchemePayload,
} from './shared-with-frontend/os-color-scheme.model';
import {
  decodePortalColorScheme,
  parsePortalReadOneOutput,
  PortalColorScheme,
} from './portal-color-scheme.util';
import { deriveOmarchyScheme, parseColorsToml } from './omarchy-colors.util';
import { syncTitleBarOverlay } from './main-window';
import { setIndicatorShouldUseDarkColors } from './indicator';

const log = electronLog.scope('SystemTheme');
const execAsync = promisify(exec);

// --- Linux: XDG settings portal color scheme -------------------------------
// On Linux, Electron reads the desktop color scheme once and ignores later
// portal changes (upstream electron/electron#48736). Resolve `system` from
// the portal directly and write the result into `nativeTheme.themeSource`,
// so Chromium's matchMedia in the renderer, the window chrome and
// `nativeTheme.on('updated')` all keep working on top of it.

const PORTAL_DEST = 'org.freedesktop.portal.Desktop';
const PORTAL_PATH = '/org/freedesktop/portal/desktop';
const PORTAL_READ_ONE = 'org.freedesktop.portal.Settings.ReadOne';
const PORTAL_APPEARANCE_NS = 'org.freedesktop.appearance';
const PORTAL_KEY = 'color-scheme';

// An unexpectedly exited monitor restarts with a capped backoff; a monitor
// that never ran (gdbus missing) stays degraded instead of spinning on a
// binary that cannot work.
const PORTAL_MONITOR_RESTART_DELAY_MS = 2000;
const PORTAL_MONITOR_RESTART_MAX_DELAY_MS = 30000;
const PORTAL_MONITOR_KILL_TIMEOUT_MS = 1000;
// A monitor that survived this long without exiting is healthy: its exit
// (crash, bus restart) is an isolated event, not a crash loop, so the
// restart backoff resets instead of growing.
const PORTAL_MONITOR_HEALTHY_RUNTIME_MS = 60000;

// --- Linux: omarchy theme palette ------------------------------------------
// Omarchy 4 keeps the active theme under XDG state, Omarchy 3 under config.
// When both exist the state directory is authoritative (see
// pickOmarchyCurrentDir): watching both would let the legacy source win at
// startup. The palette lives at `<current>/theme/colors.toml`.
const OMARCHY_CURRENT_DIRS = ['.local/state/omarchy/current', '.config/omarchy/current'];
// One save usually bursts several fs.watch events; editors also replace
// files atomically (write temp + rename), so we watch the directory and
// debounce the read.
const OMARCHY_REREAD_DEBOUNCE_MS = 300;

const execTimeoutOpts = { timeout: 3000 };

interface OmarchyWatcherEntry {
  watcher: FSWatcher;
  timer?: NodeJS.Timeout;
  hasWarnedParseError: boolean;
}

let isInitialized = false;
let isDisposed = false;
let pusher: OsColorSchemePusher | null = null;
let omarchyPalette: OsColorScheme | null = null;
let portalMonitorChild: ChildProcess | null = null;
let portalMonitorRestartTimer: NodeJS.Timeout | null = null;
let portalMonitorRestartDelayMs = PORTAL_MONITOR_RESTART_DELAY_MS;
const omarchyParentWatchers = new Map<string, FSWatcher>();
const omarchyWatchers = new Map<string, OmarchyWatcherEntry>();
// Monotonic guard for omarchy palette reads: reads and publishes are async,
// so a completion older than the newest read must not publish a stale
// palette. Bumped both when a read starts and when a new one is scheduled
// (scheduleOmarchyReread): a read in flight across a theme-directory
// replacement is superseded before the replacement's read has even started,
// and its missing-file/invalid-content completion must neither publish nor
// settle the initial-lookup gate. Kept separate from the pusher's request
// generation on purpose — a readiness push must never invalidate an
// in-flight palette read.
let omarchyReadSeq = 0;

// --- Initial palette lookup gate (Linux) ------------------------------------
//
// The renderer treats ANY pushed payload as definitive OS-theme discovery,
// and portal discovery and palette discovery start concurrently (the initial
// palette read is debounced by OMARCHY_REREAD_DEBOUNCE_MS). An early
// isDark-only push in that window would settle the renderer's discovery
// without a palette; with stored matching on, its required-mode enforcement
// then persists the wrong mode and a later palette cannot undo the write.
// While the initial lookup is outstanding, the pusher therefore withholds
// isDark-only payloads; a palette publication settles the gate first and
// pushes palette-bearing, which is never withheld.
let isInitialPaletteLookupOutstanding = false;

/**
 * One-shot: the initial palette lookup settled — a palette was published
 * (by the caller, before this runs) or its absence was confirmed. Releases
 * any isDark-only payload the pusher withheld during the lookup.
 */
const settleInitialPaletteLookup = (): void => {
  if (!isInitialPaletteLookupOutstanding) return;
  isInitialPaletteLookupOutstanding = false;
  void pusher?.releaseHeldIsDarkOnlyPush();
};

// --- Renderer push: dedup + generation guard ---------------------------------
//
// The scheme is pushed on nativeTheme updates, omarchy palette changes and
// APP_READY. Two invariants shape the implementation:
//
// - Reload safety: the preload's push buffer belongs to the renderer document
//   and starts empty after a reload. Every readiness signal therefore
//   force-delivers the current payload, the dedup cache is invalidated on
//   readiness and it is only recorded after `webContents.send()` actually
//   handed the payload off — a suppressed or failed send must never count as
//   delivered.
// - Ordering: pushes await the Hyprland rounding read, so completions can
//   interleave (APP_READY, nativeTheme updates and fs events overlap). Each
//   request captures a generation; a completion older than the newest request
//   is discarded, which keeps a slow query from pushing a stale palette after
//   a newer one. The newest request is the one that reaches the renderer.
//
// Exported as a factory so system-theme.test.cjs can drive the real send
// path behind the electron module shim.

export interface OsColorSchemePusher {
  /** Build the current payload and push it (deduped unless `force`). */
  request: (opts?: { force?: boolean }) => Promise<void>;
  /**
   * The renderer (re)created its document: invalidate the dedup cache and
   * force-deliver the current payload.
   */
  onRendererReady: () => Promise<void>;
  /**
   * The initial palette lookup settled (a palette was found, or its absence
   * was confirmed): deliver an isDark-only payload withheld while the lookup
   * was outstanding, if one is waiting. See the hold comment below.
   */
  releaseHeldIsDarkOnlyPush: () => Promise<void>;
  /** Stop all delivery: outstanding generations can no longer send. */
  dispose: () => void;
}

export const createOsColorSchemePusher = ({
  getWin,
  getPalette,
  getIsDark,
  readRounding,
  isPaletteLookupOutstanding = (): boolean => false,
}: {
  getWin: () => BrowserWindow | undefined;
  /** Current omarchy palette (validated) — null pushes an isDark-only payload. */
  getPalette: () => OsColorScheme | null;
  getIsDark: () => boolean;
  readRounding: () => Promise<number | null>;
  /**
   * True while the initial omarchy palette lookup is still running (Linux
   * only; isDark-only pushes are withheld for that window, see below).
   */
  isPaletteLookupOutstanding?: () => boolean;
}): OsColorSchemePusher => {
  let lastSentPayloadJson: string | null = null;
  let requestSeq = 0;
  let isFactoryDisposed = false;
  // An isDark-only completion was withheld by the initial-lookup hold.
  let hasHeldIsDarkOnlyPush = false;
  // The withheld completion was a forced delivery (renderer readiness); the
  // release must stay forced or the fresh document would never receive it.
  let isForcedDeliveryPending = false;

  const send = (payload: OsColorScheme, force: boolean): void => {
    if (isFactoryDisposed) return;
    const win = getWin();
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
    const json = JSON.stringify(payload);
    if (!force && json === lastSentPayloadJson) return;
    try {
      // Record only after a real handoff: an early push (window not up yet)
      // stays uncached so the next APP_READY / 'updated' retries it. A thrown
      // send counts the same — uncached — and is swallowed because the
      // caller fire-and-forgets this promise and uncaught rejections are
      // fatal in the main process.
      win.webContents.send(IPC.OS_COLOR_SCHEME_CHANGED, payload);
    } catch (e) {
      log.debug('OS color scheme push failed:', e);
      return;
    }
    lastSentPayloadJson = json;
  };

  const buildAndSend = async (gen: number, force: boolean): Promise<void> => {
    const palette = getPalette();
    const isDark = getIsDark();
    if (!palette && isPaletteLookupOutstanding()) {
      // Hold: the renderer treats ANY pushed payload as definitive OS-theme
      // discovery, and the initial palette read is debounced, so an early
      // portal / nativeTheme 'updated' / APP_READY push could settle
      // discovery as isDark-only — with stored matching on, its required-
      // mode enforcement then persists the wrong mode, and a palette
      // arriving later cannot undo that write. Palette-bearing payloads
      // bypass the hold (they always settle discovery correctly). Releasing
      // re-reads the current state under a fresh generation, so the newest
      // state wins and any older in-flight completion is dropped.
      hasHeldIsDarkOnlyPush = true;
      if (force) isForcedDeliveryPending = true;
      return;
    }
    if (palette) {
      // The rounding read belongs to this request's generation.
      const rounding = await readRounding();
      // A newer request owns the renderer now — drop the stale completion.
      // Disposal invalidates generations too: nothing sends after it.
      if (isFactoryDisposed || gen !== requestSeq) return;
      if (rounding !== null) {
        palette.cornerRadius = rounding;
      }
    }
    send(palette ?? { isDark }, force);
  };

  // Callers fire-and-forget (`void pusher.request()`), and the app treats an
  // uncaught exception as fatal: a failed push must resolve, not reject.
  const guarded = (run: () => Promise<void>): Promise<void> =>
    run().catch((e) => log.debug('OS color scheme push failed:', e));

  return {
    request: ({ force } = {}): Promise<void> => {
      const gen = ++requestSeq;
      return guarded(() => buildAndSend(gen, force === true));
    },
    onRendererReady: (): Promise<void> => {
      // The renderer document changed: whatever it received before is gone.
      lastSentPayloadJson = null;
      const gen = ++requestSeq;
      return guarded(() => buildAndSend(gen, true));
    },
    releaseHeldIsDarkOnlyPush: (): Promise<void> => {
      if (!hasHeldIsDarkOnlyPush) return Promise.resolve();
      hasHeldIsDarkOnlyPush = false;
      const force = isForcedDeliveryPending;
      isForcedDeliveryPending = false;
      // The release is the newest request: it re-reads the current state
      // (which supersedes every held payload) and bumps the generation, so
      // an in-flight older completion cannot push after it.
      const gen = ++requestSeq;
      return guarded(() => buildAndSend(gen, force));
    },
    dispose: (): void => {
      // Bump the generation so a completion that already passed its awaits
      // (e.g. a pending rounding read) is discarded on resume.
      isFactoryDisposed = true;
      requestSeq++;
    },
  };
};

/**
 * Resolve and follow the underlying OS theme:
 *
 * - All platforms: `nativeTheme.on('updated')` re-syncs window chrome and the
 *   tray indicator icon and re-pushes the scheme payload to the renderer.
 * - Linux additionally resolves `system` from the XDG settings portal once
 *   (gdbus/dbus-send subprocess, like IdleTimeHandler) and live-watches it,
 *   and follows the omarchy theme palette from `colors.toml`.
 *
 * Torn down by `disposeSystemTheme` (start-app.ts `before-quit`).
 */
export const initSystemTheme = ({
  getWin,
}: {
  getWin: () => BrowserWindow | undefined;
}): void => {
  if (isInitialized || isDisposed) return;
  isInitialized = true;
  pusher = createOsColorSchemePusher({
    getWin,
    getPalette: (): OsColorScheme | null =>
      omarchyPalette ? parseOsColorSchemePayload(omarchyPalette) : null,
    getIsDark: () => nativeTheme.shouldUseDarkColors,
    readRounding: readHyprlandRounding,
    isPaletteLookupOutstanding: () => isInitialPaletteLookupOutstanding,
  });

  nativeTheme.on('updated', onNativeThemeUpdated);
  // The preload buffers pushes, so this can fire before Angular subscribes.
  ipcMain.on(IPC.APP_READY, onAppReady);

  if (process.platform !== 'linux') return;
  void initPortalScheme();
  initOmarchyPaletteWatcher();
};

const onNativeThemeUpdated = (): void => {
  const isDark = nativeTheme.shouldUseDarkColors;
  // Window chrome and tray icon follow the OS light/dark flip; the renderer
  // keeps its own matchMedia subscription (global-theme.service.ts).
  syncTitleBarOverlay(isDark);
  setIndicatorShouldUseDarkColors(isDark);
  // Re-push so a renderer that just (re)booted picks the palette up.
  void pusher?.request();
};

const onAppReady = (): void => {
  void pusher?.onRendererReady();
};

// --- Portal resolution + watcher (Linux) ------------------------------------

const applyPortalScheme = (scheme: PortalColorScheme): void => {
  if (nativeTheme.themeSource === scheme) return;
  log.info(`XDG portal color scheme resolved to '${scheme}'; syncing nativeTheme`);
  nativeTheme.themeSource = scheme;
};

const readPortalColorScheme = async (): Promise<PortalColorScheme | null> => {
  // Reads org.freedesktop.appearance color-scheme from the XDG settings portal.
  let command = [
    'gdbus call --session',
    `--dest ${PORTAL_DEST}`,
    `--object-path ${PORTAL_PATH}`,
    `--method ${PORTAL_READ_ONE}`,
    PORTAL_APPEARANCE_NS,
    PORTAL_KEY,
  ].join(' ');
  try {
    await execAsync('which gdbus', { timeout: 1000 });
  } catch {
    if (process.env.SNAP) {
      log.warn(
        'gdbus unavailable in snap environment, skipping portal color-scheme resolution to avoid libdbus mismatch',
      );
      return null;
    }
    command = [
      'dbus-send --session --print-reply',
      `--dest=${PORTAL_DEST}`,
      PORTAL_PATH,
      PORTAL_READ_ONE,
      `string:${PORTAL_APPEARANCE_NS}`,
      `string:${PORTAL_KEY}`,
    ].join(' ');
  }
  try {
    const result = await execAsync(command, execTimeoutOpts);
    return parsePortalReadOneOutput(result.stdout);
  } catch (e) {
    log.debug('XDG settings portal did not answer:', e);
    return null;
  }
};

const initPortalScheme = async (): Promise<void> => {
  const scheme = await readPortalColorScheme();
  // The read is async: quit can land while it is in flight, and applying
  // afterwards would resurrect theme state on a dying app.
  if (isDisposed) return;
  if (scheme) {
    applyPortalScheme(scheme);
  }
  startPortalMonitor();
};

// Bumped whenever a newer source of portal truth appears: a fresh monitor
// start begins a new reconciliation, a live monitor signal outranks any
// outstanding reconciliation read, and disposal invalidates everything. A
// slow reconciliation read whose generation no longer matches must not push
// stale state over a live signal.
let portalReconcileGen = 0;

/**
 * Re-read the portal setting once and apply it, guarded by the generation
 * captured at call time.
 */
const reconcilePortalScheme = async (gen: number): Promise<void> => {
  const scheme = await readPortalColorScheme();
  if (isDisposed || gen !== portalReconcileGen) return;
  // applyPortalScheme only acts on a change, so an unchanged setting is a
  // no-op (no renderer push for nothing).
  if (scheme) applyPortalScheme(scheme);
};

const startPortalMonitor = (): void => {
  if (isDisposed || portalMonitorChild) return;
  let child: ChildProcess;
  try {
    // gdbus only — dbus-send cannot monitor a bus. Without gdbus the value
    // resolved at startup stays until the next launch (degraded, not wrong).
    child = spawn(
      'gdbus',
      ['monitor', '--session', '--dest', PORTAL_DEST, '--object-path', PORTAL_PATH],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    );
  } catch (e) {
    log.warn('Could not start portal color-scheme watcher:', e);
    return;
  }
  portalMonitorChild = child;
  const monitorStartedAtMs = Date.now();
  // The monitor only reports changes: any scheme flip while it was down (or
  // before its first connect) is invisible to it. Re-read the setting once
  // on (re)connect so the downtime gap closes; a live signal that arrives
  // meanwhile bumps the generation and the stale read is dropped.
  const reconcileGen = ++portalReconcileGen;
  void reconcilePortalScheme(reconcileGen);
  // gdbus monitor emits one line per portal signal; readline keeps a
  // notification split across stdout chunks whole.
  let lines: Interface | null = null;
  if (child.stdout) {
    lines = createInterface({ input: child.stdout });
    lines.on('line', (line: string) => {
      // Readline stays attached until the child closes: a scheme line
      // buffered in stdout can surface after disposal (the child reference
      // is already dropped, the kill is still in flight). Only the live
      // monitor of a running app may act on its output.
      if (isDisposed || portalMonitorChild !== child) return;
      if (!line.includes(PORTAL_KEY) || !line.includes(PORTAL_APPEARANCE_NS)) {
        return;
      }
      const match = line.match(/uint32\s+(\d+)/);
      if (!match) return;
      const scheme = decodePortalColorScheme(parseInt(match[1], 10));
      if (!scheme) return;
      // A parsed scheme line is the only output that proves the monitor
      // works — reset the restart backoff here, not on every line (gdbus
      // monitor also prints startup banner lines, which would pin a
      // banner-and-exit crash loop at the minimum delay). The live signal
      // is also the newest portal truth: invalidate any outstanding
      // reconciliation read.
      portalMonitorRestartDelayMs = PORTAL_MONITOR_RESTART_DELAY_MS;
      portalReconcileGen++;
      applyPortalScheme(scheme);
    });
  }
  let failedToRun = false;
  child.on('error', (e) => {
    // Spawn/exec failure (e.g. gdbus missing): stay degraded rather than
    // looping on a binary that cannot work. Runtime exits go through 'close'.
    log.warn('Portal color-scheme watcher failed:', e);
    failedToRun = true;
  });
  child.on('close', () => {
    lines?.close();
    if (portalMonitorChild !== child) return; // disposed or replaced
    portalMonitorChild = null;
    // Sustained runtime without exiting means the monitor works: its exit
    // is an isolated event (bus restart, crash), so restart at the minimum
    // delay instead of growing the backoff.
    if (Date.now() - monitorStartedAtMs >= PORTAL_MONITOR_HEALTHY_RUNTIME_MS) {
      portalMonitorRestartDelayMs = PORTAL_MONITOR_RESTART_DELAY_MS;
    }
    if (failedToRun) return;
    schedulePortalMonitorRestart();
  });
};

const schedulePortalMonitorRestart = (): void => {
  if (isDisposed || portalMonitorRestartTimer) return;
  log.debug('Portal color-scheme monitor exited unexpectedly; restarting it');
  portalMonitorRestartTimer = setTimeout(() => {
    portalMonitorRestartTimer = null;
    startPortalMonitor();
  }, portalMonitorRestartDelayMs);
  portalMonitorRestartTimer.unref();
  portalMonitorRestartDelayMs = Math.min(
    portalMonitorRestartDelayMs * 2,
    PORTAL_MONITOR_RESTART_MAX_DELAY_MS,
  );
};

// --- Omarchy palette watcher (Linux) ----------------------------------------
//
// omarchy-theme-set stages the next theme elsewhere and moves it into place
// as a whole directory, which orphans a watch on the `theme` directory
// inode itself. So the chosen source gets two watches: the `current` parent
// (fires when `theme` is replaced or appears — rebinds the inner watch) and,
// when it exists, the `theme` directory itself (fires on file edits inside).

/**
 * Deterministic source precedence: the first candidate that exists wins
 * (state before config, see OMARCHY_CURRENT_DIRS), so the legacy Omarchy 3
 * path is never watched or published from while the Omarchy 4 one exists.
 */
export const pickOmarchyCurrentDir = (
  candidateDirs: readonly string[],
  dirExists: (dir: string) => boolean,
): string | null => {
  for (const dir of candidateDirs) {
    if (dirExists(dir)) return dir;
  }
  return null;
};

/**
 * Exported for system-theme.test.cjs.
 *
 * Marks the initial palette lookup as outstanding so isDark-only pushes are
 * withheld until the first read completes (or absence is established), then
 * wires the watches.
 */
export const initOmarchyPaletteWatcher = (): void => {
  isInitialPaletteLookupOutstanding = true;
  const currentDir = pickOmarchyCurrentDir(
    OMARCHY_CURRENT_DIRS.map((relDir) => path.join(homedir(), relDir)),
    existsSync,
  );
  if (!currentDir) {
    settleInitialPaletteLookup();
    log.debug('No omarchy theme directory found; OS palette following stays off');
    return;
  }
  let parentWatcher: FSWatcher;
  try {
    parentWatcher = watch(currentDir, () => onCurrentDirEvent(currentDir));
  } catch {
    settleInitialPaletteLookup();
    return;
  }
  parentWatcher.on('error', () => {
    log.debug('Stopped watching omarchy theme directory');
  });
  omarchyParentWatchers.set(currentDir, parentWatcher);
  const themeDir = path.join(currentDir, 'theme');
  if (existsSync(themeDir)) {
    rebindThemeDirWatcher(themeDir);
    scheduleOmarchyReread(themeDir);
    // A failed inner watch leaves nothing to run the debounced initial read
    // — settle the gate instead of withholding isDark-only pushes forever.
    if (!omarchyWatchers.has(themeDir)) settleInitialPaletteLookup();
  } else {
    // Nothing to read yet: absence is established for now, and the parent
    // watch schedules the first read (palette-bearing, never withheld) once
    // the theme directory appears.
    settleInitialPaletteLookup();
  }
};

const onCurrentDirEvent = (currentDir: string): void => {
  if (isDisposed) return;
  const themeDir = path.join(currentDir, 'theme');
  if (existsSync(themeDir)) {
    // The parent fired because `theme` (or a sibling entry) changed. Rebind
    // unconditionally: a directory replacement orphans the old inode's
    // watch, and edits inside the new directory would be missed forever.
    rebindThemeDirWatcher(themeDir);
  }
  scheduleOmarchyReread(themeDir);
};

const rebindThemeDirWatcher = (themeDir: string): void => {
  const existing = omarchyWatchers.get(themeDir);
  if (existing) {
    existing.watcher.close();
    if (existing.timer) clearTimeout(existing.timer);
  }
  try {
    const watcher = watch(themeDir, () => scheduleOmarchyReread(themeDir));
    watcher.on('error', () => stopOmarchyWatcher(themeDir));
    omarchyWatchers.set(themeDir, { watcher, hasWarnedParseError: false });
  } catch {
    // The parent `current` watch recreates this once the directory exists.
  }
};

const stopOmarchyWatcher = (dir: string): void => {
  const entry = omarchyWatchers.get(dir);
  if (!entry) return;
  entry.watcher.close();
  if (entry.timer) clearTimeout(entry.timer);
  omarchyWatchers.delete(dir);
  // A removed entry can never run the debounced read the initial lookup
  // gate waits for (its watch errored): settle the gate so withheld
  // isDark-only pushes are not stuck forever.
  settleInitialPaletteLookup();
};

const scheduleOmarchyReread = (dir: string): void => {
  const entry = omarchyWatchers.get(dir);
  if (!entry) return;
  // Scheduling supersedes every outstanding read (see omarchyReadSeq): the
  // debounce window can span a theme-directory replacement, so a read that
  // is already in flight must not publish — or settle the initial-lookup
  // gate — over the replacement's read.
  omarchyReadSeq++;
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    entry.timer = undefined;
    void rereadOmarchyPalette(dir, entry);
  }, OMARCHY_REREAD_DEBOUNCE_MS);
};

const rereadOmarchyPalette = async (
  dir: string,
  entry: OmarchyWatcherEntry,
): Promise<void> => {
  const gen = ++omarchyReadSeq;
  let content: string | null = null;
  try {
    content = await readFile(path.join(dir, 'colors.toml'), 'utf8');
  } catch {
    // Briefly absent mid theme swap — keep the last good palette.
  }
  // A newer read owns the palette — drop the stale completion. Quit landing
  // mid-read must not publish either.
  if (isDisposed || gen !== omarchyReadSeq) return;
  if (content === null) {
    // The first read completed without a palette: absence is established
    // for the discovery gate (later watcher events re-read and push
    // palette-bearing, which is never withheld).
    settleInitialPaletteLookup();
    return;
  }
  let name: string | undefined;
  try {
    name = (await readFile(path.join(dir, '..', 'theme.name'), 'utf8')).trim();
  } catch {
    name = undefined;
  }
  if (isDisposed || gen !== omarchyReadSeq) return;
  let payload: OsColorScheme | null = null;
  try {
    payload = deriveOmarchyScheme(parseColorsToml(content), name);
  } catch (e) {
    // The parser is total; this is pure defense for exotic file contents.
    log.warn('Failed to read omarchy theme palette:', e);
  }
  if (!payload) {
    if (!entry.hasWarnedParseError) {
      entry.hasWarnedParseError = true;
      log.warn('Could not map omarchy colors.toml; keeping the last known palette');
    }
    settleInitialPaletteLookup();
    return;
  }
  entry.hasWarnedParseError = false;
  // Publish first, then settle the gate: the release re-reads the current
  // state, so with the palette in place it can only deliver palette-bearing
  // (deduped unless forced) — never the withheld isDark-only payload, which
  // would otherwise race ahead of the palette and settle the renderer's
  // discovery too early.
  setOmarchyPalette(payload);
  settleInitialPaletteLookup();
};

// --- Hyprland window rounding (Linux, omarchy corners) ----------------------
// omarchy's own T3 Code integration (`omarchy-theme-set-t3code`) reads
// Hyprland's live `decoration:rounding` and hands it to the app as its
// radius; we do the analogous thing for the OS-theme sheet. Corner-only
// Hyprland changes (the `omarchy hyprland corners` toggle) don't touch the
// watched theme dir, so the radius refreshes on theme switches, renderer
// (re)pushes, and restarts — the same trade omarchy's script makes by being
// re-run per change.

/**
 * Parse `hyprctl -j getoption` JSON (`{ "int": <n>, ... }`). Returns the
 * rounding when it is a non-negative integer, else null — junk output,
 * non-JSON replies and missing keys all degrade to "unreadable".
 */
export const parseHyprctlRoundingOutput = (output: string): number | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const int = (parsed as Record<string, unknown>)['int'];
  return typeof int === 'number' && Number.isInteger(int) && int >= 0 ? int : null;
};

const readHyprlandRounding = async (): Promise<number | null> => {
  // Mirror omarchy's script: `--instance 0` only when the instance
  // signature is unset (single-instance fallback).
  const instanceArgs = process.env.HYPRLAND_INSTANCE_SIGNATURE ? [] : ['--instance', '0'];
  const command = [
    'hyprctl',
    ...instanceArgs,
    '-j',
    'getoption',
    'decoration:rounding',
  ].join(' ');
  try {
    const result = await execAsync(command, execTimeoutOpts);
    return parseHyprctlRoundingOutput(result.stdout);
  } catch (e) {
    log.debug('Hyprland window rounding unreadable:', e);
    return null;
  }
};

const setOmarchyPalette = (payload: OsColorScheme): void => {
  if (omarchyPalette && JSON.stringify(omarchyPalette) === JSON.stringify(payload)) {
    return;
  }
  omarchyPalette = payload;
  // Coarse on purpose: the theme name (like any user content) never goes to
  // the exportable log history — only the light/dark flip is ours to log.
  log.info(`omarchy theme palette updated (isDark=${payload.isDark})`);
  void pusher?.request();
};

// --- Disposal ---------------------------------------------------------------
//
// Wired into the app's `before-quit` cleanup (start-app.ts, next to
// IdleTimeHandler.dispose): kills the portal monitor, closes every omarchy
// watcher and drops pending timers/restarts so nothing touches the OS or the
// renderer after shutdown.

const killPortalMonitor = (child: ChildProcess): void => {
  if (child.exitCode !== null || child.signalCode !== null) return;
  let didExit = false;
  child.once('exit', () => {
    didExit = true;
  });
  child.kill('SIGTERM');
  const killTimer = setTimeout(() => {
    if (!didExit && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
    }
  }, PORTAL_MONITOR_KILL_TIMEOUT_MS);
  killTimer.unref();
};

export const disposeSystemTheme = (): void => {
  if (isDisposed) return;
  isDisposed = true;
  // Invalidate outstanding portal reads (initial + reconciliation) before
  // anything completes: a late read must not write theme state.
  portalReconcileGen++;

  nativeTheme.removeListener('updated', onNativeThemeUpdated);
  ipcMain.removeListener(IPC.APP_READY, onAppReady);
  // Abort in-flight pusher work (a pending rounding read must not send) and
  // drop the reference so nothing new can be requested.
  pusher?.dispose();
  pusher = null;
  // The gate is moot once disposal starts; settle without a pusher so the
  // flag can never leak into a re-initialized instance.
  isInitialPaletteLookupOutstanding = false;

  if (portalMonitorRestartTimer) {
    clearTimeout(portalMonitorRestartTimer);
    portalMonitorRestartTimer = null;
  }
  const monitorChild = portalMonitorChild;
  portalMonitorChild = null;
  if (monitorChild) killPortalMonitor(monitorChild);

  for (const parentWatcher of omarchyParentWatchers.values()) parentWatcher.close();
  omarchyParentWatchers.clear();
  for (const dir of [...omarchyWatchers.keys()]) stopOmarchyWatcher(dir);
};
