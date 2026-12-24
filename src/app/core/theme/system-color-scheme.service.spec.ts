import { DOCUMENT } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { IS_ELECTRON_TOKEN } from '../../app.constants';
import { LS } from '../persistence/storage-keys.const';
import {
  buildSystemSchemeCss,
  SYSTEM_SCHEME_STYLESHEET_ID,
  SystemColorSchemeService,
} from './system-color-scheme.service';
import { parseOsColorSchemePayload } from '../../../../electron/shared-with-frontend/os-color-scheme.model';

const DARK_SCHEME = {
  isDark: true,
  accent: '#cba6f7',
  background: '#1e1e2e',
  lighterBackground: '#24283b',
  foreground: '#cdd6f4',
  brightForeground: '#a5adcb',
  darkForeground: '#565f89',
  darkBackground: '#181825',
  warn: '#f38ba8',
  name: 'Mocha',
};

interface TestEa {
  getOsColorScheme(): unknown;
  onOsColorSchemeChanged(listener: (payload: unknown) => void): void;
}

describe('parseOsColorSchemePayload', () => {
  it('drops malformed and inert payloads', () => {
    expect(parseOsColorSchemePayload({ isDark: true })).toBeNull();
    expect(parseOsColorSchemePayload({ isDark: 'yes', accent: '#123456' })).toBeNull();
    expect(parseOsColorSchemePayload(null)).toBeNull();
  });

  it('accepts a valid palette payload', () => {
    expect(parseOsColorSchemePayload(DARK_SCHEME)).toEqual(DARK_SCHEME);
  });
});

