const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

require('ts-node/register/transpile-only');

const { decodePortalColorScheme, parsePortalReadOneOutput } = require(
  path.resolve(__dirname, 'portal-color-scheme.util.ts'),
);
const { parseColorsToml, normalizeHexColor, deriveOmarchyScheme } = require(
  path.resolve(__dirname, 'omarchy-colors.util.ts'),
);
const { parseOsColorSchemePayload } = require(
  path.resolve(__dirname, 'shared-with-frontend/os-color-scheme.model.ts'),
);
const { IPC } = require(
  path.resolve(__dirname, 'shared-with-frontend/ipc-events.const.ts'),
);

// --- Hyprland rounding (system-theme.ts) --------------------------------------
// system-theme.ts imports electron, so it loads behind a module-load shim
// (like indicator.test.cjs) stubbing its electron-facing surface.

const Module = require('node:module');
const originalModuleLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'electron') {
    return {
      BrowserWindow: class {},
      ipcMain: { on() {}, removeListener() {} },
      nativeTheme: {
        shouldUseDarkColors: false,
        on() {},
        removeListener() {},
        themeSource: 'system',
      },
    };
  }
  if (request === 'electron-log/main') {
    return {
      scope: () => ({ info() {}, warn() {}, debug() {}, error() {} }),
      log: () => {},
    };
  }
  if (request === './main-window') {
    return { syncTitleBarOverlay: () => {} };
  }
  if (request === './indicator') {
    return { setIndicatorShouldUseDarkColors: () => {} };
  }
  return originalModuleLoad.call(this, request, parent, isMain);
};

const systemTheme = require(path.resolve(__dirname, 'system-theme.ts'));
const { parseHyprctlRoundingOutput, createOsColorSchemePusher } = systemTheme;

test('parseHyprctlRoundingOutput: reads the int field from the getoption JSON', () => {
  // Real hyprctl reply shape: one JSON object with companion fields.
  assert.equal(parseHyprctlRoundingOutput('{"int": 10, "str": "10", "set": false}'), 10);
});

test('parseHyprctlRoundingOutput: 0 is meaningful (sharp corners)', () => {
  assert.equal(parseHyprctlRoundingOutput('{"int": 0}'), 0);
});

test('parseHyprctlRoundingOutput: garbage, missing int and junk types return null', () => {
  assert.equal(parseHyprctlRoundingOutput('not json'), null);
  assert.equal(parseHyprctlRoundingOutput(''), null);
  assert.equal(parseHyprctlRoundingOutput('{"string":"x"}'), null);
  assert.equal(parseHyprctlRoundingOutput('{"int": -2}'), null);
  assert.equal(parseHyprctlRoundingOutput('{"int": 1.5}'), null);
  assert.equal(parseHyprctlRoundingOutput('{"int": "10"}'), null);
  assert.equal(parseHyprctlRoundingOutput('null'), null);
});

// --- Pusher: reload-safe delivery + generation guard ---------------------------
// The factory is the module's real send path (initSystemTheme wires it to
// win.webContents.send); only nativeTheme/ipcMain wiring sits outside it.

const createPusherHarness = ({ lookupOutstanding = false } = {}) => {
  const sent = [];
  const pendingRounding = [];
  let win = null;
  let palette = { isDark: true, accent: '#cba6f7', background: '#1e1e2e' };
  // isDark when no palette is published (nativeTheme.shouldUseDarkColors).
  let isDark = true;
  let rounding = null;
  let deferRounding = false;
  let isLookupOutstanding = lookupOutstanding;
  const pusher = createOsColorSchemePusher({
    getWin: () => win,
    getPalette: () => palette,
    getIsDark: () => (palette ? palette.isDark : isDark),
    readRounding: () =>
      deferRounding
        ? new Promise((resolve) => {
            pendingRounding.push(resolve);
          })
        : Promise.resolve(rounding),
    isPaletteLookupOutstanding: () => isLookupOutstanding,
  });
  return {
    pusher,
    sent,
    pendingRounding,
    getPalette: () => palette,
    setPalette: (p) => {
      palette = p;
    },
    setIsDark: (v) => {
      isDark = v;
    },
    setLookupOutstanding: (v) => {
      isLookupOutstanding = v;
    },
    deferRoundingReads: () => {
      deferRounding = true;
    },
    showWindow: ({ sendThrows = false } = {}) => {
      win = {
        isDestroyed: () => false,
        webContents: {
          isDestroyed: () => false,
          send: (event, payload) => {
            if (sendThrows) throw new Error('webContents.send failed');
            sent.push({ event, payload });
          },
        },
      };
    },
  };
};

test('pusher: every readiness event force-delivers the palette to the fresh document', async () => {
  const h = createPusherHarness();
  h.showWindow();
  await h.pusher.onRendererReady();
  await h.pusher.onRendererReady(); // reload: unchanged palette, fresh document
  assert.equal(h.sent.length, 2);
  assert.ok(h.sent.every((s) => s.event === IPC.OS_COLOR_SCHEME_CHANGED));
  assert.deepEqual(h.sent[0].payload, h.getPalette());
  assert.deepEqual(h.sent[1].payload, h.getPalette());
});

test('pusher: an unchanged palette between ordinary pushes is deduped', async () => {
  const h = createPusherHarness();
  h.showWindow();
  await h.pusher.request();
  await h.pusher.request();
  assert.equal(h.sent.length, 1);
});

test('pusher: the dedup cache reflects a forced readiness send', async () => {
  const h = createPusherHarness();
  h.showWindow();
  await h.pusher.onRendererReady();
  await h.pusher.request(); // same payload the document already received
  assert.equal(h.sent.length, 1);
});

