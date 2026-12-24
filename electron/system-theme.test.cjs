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

const createPusherHarness = () => {
  const sent = [];
  const pendingRounding = [];
  let win = null;
  let palette = { isDark: true, accent: '#cba6f7', background: '#1e1e2e' };
  let rounding = null;
  let deferRounding = false;
  const pusher = createOsColorSchemePusher({
    getWin: () => win,
    getPalette: () => palette,
    getIsDark: () => palette.isDark,
    readRounding: () =>
      deferRounding
        ? new Promise((resolve) => {
            pendingRounding.push(resolve);
          })
        : Promise.resolve(rounding),
  });
  return {
    pusher,
    sent,
    pendingRounding,
    getPalette: () => palette,
    setPalette: (p) => {
      palette = p;
    },
    deferRoundingReads: () => {
      deferRounding = true;
    },
    showWindow: () => {
      win = {
        isDestroyed: () => false,
        webContents: {
          isDestroyed: () => false,
          send: (event, payload) => sent.push({ event, payload }),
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
const STATE_DIR = `${FAKE_HOME}/.local/state/omarchy/current`;
const CONFIG_DIR = `${FAKE_HOME}/.config/omarchy/current`;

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
  withFsOsShim(new Set([STATE_DIR, CONFIG_DIR, `${STATE_DIR}/theme`]), (mod, shim) => {
    mod.initOmarchyPaletteWatcher();
    watchedDirs = shim.watchedDirs.slice();
  });
  // Startup with both directories present: only the state source is watched,
  // so the legacy palette can never win.
  assert.deepEqual(watchedDirs.sort(), [STATE_DIR, `${STATE_DIR}/theme`].sort());
});

test('omarchy watcher: falls back to the legacy config directory when state is absent', () => {
  let watchedDirs;
  withFsOsShim(new Set([CONFIG_DIR, `${CONFIG_DIR}/theme`]), (mod, shim) => {
    mod.initOmarchyPaletteWatcher();
    watchedDirs = shim.watchedDirs.slice();
  });
  assert.deepEqual(watchedDirs.sort(), [CONFIG_DIR, `${CONFIG_DIR}/theme`].sort());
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
  withFsOsShim(new Set([STATE_DIR, `${STATE_DIR}/theme`]), (m, s) => {
    mod = m;
    shim = s;
    mod.initOmarchyPaletteWatcher();
  });
  // Atomic theme replacement: the parent fires, the inner watch rebinds to
  // the new inode (parent watch + a fresh inner watch).
  shim.parentEvents.find((e) => e.dir === STATE_DIR).listener();
  assert.deepEqual(shim.watchedDirs, [
    STATE_DIR,
    `${STATE_DIR}/theme`,
    `${STATE_DIR}/theme`,
  ]);

  mod.disposeSystemTheme();
  // Parent + both inner watchers closed; a late parent event schedules nothing.
  assert.deepEqual(shim.closedDirs.slice().sort(), [
    STATE_DIR,
    `${STATE_DIR}/theme`,
    `${STATE_DIR}/theme`,
  ]);
  const watchesAfterDispose = shim.watchedDirs.length;
  shim.parentEvents.find((e) => e.dir === STATE_DIR).listener();
  assert.equal(shim.watchedDirs.length, watchesAfterDispose);
});