describe('buildSystemSchemeCss', () => {
  it('emits the mode block matching the scheme', () => {
    const darkCss = buildSystemSchemeCss(DARK_SCHEME)!;
    expect(darkCss).toContain('body.isDarkTheme');
    expect(darkCss).toContain(`--surface-0: #181825;`);
    expect(darkCss).toContain(`--surface-1: #1e1e2e;`);
    expect(darkCss).toContain(`--ink: #cdd6f4;`);
    // The theme's bright foreground drives the strong ink step.
    expect(darkCss).toContain(`--ink-strong: #a5adcb;`);
    expect(darkCss).toContain('--ink-on-channel: 255, 255, 255;');

    const lightCss = buildSystemSchemeCss({ ...DARK_SCHEME, isDark: false })!;
    expect(lightCss).toContain('--ink-on-channel: 0, 0, 0;');
    // No mode-scoped block: the light palette targets plain `body` (the
    // backdrop hide rule always mentions .isDarkTheme, so match the block).
    expect(lightCss).not.toMatch(/^body\.isDarkTheme \{/m);
  });

  it('falls back to the plain foreground and a derived surface mix when the theme ships no bright/dark rungs', () => {
    const css = buildSystemSchemeCss({
      ...DARK_SCHEME,
      brightForeground: undefined,
      darkBackground: undefined,
    })!;
    // Base-sheet literals: --ink-strong is a distinct brighter step than
    // --ink in both modes; without bright_foreground both fall back to the
    // plain foreground.
    expect(css).toContain('--ink-strong: #cdd6f4;');
    expect(css).toContain(
      '--surface-0: color-mix(in srgb, var(--surface-1) 80%, black);',
    );
  });

  it('emits only the font block for an accent-only payload (matching still applies)', () => {
    const css = buildSystemSchemeCss({ isDark: true, accent: '#cba6f7' })!;
    expect(css).toContain('--font-primary-stack: monospace;');
    expect(css).not.toContain('--surface-1:');
    expect(css).not.toContain('--ink:');
    expect(css).not.toContain('--mat-menu-container-color');
    // No mode-scoped block, but the backdrop hide rule is unconditional.
    expect(css).not.toMatch(/^body\.isDarkTheme \{/m);
    expect(css).toContain('body.isDarkTheme:before {');
    expect(css).toContain('display: none;');
  });

  it('matches the base separator literal per mode and the muted ink from the theme', () => {
    const darkCss = buildSystemSchemeCss(DARK_SCHEME)!;
    // base literal rgba(255,255,255,0.1); muted ink follows the theme's own
    // secondary text color (dark_foreground) in both modes
    expect(darkCss).toContain(
      '--separator: color-mix(in srgb, rgb(var(--ink-on-channel)) 10%, transparent);',
    );
    expect(darkCss).toContain('--ink-muted: #565f89;');

    const lightCss = buildSystemSchemeCss({ ...DARK_SCHEME, isDark: false })!;
    // base literal: opaque #d0d0d0
    expect(lightCss).toContain(
      '--separator: color-mix(in srgb, var(--ink) 22.3%, white);',
    );
    expect(lightCss).toContain('--ink-muted: #565f89;');
  });

  it('names the theme in the header comment', () => {
    expect(buildSystemSchemeCss(DARK_SCHEME)).toContain(
      '/* OS color scheme: Mocha (dark) */',
    );
  });

  it('derives the ink-family literal tokens from the omarchy foreground', () => {
    const darkCss = buildSystemSchemeCss(DARK_SCHEME)!;
    // base literal rgba(235,235,235,0.8) — feeds --sidenav-text
    expect(darkCss).toContain(
      '--text-color-less-intense: color-mix(in srgb, #cdd6f4 80%, transparent);',
    );
    // base literals rgb(245,245,245) / #eeeeee sit 60% / 32% of the
    // ink→white gap above the dark ink
    expect(darkCss).toContain(
      '--text-color-more-intense: color-mix(in srgb, #cdd6f4 40%, white);',
    );
    expect(darkCss).toContain(
      '--standard-note-fg: color-mix(in srgb, #cdd6f4 68%, white);',
    );

    const lightCss = buildSystemSchemeCss({ ...DARK_SCHEME, isDark: false })!;
    // base literal rgba(44,44,44,0.9)
    expect(lightCss).toContain(
      '--text-color-less-intense: color-mix(in srgb, #cdd6f4 90%, transparent);',
    );
    // light base values are var()-derived; the dark-only literals stay out
    expect(lightCss).not.toContain('--text-color-more-intense:');
    expect(lightCss).not.toContain('--standard-note-fg:');
  });

  it('overrides the Material text/outlined button label and menu-item icon tokens from the foreground', () => {
    for (const scheme of [DARK_SCHEME, { ...DARK_SCHEME, isDark: false }]) {
      const css = buildSystemSchemeCss(scheme)!;
      expect(css).toContain('--mat-button-text-label-text-color: #cdd6f4;');
      expect(css).toContain('--mat-button-outlined-label-text-color: #cdd6f4;');
      expect(css).toContain('--mat-menu-item-label-text-color: #cdd6f4;');
      expect(css).toContain('--mat-menu-item-icon-color: #cdd6f4;');
      // Toggle/radio/tooltip text follows the foreground; secondary text
      // rides the muted ink. Tooltips sit on the recessed rung, the task
      // panel rows on the card rung.
      expect(css).toContain('--mat-button-toggle-text-color: #cdd6f4;');
      expect(css).toContain('--mat-card-subtitle-text-color: var(--ink-muted);');
      expect(css).toContain('--mat-tooltip-supporting-text-color: #cdd6f4;');
      expect(css).toContain('--mat-tooltip-container-color: var(--bg-darker);');
      expect(css).toContain('--task-detail-bg: var(--card-bg);');
      // Dialog/option/form-field text joins the ink family; the
      // slide-toggle handle surface rides the container rung (the theme's
      // lighter background), notes the card rung.
      expect(css).toContain('--mat-dialog-supporting-text-color: var(--ink);');
      expect(css).toContain('--mat-dialog-subhead-color: var(--ink-strong);');
      expect(css).toContain('--mat-option-label-text-color: var(--ink);');
      expect(css).toContain('--mat-form-field-filled-input-text-color: var(--ink);');
      expect(css).toContain('--mat-slide-toggle-handle-surface-color: #24283b;');
      expect(css).toContain('--standard-note-bg: var(--card-bg);');
      // Light-mode opaque hairlines follow the separator recipe; dark keeps
      // the base translucent form.
      if (scheme.isDark) {
        expect(css).not.toContain('--grid-color:');
      } else {
        expect(css).toContain(
          '--grid-color: color-mix(in srgb, var(--ink) 22.3%, white);',
        );
      }
      // Muted ink follows the theme's own secondary text color in both modes.
      expect(css).toContain('--ink-muted: #565f89;');
      // Containers sit on the theme's own lighter background rung, with a
      // separator border under the menu panel.
      expect(css).toContain('--mat-menu-container-color: #24283b;');
      expect(css).toContain('--mat-card-elevated-container-color: #24283b;');
      expect(css).toContain(
        '.mat-mdc-menu-panel { border: 1px solid var(--separator-color); }',
      );
      // The accent-driven backdrop wash is hidden in both modes.
      expect(css).toContain('body.isDarkTheme:before {');
      expect(css).toContain('display: none;');
    }
  });

  it('falls back to the derived ink and surface steps when the theme ships no ink/surface rungs', () => {
    const css = buildSystemSchemeCss({
      ...DARK_SCHEME,
      brightForeground: undefined,
      darkForeground: undefined,
      darkBackground: undefined,
    })!;
    // Base-sheet literals: --ink-strong is a distinct brighter step than
    // --ink in both modes; without bright_foreground both fall back to the
    // plain foreground. --ink-muted falls back to the derived alpha mix
    // (0.65 dark / 0.66 light).
    expect(css).toContain('--ink-strong: #cdd6f4;');
    expect(css).toContain(
      '--ink-muted: color-mix(in srgb, var(--ink) 65%, transparent);',
    );
    expect(css).toContain(
      '--surface-0: color-mix(in srgb, var(--surface-1) 80%, black);',
    );
  });

  it('falls back to a derived mid tone when the palette has no lighter_background', () => {
    const css = buildSystemSchemeCss({ ...DARK_SCHEME, lighterBackground: undefined })!;
    expect(css).toContain('color-mix(in srgb, var(--ink) 10%, var(--surface-1))');
  });

  it('sets the OS font stack and the Material typography font tokens', () => {
    for (const scheme of [DARK_SCHEME, { ...DARK_SCHEME, isDark: false }]) {
      const css = buildSystemSchemeCss(scheme)!;
      expect(css).toContain('--font-primary-stack: monospace;');
      expect(css).toContain('--mat-button-text-label-text-font: monospace;');
      expect(css).toContain('--mat-form-field-container-text-font: monospace;');
      // The backdrop hide rule ships in every active payload, dark and light.
      expect(css).toContain('body.isDarkTheme:before {');
      expect(css).toContain('display: none;');
    }
  });

  it('maps a rounded OS window rounding onto the card radius and the Material container shapes', () => {
    const css = buildSystemSchemeCss({ ...DARK_SCHEME, cornerRadius: 10 })!;
    expect(css).toContain('--card-border-radius: 10px;');
    expect(css).toContain('--mat-menu-container-shape: 10px;');
  });

  it('goes fully square on the container family and ladder for a 0px rounding', () => {
    const css = buildSystemSchemeCss({ ...DARK_SCHEME, cornerRadius: 0 })!;
    expect(css).toContain('--radius-md: 0px;');
    expect(css).toContain('--mat-menu-container-shape: 0px;');
  });

  it('leaves the base radii untouched when the payload carries no cornerRadius', () => {
    const css = buildSystemSchemeCss(DARK_SCHEME)!;
    expect(css).not.toContain('--card-border-radius: ');
    expect(css).not.toContain('--radius-xs: 0px');
  });

  it('maps the radius on accent-only payloads too (radius is mode-independent like fonts)', () => {
    const css = buildSystemSchemeCss({
      isDark: true,
      accent: '#cba6f7',
      cornerRadius: 10,
    })!;
    expect(css).toContain('--card-border-radius: 10px;');
  });
});

describe('SystemColorSchemeService', () => {
  let eaListeners: ((payload: unknown) => void)[];
  let storedPayload: unknown;

  const setEa = (ea: TestEa | null): void => {
    (window as unknown as { ea: unknown }).ea = ea;
  };

  const buildService = (): SystemColorSchemeService => {
    TestBed.configureTestingModule({
      providers: [{ provide: IS_ELECTRON_TOKEN, useValue: true }],
    });
    const service = TestBed.inject(SystemColorSchemeService);
    service.init();
    TestBed.flushEffects();
    return service;
  };

  const enableMatch = (service: SystemColorSchemeService): void => {
    service.setMatchSystemTheme(true);
    TestBed.flushEffects();
  };

  const pushScheme = (payload: unknown): void => {
    eaListeners.forEach((listener) => listener(payload));
    TestBed.flushEffects();
  };

  const styleEl = (): HTMLElement | null =>
    (TestBed.inject(DOCUMENT) as Document).getElementById(SYSTEM_SCHEME_STYLESHEET_ID);

  beforeEach(() => {
    eaListeners = [];
    storedPayload = null;
    localStorage.removeItem(LS.IS_MATCH_SYSTEM_THEME);
    localStorage.removeItem(LS.CUSTOM_THEME);
    document.getElementById(SYSTEM_SCHEME_STYLESHEET_ID)?.remove();
    document.getElementById('custom-theme-stylesheet')?.remove();
    setEa({
      getOsColorScheme: () => storedPayload,
      onOsColorSchemeChanged: (listener: (payload: unknown) => void) => {
        eaListeners.push(listener);
      },
    });
    document.getElementById(SYSTEM_SCHEME_STYLESHEET_ID)?.remove();
  });

  afterEach(() => {
    setEa(null);
    localStorage.removeItem(LS.IS_MATCH_SYSTEM_THEME);
    localStorage.removeItem(LS.CUSTOM_THEME);
    document.getElementById(SYSTEM_SCHEME_STYLESHEET_ID)?.remove();
    document.getElementById('custom-theme-stylesheet')?.remove();
    TestBed.resetTestingModule();
  });

  it('applies nothing while the toggle is off, even with a palette and default colors', () => {
    let latest: unknown;
    const service = buildService();
    service.paletteOverride$.subscribe((o) => (latest = o));

    pushScheme(DARK_SCHEME);

    expect(styleEl()).toBeNull();
    expect(service.appliedSchemeName()).toBeNull();
    expect(latest).toBeNull();
  });

  it('applies the OS surfaces and palette override once the toggle is on', () => {
    let latest: unknown;
    const service = buildService();
    service.paletteOverride$.subscribe((o) => (latest = o));
    enableMatch(service);

    pushScheme(DARK_SCHEME);

    const style = styleEl();
    expect(style).not.toBeNull();
    expect(style?.textContent).toContain('--surface-1: #1e1e2e;');
    expect(service.appliedSchemeName()).toBe('Mocha');
    expect(latest).toEqual({ primary: '#cba6f7', accent: '#cba6f7', warn: '#f38ba8' });
  });

  it('suspends a conflicting custom stylesheet while on and restores it when off', () => {
    // A picked theme whose stylesheet sets the same tokens the OS sheet sets
    // (e.g. `cybr.css` --bg/--card-bg): while matching, it must not win.
    localStorage.setItem(LS.CUSTOM_THEME, 'builtin:cybr');
    const customEl = document.createElement('style');
    customEl.id = 'custom-theme-stylesheet';
    customEl.textContent = ':root { --bg: #0f0f1b; }';
    document.head.appendChild(customEl);

    const service = buildService();
    enableMatch(service);
    pushScheme(DARK_SCHEME);

    const style = styleEl();
    expect(style).not.toBeNull();
    expect(style?.textContent).toContain('--surface-1: #1e1e2e;');
    // Suspended, not unapplied: the selection stays in CustomThemeService.
    expect(customEl.getAttribute('media')).toBe('not all');
    expect(localStorage.getItem(LS.CUSTOM_THEME)).toBe('builtin:cybr');

    service.setMatchSystemTheme(false);
    TestBed.flushEffects();

    expect(styleEl()).toBeNull();
    expect(customEl.hasAttribute('media')).toBeFalse();
  });

  it('stays inert when the stored preference is on but no palette exists', () => {
    // Persisted ON + palette missing (restart after the theme dir vanished):
    // nothing applies, the effective gate is off and the preference stays
    // reachable for the UI to render the toggle.
    localStorage.setItem(LS.IS_MATCH_SYSTEM_THEME, 'true');
    storedPayload = null;
    let latest: unknown;
    const service = buildService();
    service.paletteOverride$.subscribe((o) => (latest = o));

    expect(service.matchSystemThemePref()).toBeTrue();
    expect(service.isMatchSystemTheme()).toBeFalse();
    expect(styleEl()).toBeNull();
    expect(service.appliedSchemeName()).toBeNull();
    expect(latest).toBeNull();

    // A palette arriving later still turns matching on without another set.
    pushScheme(DARK_SCHEME);
    expect(service.isMatchSystemTheme()).toBeTrue();
    expect(styleEl()).not.toBeNull();
  });

  it('publishes the palette isDark as the dark/light override while on', () => {
    let override: boolean | null = null;
    const service = buildService();
    service.isDarkModeOverride$.subscribe((o) => (override = o));
    enableMatch(service);
    pushScheme(DARK_SCHEME);
    expect(override).toBeTrue();

    // Omarchy theme flips light: the app's effective mode follows, live.
    pushScheme({ ...DARK_SCHEME, isDark: false, background: '#f8f8f7', name: 'Light' });
    expect(override).toBeFalse();

    service.setMatchSystemTheme(false);
    TestBed.flushEffects();
    expect(override).toBeNull();
  });

  it('removes the stylesheet and override when the toggle goes back off', () => {
    let latest: unknown;
    const service = buildService();
    service.paletteOverride$.subscribe((o) => (latest = o));
    enableMatch(service);
    pushScheme(DARK_SCHEME);
    expect(styleEl()).not.toBeNull();
    expect(latest).toEqual({ primary: '#cba6f7', accent: '#cba6f7', warn: '#f38ba8' });

    service.setMatchSystemTheme(false);
    TestBed.flushEffects();

    expect(styleEl()).toBeNull();
    expect(service.appliedSchemeName()).toBeNull();
    expect(latest).toBeNull();
  });

  it('persists the toggle to localStorage (guarded like darkMode)', () => {
    const service = buildService();

    service.setMatchSystemTheme(true);
    TestBed.flushEffects();
    expect(localStorage.getItem(LS.IS_MATCH_SYSTEM_THEME)).toBe('true');

    service.setMatchSystemTheme(false);
    TestBed.flushEffects();
    expect(localStorage.getItem(LS.IS_MATCH_SYSTEM_THEME)).toBe('false');
  });

  it('reads the persisted toggle on startup and applies without another set', () => {
    localStorage.setItem(LS.IS_MATCH_SYSTEM_THEME, 'true');
    storedPayload = DARK_SCHEME;
    const service = buildService();
    expect(service.matchSystemThemePref()).toBeTrue();
    expect(service.isMatchSystemTheme()).toBeTrue();
    expect(styleEl()).not.toBeNull();
    expect(service.appliedSchemeName()).toBe('Mocha');
  });

  it('ignores inert isDark-only pushes and keeps the last good palette', () => {
    const service = buildService();
    enableMatch(service);
    pushScheme(DARK_SCHEME);
    expect(styleEl()).not.toBeNull();

    pushScheme({ isDark: false });
    expect(styleEl()).not.toBeNull();
    expect(service.osScheme()?.background).toBe('#1e1e2e');
  });

  it('updates in place when the omarchy theme changes', () => {
    const service = buildService();
    enableMatch(service);
    pushScheme(DARK_SCHEME);
    pushScheme({ ...DARK_SCHEME, isDark: false, background: '#f8f8f7', name: 'Light' });

    const style = styleEl();
    expect(style?.textContent).toContain('--surface-1: #f8f8f7;');
    expect(style?.textContent).toMatch(/^body \{/m);
    expect(service.appliedSchemeName()).toBe('Light');
  });
});