test('pusher: an early push (no window) is not cached; readiness delivers it', async () => {
  const h = createPusherHarness();
  await h.pusher.request(); // window not up yet
  assert.equal(h.sent.length, 0);
  h.showWindow();
  await h.pusher.onRendererReady();
  // Would stay 0 if the suppressed send had been recorded as delivered.
  assert.equal(h.sent.length, 1);
  assert.deepEqual(h.sent[0].payload, h.getPalette());
});

test('pusher: out-of-order rounding reads cannot push a stale palette', async () => {
  const h = createPusherHarness();
  h.showWindow();
  h.deferRoundingReads();
  const paletteB = { isDark: false, accent: '#89b4fa', background: '#eff1f5' };
  const stale = h.pusher.request(); // gen 1: palette A, slow hyprctl read
  h.setPalette(paletteB);
  const newer = h.pusher.request(); // gen 2: palette B
  h.pendingRounding[1](12); // B's rounding read resolves first
  await newer;
  h.pendingRounding[0](0); // A's rounding read resolves last
  await stale; // discarded — superseded generation
  assert.equal(h.sent.length, 1);
  assert.deepEqual(h.sent[0].payload, {
    isDark: false,
    accent: '#89b4fa',
    background: '#eff1f5',
    cornerRadius: 12,
  });
});

// --- Pusher: initial palette lookup hold ---------------------------------------
// The renderer treats ANY pushed payload as definitive discovery completion,
// so an isDark-only push delivered before the initial palette read settles
// (debounced ~300ms in production) can make the renderer persist the wrong
// mode with stored matching on. The main process withholds isDark-only
// payloads until the lookup settles.

test('pusher: an isDark-only push is held while the initial palette lookup is outstanding', async () => {
  const h = createPusherHarness({ lookupOutstanding: true });
  h.setPalette(null); // no omarchy palette: the push would be isDark-only
  h.showWindow();
  await h.pusher.request(); // portal / nativeTheme 'updated' isDark-only push
  assert.equal(h.sent.length, 0);
  h.setLookupOutstanding(false); // lookup settles: no palette exists
  await h.pusher.releaseHeldIsDarkOnlyPush();
  assert.equal(h.sent.length, 1);
  assert.deepEqual(h.sent[0].payload, { isDark: true });
});

test('pusher: palette-bearing pushes bypass the hold and supersede a held isDark-only payload', async () => {
  const h = createPusherHarness({ lookupOutstanding: true });
  h.setPalette(null);
  h.showWindow();
  await h.pusher.request(); // held isDark-only
  assert.equal(h.sent.length, 0);
  h.setPalette({ isDark: false, accent: '#89b4fa', background: '#eff1f5' });
  await h.pusher.request(); // palette publication — never withheld
  assert.equal(h.sent.length, 1);
  assert.deepEqual(h.sent[0].payload, {
    isDark: false,
    accent: '#89b4fa',
    background: '#eff1f5',
  });
  h.setLookupOutstanding(false);
  await h.pusher.releaseHeldIsDarkOnlyPush(); // the held payload is stale now
  assert.equal(h.sent.length, 1); // deduped: the palette already went out
});

test('pusher: the release delivers the newest state, not the held snapshot', async () => {
  const h = createPusherHarness({ lookupOutstanding: true });
  h.setPalette(null);
  h.showWindow();
  await h.pusher.request(); // held while dark
  h.setPalette({ isDark: false, accent: '#89b4fa', background: '#eff1f5' });
  h.setLookupOutstanding(false);
  await h.pusher.releaseHeldIsDarkOnlyPush();
  assert.equal(h.sent.length, 1);
  assert.deepEqual(h.sent[0].payload, {
    isDark: false,
    accent: '#89b4fa',
    background: '#eff1f5',
  });
});

test('pusher: APP_READY during the hold is not lost; it delivers after release', async () => {
  const h = createPusherHarness({ lookupOutstanding: true });
  h.setPalette(null);
  h.showWindow();
  await h.pusher.onRendererReady(); // forced delivery withheld with the hold
  assert.equal(h.sent.length, 0);
  h.setLookupOutstanding(false);
  await h.pusher.releaseHeldIsDarkOnlyPush(); // still forced — fresh document
  assert.equal(h.sent.length, 1);
  assert.deepEqual(h.sent[0].payload, { isDark: true });
  // The forced release updated the dedup cache like any forced delivery.
  await h.pusher.request();
  assert.equal(h.sent.length, 1);
});

// --- Pusher: disposal ------------------------------------------------------------

test('pusher: disposal aborts an in-flight rounding read before it sends', async () => {
  const h = createPusherHarness();
  h.showWindow();
  h.deferRoundingReads();
  const pending = h.pusher.request();
  h.pusher.dispose();
  h.pendingRounding[0](12); // the read completes after disposal
  await pending; // must resolve, not reject
  assert.equal(h.sent.length, 0);
});

test('pusher: nothing is sent after disposal', async () => {
  const h = createPusherHarness();
  h.showWindow();
  h.pusher.dispose();
  await h.pusher.request();
  await h.pusher.onRendererReady();
  await h.pusher.releaseHeldIsDarkOnlyPush();
  assert.equal(h.sent.length, 0);
});

test('pusher: a throwing webContents.send is swallowed, uncached, and never rejects', async () => {
  const h = createPusherHarness();
  h.showWindow({ sendThrows: true });
  await h.pusher.request(); // must resolve despite the throw
  assert.equal(h.sent.length, 0);
  h.showWindow(); // a working window appears
  await h.pusher.request(); // the failed delivery must not count as sent
  assert.equal(h.sent.length, 1);
  assert.deepEqual(h.sent[0].payload, h.getPalette());
});

// --- Portal color-scheme decode --------------------------------------------

test('decodePortalColorScheme: 1 is dark', () => {
  assert.equal(decodePortalColorScheme(1), 'dark');
});

