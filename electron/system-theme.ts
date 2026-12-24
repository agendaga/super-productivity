import { ChildProcess, exec, spawn } from 'child_process';
import { existsSync, FSWatcher, readFileSync, watch } from 'fs';
import { homedir } from 'os';
import * as path from 'path';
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

// --- Linux: omarchy theme palette ------------------------------------------
// Omarchy 4 keeps the active theme under XDG state, Omarchy 3 under config.
// We watch the `current` directory (see the watcher comment below); the
// palette lives at `<current>/theme/colors.toml`.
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
let getWinFn: () => BrowserWindow | undefined = () => undefined;
let omarchyPalette: OsColorScheme | null = null;
let lastSentPayloadJson: string | null = null;
let portalWatcherChild: ChildProcess | null = null;
const omarchyWatchers = new Map<string, OmarchyWatcherEntry>();

/**
 * Resolve and follow the underlying OS theme:
 *
 * - All platforms: `nativeTheme.on('updated')` re-syncs window chrome and the
 *   tray indicator icon and re-pushes the scheme payload to the renderer.
 * - Linux additionally resolves `system` from the XDG settings portal once
 *   (gdbus/dbus-send subprocess, like IdleTimeHandler) and live-watches it,
 *   and follows the omarchy theme palette from `colors.toml`.
 */
export const initSystemTheme = ({
  getWin,
}: {
  getWin: () => BrowserWindow | undefined;
}): void => {
  if (isInitialized) return;
  isInitialized = true;
  getWinFn = getWin;

  nativeTheme.on('updated', onNativeThemeUpdated);
  // The preload buffers pushes, so this can fire before Angular subscribes.
  ipcMain.on(IPC.APP_READY, () => void pushCurrentOsColorScheme());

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
  void pushCurrentOsColorScheme();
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
  if (scheme) {
    applyPortalScheme(scheme);
  }
  startPortalWatcher();
};

const startPortalWatcher = (): void => {
  if (portalWatcherChild) return;
  try {
    // gdbus only — dbus-send cannot monitor a bus. Without gdbus the value
    // resolved at startup stays until the next launch (degraded, not wrong).
    portalWatcherChild = spawn(
      'gdbus',
      ['monitor', '--session', '--dest', PORTAL_DEST, '--object-path', PORTAL_PATH],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    );
  } catch (e) {
    log.warn('Could not start portal color-scheme watcher:', e);
    return;
  }
  portalWatcherChild.stdout?.on('data', (chunk: Buffer) => {
    for (const line of chunk.toString().split('\n')) {
      if (!line.includes(PORTAL_KEY) || !line.includes(PORTAL_APPEARANCE_NS)) {
        continue;
      }
      const match = line.match(/uint32\s+(\d+)/);
      if (!match) continue;
      const scheme = decodePortalColorScheme(parseInt(match[1], 10));
      if (scheme) applyPortalScheme(scheme);
    }
  });
  portalWatcherChild.on('error', (e) => {
    log.warn('Portal color-scheme watcher failed:', e);
    portalWatcherChild = null;
  });
};

// --- Omarchy palette watcher (Linux) ----------------------------------------
//
// omarchy-theme-set stages the next theme elsewhere and moves it into place
// as a whole directory, which orphans a watch on the `theme` directory
// inode itself. So each candidate gets two watches: the `current` parent
// (fires when `theme` is replaced or appears — re-establishes the inner
// watch) and, when it exists, the `theme` directory itself (fires on file
// edits inside).

const initOmarchyPaletteWatcher = (): void => {
  let foundAny = false;
  for (const relDir of OMARCHY_CURRENT_DIRS) {
    const currentDir = path.join(homedir(), relDir);
    if (!existsSync(currentDir)) continue;
    foundAny = true;
    try {
      const currentWatcher = watch(currentDir, () => onCurrentDirEvent(currentDir));
      currentWatcher.on('error', () => {
        log.debug('Stopped watching omarchy theme directory');
      });
    } catch {
      continue;
    }
    const themeDir = path.join(currentDir, 'theme');
    if (existsSync(themeDir)) {
      addThemeDirWatcher(themeDir);
      scheduleOmarchyReread(themeDir);
    }
  }
  if (!foundAny) {
    log.debug('No omarchy theme directory found; OS palette following stays off');
  }
};

const onCurrentDirEvent = (currentDir: string): void => {
  const themeDir = path.join(currentDir, 'theme');
  if (!omarchyWatchers.has(themeDir) && existsSync(themeDir)) {
    addThemeDirWatcher(themeDir);
  }
  scheduleOmarchyReread(themeDir);
};

const addThemeDirWatcher = (themeDir: string): void => {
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
};

const scheduleOmarchyReread = (dir: string): void => {
  const entry = omarchyWatchers.get(dir);
  if (!entry) return;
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
  let content: string;
  try {
    content = readFileSync(path.join(dir, 'colors.toml'), 'utf8');
  } catch {
    // Briefly absent mid theme swap — keep the last good palette.
    return;
  }
  let name: string | undefined;
  try {
    name = readFileSync(path.join(dir, '..', 'theme.name'), 'utf8').trim();
  } catch {
    name = undefined;
  }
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
    return;
  }
  entry.hasWarnedParseError = false;
  setOmarchyPalette(payload);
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
  log.info(`omarchy theme palette updated${payload.name ? `: ${payload.name}` : ''}`);
  void pushCurrentOsColorScheme();
};
const send = (payload: OsColorScheme): void => {
  const json = JSON.stringify(payload);
  if (json === lastSentPayloadJson) return;
  const win = getWinFn();
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
  // Only record after a successful handoff so an early push (window not up
  // yet) is retried by the next APP_READY / 'updated'.
  lastSentPayloadJson = json;
  win.webContents.send(IPC.OS_COLOR_SCHEME_CHANGED, payload);
};

/**
 * Push the current scheme to the renderer: the omarchy palette when one is
 * loaded, otherwise an isDark-only payload the renderer's validator treats
 * as inert. The Hyprland rounding rides only palette payloads (an
 * isDark-only push applies nothing in the renderer, so it would be dead
 * weight); an unreadable rounding simply leaves the field off.
 */
export const pushCurrentOsColorScheme = async (): Promise<void> => {
  const palette = omarchyPalette ? parseOsColorSchemePayload(omarchyPalette) : null;
  if (palette) {
    const rounding = await readHyprlandRounding();
    if (rounding !== null) {
      palette.cornerRadius = rounding;
    }
  }
  send(palette ?? { isDark: nativeTheme.shouldUseDarkColors });
};