test('decodePortalColorScheme: 0 (no preference) and 2 (light) resolve to light', () => {
  assert.equal(decodePortalColorScheme(0), 'light');
  assert.equal(decodePortalColorScheme(2), 'light');
});

test('decodePortalColorScheme: unknown values fall back to null', () => {
  assert.equal(decodePortalColorScheme(3), null);
  assert.equal(decodePortalColorScheme(-1), null);
  assert.equal(decodePortalColorScheme(1.5), null);
  assert.equal(decodePortalColorScheme(NaN), null);
});

test('parsePortalReadOneOutput: gdbus call reply form', () => {
  assert.equal(parsePortalReadOneOutput('(<uint32 1>,)'), 'dark');
  assert.equal(parsePortalReadOneOutput('(<uint32 0>,)'), 'light');
});

test('parsePortalReadOneOutput: dbus-send reply form', () => {
  assert.equal(parsePortalReadOneOutput('   uint32 2'), 'light');
});

test('parsePortalReadOneOutput: garbage returns null', () => {
  assert.equal(parsePortalReadOneOutput('no numbers here'), null);
  assert.equal(parsePortalReadOneOutput(''), null);
});

// --- colors.toml parsing -----------------------------------------------------

// Real omarchy canonical sample (omarchy theming docs, Tokyo Night).
const TOKYO_NIGHT = `mode = "dark"

accent = "#7aa2f7"
selection = "#292e42"
muted = "#414868"

background = "#1a1b26"
dark_background = "#13141c"
darker_background = "#0e0e14"
lighter_background = "#24283b"

foreground = "#a9b1d6"
dark_foreground = "#565f89"
light_foreground = "#b4bee6"
bright_foreground = "#c0caf5"

red = "#f7768e"
blue = "#7aa2f7"
green = "#9ece6a"`;

test('parseColorsToml: parses the canonical omarchy palette', () => {
  const parsed = parseColorsToml(TOKYO_NIGHT);
  assert.equal(parsed['mode'], 'dark');
  assert.equal(parsed['accent'], '#7aa2f7');
  assert.equal(parsed['background'], '#1a1b26');
  assert.equal(parsed['bright_foreground'], '#c0caf5');
  assert.equal(parsed['red'], '#f7768e');
});

test('parseColorsToml: comments and blank lines are skipped; table keys flatten', () => {
  const parsed = parseColorsToml(`# a comment
[bar]
border = "#123456"

accent = "#cba6f7" # trailing comment
background = "#1e1e2e"`);
  assert.equal(parsed['accent'], '#cba6f7');
  assert.equal(parsed['background'], '#1e1e2e');
  // The subset parser flattens tables into one namespace (canonical
  // colors.toml has none); section headers themselves are skipped.
  assert.equal(parsed['border'], '#123456');
});

test('parseColorsToml: unquotes escapes but ignores non-string and array values', () => {
  const parsed = parseColorsToml(`name = "with \\"quotes\\" and \\n newline"
count = 3
colors = ["#111111", "#222222"]`);
  assert.equal(parsed['name'], 'with "quotes" and \n newline');
  assert.equal(parsed['count'], undefined);
  assert.equal(parsed['colors'], undefined);
});

test('parseColorsToml: survives ASCII-art comment lines with backslashes', () => {
  const parsed = parseColorsToml(
    '#   | _ \\ |(_)((_|(_|(_)_\\| |(_)((_)\\  )\\(()\\  ((_)(_))\naccent = "#cba6f7"',
  );
  assert.equal(parsed['accent'], '#cba6f7');
});

// --- color normalization -----------------------------------------------------

test('normalizeHexColor: 3-digit hex is expanded', () => {
  assert.equal(normalizeHexColor('#abc'), '#aabbcc');
});

test('normalizeHexColor: 6-digit hex passes through lowercased', () => {
  assert.equal(normalizeHexColor('#7AA2F7'), '#7aa2f7');
});

test('normalizeHexColor: 8-digit hex drops alpha', () => {
  assert.equal(normalizeHexColor('#7aa2f780'), '#7aa2f7');
});

test('normalizeHexColor: 0xAARRGGBB drops the leading alpha byte', () => {
  assert.equal(normalizeHexColor('0xFF7aa2f7'), '#7aa2f7');
});

test('normalizeHexColor: rgb()/rgba() channels', () => {
  assert.equal(normalizeHexColor('rgb(122, 162, 247)'), '#7aa2f7');
  assert.equal(normalizeHexColor('rgba(122,162,247,0.5)'), '#7aa2f7');
  assert.equal(normalizeHexColor('rgb(144 187 165)'), '#90bba5');
});

test('normalizeHexColor: rejects junk', () => {
  assert.equal(normalizeHexColor(undefined), null);
  assert.equal(normalizeHexColor(''), null);
  assert.equal(normalizeHexColor('notacolor'), null);
  assert.equal(normalizeHexColor('#12'), null);
  assert.equal(normalizeHexColor('#12345'), null);
  assert.equal(normalizeHexColor('#1234567'), null);
  assert.equal(normalizeHexColor('rgb(300, 0, 0)'), null);
});

// --- palette mapping ----------------------------------------------------------

test('deriveOmarchyScheme: maps the canonical palette', () => {
  const scheme = deriveOmarchyScheme(parseColorsToml(TOKYO_NIGHT), 'Tokyo Night');
  assert.deepEqual(scheme, {
    isDark: true,
    accent: '#7aa2f7',
    background: '#1a1b26',
    lighterBackground: '#24283b',
    foreground: '#a9b1d6',
    brightForeground: '#c0caf5',
    darkForeground: '#565f89',
    darkBackground: '#13141c',
    warn: '#f7768e',
    selection: '#292e42',
    success: '#9ece6a',
    mutedColor: '#414868',
    name: 'Tokyo Night',
  });
});

test('deriveOmarchyScheme: optional rungs are omitted when the keys are missing', () => {
  const scheme = deriveOmarchyScheme({ background: '#111111', accent: '#cba6f7' });
  assert.equal(scheme.lighterBackground, undefined);
  assert.equal(scheme.brightForeground, undefined);
  assert.equal(scheme.darkForeground, undefined);
  assert.equal(scheme.darkBackground, undefined);
  assert.equal(scheme.selection, undefined);
  assert.equal(scheme.success, undefined);
  assert.equal(scheme.mutedColor, undefined);
});

test('deriveOmarchyScheme: mode key wins over background luminance', () => {
  const light = deriveOmarchyScheme({
    mode: 'light',
    background: '#1a1b26',
    accent: '#7aa2f7',
  });
  assert.equal(light.isDark, false);
  const dark = deriveOmarchyScheme({
    mode: 'dark',
    background: '#f8f8f7',
    accent: '#7aa2f7',
  });
  assert.equal(dark.isDark, true);
});

test('deriveOmarchyScheme: isDark reads off background luminance without mode', () => {
  assert.equal(deriveOmarchyScheme({ background: '#1a1b26' }).isDark, true);
  assert.equal(deriveOmarchyScheme({ background: '#f8f8f7' }).isDark, false);
});

test('deriveOmarchyScheme: legacy bg/fg aliases resolve', () => {
  const scheme = deriveOmarchyScheme({
    bg: '#1e1e2e',
    fg: '#cdd6f4',
    accent: '#cba6f7',
  });
  assert.equal(scheme.background, '#1e1e2e');
  assert.equal(scheme.foreground, '#cdd6f4');
});

// Real sample from the Catppuccin Mocha community theme: flat
// accent/background/foreground + ANSI ramp, no named colors.
const MOCHA = `accent = "#cba6f7"
foreground = "#cdd6f4"
background = "#1e1e2e"
color0 = "#1e1e2e"
color1 = "#f38ba8"
color4 = "#cba6f7"
color15 = "#cdd6f4"`;

test('deriveOmarchyScheme: community theme without mode/named colors maps via fallbacks', () => {
  const scheme = deriveOmarchyScheme(parseColorsToml(MOCHA));
  assert.equal(scheme.isDark, true);
  assert.equal(scheme.accent, '#cba6f7');
  assert.equal(scheme.background, '#1e1e2e');
  assert.equal(scheme.foreground, '#cdd6f4');
  assert.equal(scheme.warn, '#f38ba8');
});

test('deriveOmarchyScheme: accent falls back to blue then color4', () => {
  const viaBlue = deriveOmarchyScheme({
    background: '#111111',
    blue: '#7aa2f7',
    color4: '#000000',
  });
  assert.equal(viaBlue.accent, '#7aa2f7');
  const viaColor4 = deriveOmarchyScheme({ background: '#111111', color4: '#cba6f7' });
  assert.equal(viaColor4.accent, '#cba6f7');
});

test('deriveOmarchyScheme: warn falls back to color1', () => {
  const scheme = deriveOmarchyScheme({ background: '#111111', color1: '#f38ba8' });
  assert.equal(scheme.warn, '#f38ba8');
});

test('deriveOmarchyScheme: accentless, dark background still yields surfaces only', () => {
  const scheme = deriveOmarchyScheme({ background: '#101010', foreground: '#eeeeee' });
  assert.equal(scheme.accent, undefined);
  assert.equal(scheme.isDark, true);
});

test('deriveOmarchyScheme: null when nothing usable is present', () => {
  assert.equal(deriveOmarchyScheme({}), null);
  assert.equal(deriveOmarchyScheme({ accent: 'junk' }), null);
  assert.equal(deriveOmarchyScheme({ background: 'junk', accent: 'junk' }), null);
});

test('deriveOmarchyScheme: unmappable colors are dropped, not passed through', () => {
  const scheme = deriveOmarchyScheme({
    background: '#1a1b26',
    foreground: 'notacolor',
    red: 'junk',
    selection: 'junk',
    green: 'junk',
    muted: 'junk',
  });
  assert.equal(scheme.foreground, undefined);
  assert.equal(scheme.warn, undefined);
  assert.equal(scheme.selection, undefined);
  assert.equal(scheme.success, undefined);
  assert.equal(scheme.mutedColor, undefined);
  assert.equal(scheme.background, '#1a1b26');
});

// --- renderer-side payload validation ----------------------------------------

test('parseOsColorSchemePayload: accepts a valid payload', () => {
  assert.deepEqual(
    parseOsColorSchemePayload({
      isDark: true,
      accent: '#cba6f7',
      background: '#1e1e2e',
      foreground: '#cdd6f4',
      warn: '#f38ba8',
      name: 'Mocha',
    }),
    {
      isDark: true,
      accent: '#cba6f7',
      background: '#1e1e2e',
      foreground: '#cdd6f4',
      warn: '#f38ba8',
      name: 'Mocha',
    },
  );
});

test('parseOsColorSchemePayload: isDark-only push (no omarchy palette) is inert', () => {
  assert.equal(parseOsColorSchemePayload({ isDark: true }), null);
  assert.equal(parseOsColorSchemePayload({ isDark: false }), null);
});

test('parseOsColorSchemePayload: rejects malformed payloads', () => {
  assert.equal(parseOsColorSchemePayload(null), null);
  assert.equal(parseOsColorSchemePayload('x'), null);
  assert.equal(parseOsColorSchemePayload({}), null);
  assert.equal(parseOsColorSchemePayload({ isDark: 'yes' }), null);
  assert.equal(parseOsColorSchemePayload({ isDark: true, accent: 'nothex' }), null);
});

test('parseOsColorSchemePayload: selection, success and mutedColor pass when hex-valid', () => {
  const payload = {
    isDark: true,
    accent: '#cba6f7',
    background: '#1e1e2e',
    selection: '#292e42',
    success: '#9ece6a',
    mutedColor: '#414868',
  };
  assert.deepEqual(parseOsColorSchemePayload(payload), payload);
  // Untrusted junk is dropped, not passed through.
  assert.deepEqual(
    parseOsColorSchemePayload({
      ...payload,
      selection: 'junk',
      success: '#12345',
      mutedColor: 42,
    }),
    { isDark: true, accent: '#cba6f7', background: '#1e1e2e' },
  );
});

test('parseOsColorSchemePayload: hex must be exactly 3, 6 or 8 digits', () => {
  const base = { isDark: true, accent: '#cba6f7', background: '#1e1e2e' };
  assert.deepEqual(parseOsColorSchemePayload({ ...base, warn: '#f38' }), {
    ...base,
    warn: '#f38',
  });
  assert.deepEqual(parseOsColorSchemePayload({ ...base, warn: '#f38ba8' }), {
    ...base,
    warn: '#f38ba8',
  });
  for (const junkHex of ['#12', '#1234', '#12345', '#1234567', '#123456789']) {
    assert.deepEqual(parseOsColorSchemePayload({ ...base, warn: junkHex }), base);
  }
});

test('parseOsColorSchemePayload: trims names and strips unknown fields', () => {
  assert.deepEqual(
    parseOsColorSchemePayload({ isDark: true, accent: '#cba6f7', name: '  M  ' }),
    {
      isDark: true,
      accent: '#cba6f7',
      name: 'M',
    },
  );
});

// --- omarchy watcher init: source precedence + rebind + dispose (fs shim) ------
// initOmarchyPaletteWatcher touches fs/os directly; run it against a
// delegating shim (everything real except existsSync/watch and homedir), so
// the watcher wiring itself is exercised, not just the precedence helper.

const FAKE_HOME = '/home/omarchy-fixture';
// Built with path.join like production (homedir() + relative dirs), so the
// fake lookups match on every platform.
const STATE_DIR = path.join(FAKE_HOME, '.local', 'state', 'omarchy', 'current');
const CONFIG_DIR = path.join(FAKE_HOME, '.config', 'omarchy', 'current');
const themeDirOf = (dir) => path.join(dir, 'theme');

const createFsOsShim = (existingDirs) => {
  const realFs = require('fs');
  const realOs = require('os');
  const watchedDirs = [];
  const closedDirs = [];
  const parentEvents = [];
  const fsShim = Object.assign({}, realFs, {
    existsSync: (p) => existingDirs.has(String(p)) || realFs.existsSync(p),
    watch: (dir, listener) => {
      watchedDirs.push(String(dir));
      const watcher = {
        on() {},
        close() {
          closedDirs.push(String(dir));
        },
      };
      parentEvents.push({ dir: String(dir), listener });
      return watcher;
    },
  });
  const osShim = Object.assign({}, realOs, { homedir: () => FAKE_HOME });
  return { fsShim, osShim, watchedDirs, closedDirs, parentEvents };
};

const withFsOsShim = (existingDirs, run) => {
  const shim = createFsOsShim(existingDirs);
  const outerLoad = Module._load;
  Module._load = function fsOsShimLoad(request, parent, isMain) {
    if (request === 'fs') return shim.fsShim;
    if (request === 'os') return shim.osShim;
    return outerLoad.call(this, request, parent, isMain);
  };
  try {
    // Fresh module instance so the shim's fs/os imports are picked up.
    const modulePath = require.resolve(path.resolve(__dirname, 'system-theme.ts'));
    delete require.cache[modulePath];
    run(require(modulePath), shim);
  } finally {
    Module._load = outerLoad;
  }
};

test('omarchy watcher: state directory wins; legacy config path is not watched', () => {
  let watchedDirs;
  withFsOsShim(new Set([STATE_DIR, CONFIG_DIR, themeDirOf(STATE_DIR)]), (mod, shim) => {
    mod.initOmarchyPaletteWatcher();
    watchedDirs = shim.watchedDirs.slice();
  });
  // Startup with both directories present: only the state source is watched,
  // so the legacy palette can never win.
  assert.deepEqual(watchedDirs.sort(), [STATE_DIR, themeDirOf(STATE_DIR)].sort());
});

test('omarchy watcher: falls back to the legacy config directory when state is absent', () => {
  let watchedDirs;
  withFsOsShim(new Set([CONFIG_DIR, themeDirOf(CONFIG_DIR)]), (mod, shim) => {
    mod.initOmarchyPaletteWatcher();
    watchedDirs = shim.watchedDirs.slice();
  });
  assert.deepEqual(watchedDirs.sort(), [CONFIG_DIR, themeDirOf(CONFIG_DIR)].sort());
});

test('omarchy watcher: nothing is watched without an omarchy directory', () => {
  let watchedDirs;
  withFsOsShim(new Set(), (mod, shim) => {
    mod.initOmarchyPaletteWatcher();
    watchedDirs = shim.watchedDirs.slice();
  });
  assert.deepEqual(watchedDirs, []);
});

test('omarchy watcher: replacement rebinds the inner watch; dispose closes everything', () => {
  let shim;
  let mod;
  withFsOsShim(new Set([STATE_DIR, themeDirOf(STATE_DIR)]), (m, s) => {
    mod = m;
    shim = s;
    mod.initOmarchyPaletteWatcher();
  });
  // Atomic theme replacement: the parent fires, the inner watch rebinds to
  // the new inode (parent watch + a fresh inner watch).
  shim.parentEvents.find((e) => e.dir === STATE_DIR).listener();
  assert.deepEqual(shim.watchedDirs, [
    STATE_DIR,
    themeDirOf(STATE_DIR),
    themeDirOf(STATE_DIR),
  ]);

  mod.disposeSystemTheme();
  // Parent + both inner watchers closed; a late parent event schedules nothing.
  assert.deepEqual(shim.closedDirs.slice().sort(), [
    STATE_DIR,
    themeDirOf(STATE_DIR),
    themeDirOf(STATE_DIR),
  ]);
  const watchesAfterDispose = shim.watchedDirs.length;
  shim.parentEvents.find((e) => e.dir === STATE_DIR).listener();
  assert.equal(shim.watchedDirs.length, watchesAfterDispose);
});

// --- Portal monitor: reconciliation, backoff, disposal (module harness) --------
// initSystemTheme drives portal reads through child_process.exec and the live
// watcher through child_process.spawn. Shim both behind a mutable nativeTheme
// (themeSource changes fire 'updated' like real Electron) so the real wiring
// — reads, monitor lines, restart scheduling — is exercised. fs/os are shimmed
// away so no real home directory is inspected; without an omarchy directory
// (the default) the initial palette lookup settles immediately and pushes
// flow unheld. `omarchyDirs` feeds the fs shim a home fixture instead, and
// fs/promises is shimmed so the palette reads can be driven by the test.

const util = require('node:util');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

// initSystemTheme initializes the portal + omarchy following only on Linux
// and returns before it everywhere else, so the portal lifecycle tests would
// fail on Windows/macOS hosts (Linux CI masks it). Shim the platform like
// indicator.test.cjs does, and restore the descriptor after each test.
const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
const withLinuxPlatform = (run) => async (t) => {
  Object.defineProperty(process, 'platform', {
    configurable: true,
    value: 'linux',
  });
  try {
    await run(t);
  } finally {
    Object.defineProperty(process, 'platform', originalPlatformDescriptor);
  }
};

const OMARCHY_REREAD_DEBOUNCE_MS = 300; // mirrors system-theme.ts

// Real gdbus monitor signal shape (matches the module's line parser).
const gdbusSignalLine = (value) =>
  '/org/freedesktop/portal/desktop: org.freedesktop.portal.Settings.SettingChanged ' +
  `('org.freedesktop.appearance', 'color-scheme', <uint32 ${value}>)`;
const GDBUS_BANNER_LINE = 'gdbus monitor: listening for portal signals';

const PORTAL_MONITOR_RESTART_DELAY_MS = 2000; // mirrors system-theme.ts

const createPortalHarness = ({ omarchyDirs = new Set() } = {}) => {
  const sent = [];
  const updatedListeners = [];
  const execCalls = [];
  const children = [];
  const nativeTheme = {
    // Real electron: shouldUseDarkColors follows the themeSource override.
    get shouldUseDarkColors() {
      return nativeTheme.themeSourceValue === 'dark';
    },
    on(event, listener) {
      if (event === 'updated') updatedListeners.push(listener);
    },
    removeListener(event, listener) {
      if (event !== 'updated') return;
      const i = updatedListeners.indexOf(listener);
      if (i >= 0) updatedListeners.splice(i, 1);
    },
  };
  Object.defineProperty(nativeTheme, 'themeSource', {
    get: () => nativeTheme.themeSourceValue,
    set: (value) => {
      if (nativeTheme.themeSourceValue === value) return;
      nativeTheme.themeSourceValue = value;
      // Real electron fires 'updated' on a themeSource change; the handler
      // re-pushes the scheme payload.
      for (const listener of [...updatedListeners]) listener();
    },
  });
  nativeTheme.themeSourceValue = 'system';

  const execShim = Object.assign(() => {}, {
    // promisify(exec) picks this up, matching the real exec's promise shape.
    [util.promisify.custom]: (command) => {
      // The `which gdbus` availability probe precedes every portal read and
      // is not interesting to the tests — auto-succeed it.
      if (command.startsWith('which ')) return Promise.resolve({ stdout: '' });
      return new Promise((resolve, reject) => {
        execCalls.push({ command, resolve, reject });
      });
    },
  });
  const spawnShim = () => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      exitCode: null,
      signalCode: null,
      kill: () => true,
    });
    children.push(child);
    return child;
  };

  const fsOsShim = createFsOsShim(omarchyDirs);
  // The omarchy palette reads go through fs/promises; queued so a test can
  // defer, fail or answer them in order (no omarchy directory → never used).
  const pendingPaletteReads = [];
  const fsPromisesShim = {
    readFile: (p) =>
      new Promise((resolve, reject) => {
        pendingPaletteReads.push({ path: String(p), resolve, reject });
      }),
  };
  // Pump the loop so exec continuations and readline line events run.
  const pump = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  };
  const shims = {
    electron: {
      BrowserWindow: class {},
      ipcMain: { on() {}, removeListener() {} },
      nativeTheme,
    },
    child_process: { exec: execShim, spawn: spawnShim },
    fs: fsOsShim.fsShim,
    'fs/promises': fsPromisesShim,
    os: fsOsShim.osShim,
  };
  const outerLoad = Module._load;
  Module._load = function portalHarnessLoad(request, parent, isMain) {
    if (shims[request]) return shims[request];
    return outerLoad.call(this, request, parent, isMain);
  };
  try {
    const modulePath = require.resolve(path.resolve(__dirname, 'system-theme.ts'));
    delete require.cache[modulePath];
    const mod = require(modulePath);
    const win = {
      isDestroyed: () => false,
      webContents: {
        isDestroyed: () => false,
        send: (event, payload) => sent.push({ event, payload }),
      },
    };
    return {
      mod,
      sent,
      execCalls,
      children,
      nativeTheme,
      win,
      pendingPaletteReads,
      parentEvents: fsOsShim.parentEvents,
      settle: pump,
      writeLine: async (child, line) => {
        child.stdout.write(`${line}\n`);
        await pump();
      },
      closeChild: async (child) => {
        child.exitCode = 0;
        child.emit('close', 0);
        await pump();
      },
    };
  } finally {
    Module._load = outerLoad;
  }
};

/**
 * Boot the module: the startup portal read resolves, the first monitor
 * connects, and its reconciliation read is left for the caller (index 1).
 * Exec call indices: one portal read per source — the startup read (0), then
 * one reconciliation read per monitor start.
 */
const bootPortalHarness = async (h, startupScheme) => {
  h.mod.initSystemTheme({ getWin: () => h.win });
  await h.settle(); // the which-gdbus probe auto-resolves; the startup read registers (index 0)
  h.execCalls[0].resolve({ stdout: `(<uint32 ${startupScheme},>)` });
  await h.settle(); // applies the scheme, spawns monitor #1, registers its reconcile read (index 1)
  h.execCalls[1].resolve({ stdout: `(<uint32 ${startupScheme},>)` }); // monitor #1 reconcile
  await h.settle();
  assert.equal(h.children.length, 1);
};

test(
  'portal monitor: a restart reconciles a scheme missed during downtime',
  withLinuxPlatform(async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
    const h = createPortalHarness();
    await bootPortalHarness(h, 1); // dark
    assert.equal(h.nativeTheme.themeSource, 'dark');
    assert.equal(h.sent.length, 1); // the startup flip pushed

    // The monitor dies; the user flips to light while it is down. The restart
    // must reconcile instead of waiting for the next live signal.
    await h.closeChild(h.children[0]);
    t.mock.timers.tick(PORTAL_MONITOR_RESTART_DELAY_MS);
    assert.equal(h.children.length, 2);
    await h.settle(); // registers monitor #2's reconciliation read (index 2)
    h.execCalls[2].resolve({ stdout: '(<uint32 2>,)' }); // monitor #2 reconcile
    await h.settle();
    assert.equal(h.nativeTheme.themeSource, 'light');
    assert.equal(h.sent.length, 2); // the flip reached the renderer

    // An unchanged reconciliation read must not push.
    await h.closeChild(h.children[1]);
    t.mock.timers.tick(PORTAL_MONITOR_RESTART_DELAY_MS * 2); // backoff doubled after #2's exit
    assert.equal(h.children.length, 3);
    await h.settle(); // registers monitor #3's reconciliation read (index 3)
    h.execCalls[3].resolve({ stdout: '(<uint32 2>,)' }); // still light
    await h.settle();
    assert.equal(h.nativeTheme.themeSource, 'light');
    assert.equal(h.sent.length, 2);
  }),
);

test(
  'portal monitor: a live signal wins over an outstanding reconciliation read',
  withLinuxPlatform(async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
    const h = createPortalHarness();
    await bootPortalHarness(h, 1); // dark

    await h.closeChild(h.children[0]);
    t.mock.timers.tick(PORTAL_MONITOR_RESTART_DELAY_MS);
    assert.equal(h.children.length, 2); // monitor #2 reconcile (index 3) pending

    // A live signal arrives before the reconciliation read completes.
    await h.writeLine(h.children[1], gdbusSignalLine(2)); // light
    assert.equal(h.nativeTheme.themeSource, 'light');
    assert.equal(h.sent.length, 2);

    // The stale reconciliation read must not overwrite the live signal.
    h.execCalls[2].resolve({ stdout: '(<uint32 1>,)' });
    await h.settle();
    assert.equal(h.nativeTheme.themeSource, 'light');
    assert.equal(h.sent.length, 2);
  }),
);

test(
  'portal monitor: banner lines do not reset the restart backoff; a scheme line does',
  withLinuxPlatform(async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
    const h = createPortalHarness();
    await bootPortalHarness(h, 1);

    // First restart at the minimum delay (backoff 2000 → 4000).
    await h.closeChild(h.children[0]);
    t.mock.timers.tick(PORTAL_MONITOR_RESTART_DELAY_MS);
    assert.equal(h.children.length, 2);

    // Monitor #2 prints only a banner, then dies: the backoff must keep
    // growing (4000), not reset to 2000.
    await h.writeLine(h.children[1], GDBUS_BANNER_LINE);
    await h.closeChild(h.children[1]);
    t.mock.timers.tick(PORTAL_MONITOR_RESTART_DELAY_MS);
    assert.equal(h.children.length, 2); // restart not due yet
    t.mock.timers.tick(PORTAL_MONITOR_RESTART_DELAY_MS);
    assert.equal(h.children.length, 3); // #3 spawned at 4000

    // A real scheme line proves the monitor works: backoff resets to 2000.
    await h.writeLine(h.children[2], gdbusSignalLine(1));
    await h.closeChild(h.children[2]);
    t.mock.timers.tick(PORTAL_MONITOR_RESTART_DELAY_MS);
    assert.equal(h.children.length, 4); // #4 spawned at 2000, not 8000
  }),
);

test(
  'portal monitor: sustained healthy runtime resets the restart backoff',
  withLinuxPlatform(async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
    const h = createPortalHarness();
    await bootPortalHarness(h, 1);

    // First restart: backoff 2000 → 4000.
    await h.closeChild(h.children[0]);
    t.mock.timers.tick(PORTAL_MONITOR_RESTART_DELAY_MS);
    assert.equal(h.children.length, 2);

    // Monitor #2 ran for over a minute without a scheme line (idle bus is
    // still healthy): its exit is an isolated event, so restart at 2000.
    t.mock.timers.tick(61000);
    await h.closeChild(h.children[1]);
    t.mock.timers.tick(PORTAL_MONITOR_RESTART_DELAY_MS);
    assert.equal(h.children.length, 3);
  }),
);

// --- Disposal: outstanding async work must not touch state ---------------------

test(
  'system theme: disposal aborts an outstanding startup portal read',
  withLinuxPlatform(async () => {
    const h = createPortalHarness();
    h.mod.initSystemTheme({ getWin: () => h.win });
    await h.settle();
    assert.equal(h.execCalls.length, 1); // startup read pending, no monitor yet

    h.mod.disposeSystemTheme();
    h.execCalls[0].resolve({ stdout: '(<uint32 1>,)' }); // late read
    await h.settle();
    assert.equal(h.nativeTheme.themeSource, 'system'); // never applied
    assert.equal(h.sent.length, 0); // never pushed
  }),
);

test(
  'system theme: disposal stops the monitor and its restarts',
  withLinuxPlatform(async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
    const h = createPortalHarness();
    await bootPortalHarness(h, 1);

    h.mod.disposeSystemTheme();
    // The monitor's late exit must not schedule a restart (or kill-loop).
    await h.closeChild(h.children[0]);
    t.mock.timers.tick(PORTAL_MONITOR_RESTART_DELAY_MS);
    assert.equal(h.children.length, 1);
    assert.equal(h.nativeTheme.themeSource, 'dark');
  }),
);

// --- Omarchy palette: replacement vs. an in-flight initial read ----------------
// The renderer treats ANY pushed payload as definitive OS-theme discovery, so
// the initial palette read failing during a theme-directory replacement must
// neither publish nor settle the lookup gate: a released isDark-only payload
// mid-replacement would let required-mode persistence overwrite the saved
// preference before the replacement's palette arrives.

test(
  'omarchy palette: a replacement read supersedes a failing in-flight initial read',
  withLinuxPlatform(async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
    const h = createPortalHarness({
      omarchyDirs: new Set([STATE_DIR, themeDirOf(STATE_DIR)]),
    });
    h.mod.initSystemTheme({ getWin: () => h.win });
    await h.settle(); // the which-gdbus probe auto-resolves; the startup read registers (index 0)
    h.execCalls[0].resolve({ stdout: '(<uint32 1>,)' }); // dark
    await h.settle(); // applies dark → 'updated' push (held: palette lookup outstanding); monitor #1 + reconcile read (index 1)
    h.execCalls[1].resolve({ stdout: '(<uint32 1>,)' }); // monitor #1 reconcile: no change
    await h.settle();
    assert.equal(h.children.length, 1);
    assert.equal(h.sent.length, 0); // isDark-only pushes are withheld while the lookup is outstanding

    // The debounced initial palette read starts and stalls on colors.toml.
    t.mock.timers.tick(OMARCHY_REREAD_DEBOUNCE_MS);
    assert.equal(h.pendingPaletteReads.length, 1);

    // The theme directory is replaced mid-read: the parent watch rebinds and
    // schedules the replacement read, superseding the in-flight initial one.
    h.parentEvents.find((e) => e.dir === STATE_DIR).listener();

    // The stale initial read completes with a failure: no settle (the withheld
    // isDark-only push stays withheld), no publish.
    h.pendingPaletteReads[0].reject(new Error('colors.toml vanished'));
    await h.settle();
    assert.equal(h.sent.length, 0);

    // The replacement read completes with a palette: it publishes and settles.
    t.mock.timers.tick(OMARCHY_REREAD_DEBOUNCE_MS);
    h.pendingPaletteReads[1].resolve(TOKYO_NIGHT);
    await h.settle(); // palette parsed; the theme.name read registers
    assert.equal(h.pendingPaletteReads.length, 3);
    h.pendingPaletteReads[2].reject(new Error('no theme.name')); // unnamed palette
    await h.settle(); // publishes → the palette push awaits its Hyprland rounding read
    // Both the publish request and the superseding release queued a rounding
    // read; resolve them in order — the publish's completion is discarded (a
    // newer request generation owns the renderer), the release delivers.
    const roundingCalls = h.execCalls.filter((c) => c.command.startsWith('hyprctl'));
    assert.ok(roundingCalls.length >= 1);
    for (const call of roundingCalls) {
      call.resolve({ stdout: '{"int": 8}' });
      await h.settle();
    }
    assert.equal(h.sent.length, 1);
    assert.equal(h.sent[0].payload.background, '#1a1b26');
    assert.equal(h.sent[0].payload.foreground, '#a9b1d6');
    assert.equal(h.sent[0].payload.cornerRadius, 8);
  }),
);

// A buffered scheme line between disposal and close: readline stays attached
// until the child closes, and the stub kill never closes it, so the line
// surfaces after the child reference is already dropped.

test(
  'portal monitor: a buffered scheme line between disposal and close must not act',
  withLinuxPlatform(async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
    const h = createPortalHarness();
    await bootPortalHarness(h, 1); // dark; monitor #1 alive and reconciled
    assert.equal(h.nativeTheme.themeSource, 'dark');
    assert.equal(h.sent.length, 1);

    h.mod.disposeSystemTheme();
    // An opposite-mode signal surfacing after disposal must be dead-lettered:
    // no themeSource write (which would also re-push via 'updated'), no
    // backoff reset, no reconciliation-generation bump.
    await h.writeLine(h.children[0], gdbusSignalLine(2)); // light
    assert.equal(h.nativeTheme.themeSource, 'dark');
    assert.equal(h.sent.length, 1);

    // The monitor's eventual close must not resurrect restarts either.
    await h.closeChild(h.children[0]);
    t.mock.timers.tick(PORTAL_MONITOR_RESTART_DELAY_MS);
    assert.equal(h.children.length, 1);
  }),
);
