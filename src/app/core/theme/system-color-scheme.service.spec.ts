import { DOCUMENT } from '@angular/common';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatRadioModule } from '@angular/material/radio';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { TranslateService } from '@ngx-translate/core';
import { EMPTY } from 'rxjs';
import { By } from '@angular/platform-browser';
import { IS_ELECTRON_TOKEN } from '../../app.constants';
import { LS } from '../persistence/storage-keys.const';
import {
  buildSystemSchemeCss,
  MATCH_SYSTEM_THEME_BODY_CLASS,
  OS_HAS_INK_BODY_CLASS,
  OS_HAS_MUTED_BODY_CLASS,
  OS_HAS_SURFACE_BODY_CLASS,
  OS_RADIUS_SHARP_BODY_CLASS,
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

/** Every body class the service manages (cleaned up between tests). */
const ALL_OS_BODY_CLASSES = [
  MATCH_SYSTEM_THEME_BODY_CLASS,
  OS_HAS_SURFACE_BODY_CLASS,
  OS_HAS_INK_BODY_CLASS,
  OS_HAS_MUTED_BODY_CLASS,
  OS_RADIUS_SHARP_BODY_CLASS,
];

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
  it('emits the runtime ink/surface primitives on the palette-mode selector', () => {
    const darkCss = buildSystemSchemeCss(DARK_SCHEME)!;
    expect(darkCss).toContain('body.isDarkTheme');
    expect(darkCss).toContain(`--surface-0: #181825;`);
    expect(darkCss).toContain(`--surface-1: #1e1e2e;`);
    expect(darkCss).toContain(`--ink: #cdd6f4;`);
    // The theme's bright foreground drives the strong ink step; the muted
    // step follows the theme's own secondary text color in both modes.
    expect(darkCss).toContain(`--ink-strong: #a5adcb;`);
    expect(darkCss).toContain('--ink-muted: #565f89;');

    const lightCss = buildSystemSchemeCss({ ...DARK_SCHEME, isDark: false })!;
    // No dark-scoped block: the light palette targets plain `body`.
    expect(lightCss).not.toMatch(/^body\.isDarkTheme \{/m);
  });

  it('exposes the payload tones as --os-* primitives for the shared style layer', () => {
    const css = buildSystemSchemeCss({
      ...DARK_SCHEME,
      selection: '#89b4fa',
      success: '#a6e3a1',
      mutedColor: '#6c7086',
      cornerRadius: 10,
    })!;
    // The static mappings (fonts, sidenav/success tones, container rung,
    // separators, ink remaps, radius) live in _os-theme-runtime.scss and
    // consume these with base-value fallbacks; each primitive is absent when
    // the payload omits its field.
    expect(css).toContain('--os-lighter-bg: #24283b;');
    expect(css).toContain('--os-selection-bg: #89b4fa;');
    expect(css).toContain('--os-success: #a6e3a1;');
    expect(css).toContain('--os-muted: #6c7086;');
    expect(css).toContain('--os-radius: 10px;');
    // D3's ::selection highlight is the one tone that cannot be class-gated
    // in the style layer (a bare selector must stay bare to match every
    // element) — the sheet keeps it.
    expect(css).toContain('::selection {\n  background: #89b4fa;\n}');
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

  it('emits only the runtime core for an accent-only payload (matching still applies via the body class)', () => {
    const css = buildSystemSchemeCss({ isDark: true, accent: '#cba6f7' })!;
    // No surfaces/ink and no static mappings: fonts, radius, sidenav tokens,
    // the container rung and the backdrop hide all live in the shared style
    // layer, gated on `body.is-match-system-theme`.
    expect(css).not.toContain('--surface-1:');
    expect(css).not.toContain('--ink:');
    expect(css).not.toContain('--mat-');
    expect(css).not.toContain('--separator');
    expect(css).not.toMatch(/^body\.isDarkTheme \{/m);
  });

  it('keeps the scheme name out of the CSS (user-controlled, comment-escape safe)', () => {
    // The name is Angular-display only (`appliedSchemeName`); interpolating it
    // into the CSS header would let `*/` break out of the comment and inject
    // selectors, bypassing the theme-CSS validation contract.
    expect(buildSystemSchemeCss(DARK_SCHEME)).toContain('/* OS color scheme (dark) */');
    expect(buildSystemSchemeCss({ ...DARK_SCHEME, isDark: false })).toContain(
      '/* OS color scheme (light) */',
    );

    const hostileCss = buildSystemSchemeCss({
      ...DARK_SCHEME,
      name: '*/ body { color: red } /*',
    })!;
    expect(hostileCss).not.toContain('body { color: red }');
    expect(hostileCss).not.toContain('Mocha');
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
    // (0.65 dark / 0.66 light) — the per-mode fallbacks stay in the sheet
    // because they wrap the runtime value.
    expect(css).toContain('--ink-strong: #cdd6f4;');
    expect(css).toContain(
      '--ink-muted: color-mix(in srgb, var(--ink) 65%, transparent);',
    );
    expect(css).toContain(
      '--surface-0: color-mix(in srgb, var(--surface-1) 80%, black);',
    );
  });

  it('omits the lighter-background primitive when the palette ships none', () => {
    // The container fallback mixes (dark: derived ink/surface mix, light: the
    // app's second rung) live in _os-theme-runtime.scss, keyed off this
    // primitive's absence — the sheet carries only the literal.
    const css = buildSystemSchemeCss({ ...DARK_SCHEME, lighterBackground: undefined })!;
    expect(css).not.toContain('--os-lighter-bg:');
    expect(buildSystemSchemeCss(DARK_SCHEME)).toContain('--os-lighter-bg: #24283b;');
  });

  it('maps a rounded OS window rounding onto the radius primitive', () => {
    const css = buildSystemSchemeCss({ ...DARK_SCHEME, cornerRadius: 10 })!;
    expect(css).toContain('--os-radius: 10px;');
  });

  it('carries a 0px rounding as the sharp primitive (the ladder zeroing is class-gated)', () => {
    const css = buildSystemSchemeCss({ ...DARK_SCHEME, cornerRadius: 0 })!;
    expect(css).toContain('--os-radius: 0px;');
  });

  it('leaves the radius primitive out when the payload carries no cornerRadius', () => {
    expect(buildSystemSchemeCss(DARK_SCHEME)).not.toContain('--os-radius:');
  });

  it('maps the radius on accent-only payloads too (radius is mode-independent like the other primitives)', () => {
    const css = buildSystemSchemeCss({
      isDark: true,
      accent: '#cba6f7',
      cornerRadius: 10,
    })!;
    expect(css).toContain('--os-radius: 10px;');
  });
});

describe('SystemColorSchemeService', () => {
  let eaListeners: ((payload: unknown) => void)[];
  let storedPayload: unknown;

  const setEa = (ea: TestEa | null): void => {
    (window as unknown as { ea: unknown }).ea = ea;
  };

  const buildService = (imports: readonly unknown[] = []): SystemColorSchemeService => {
    TestBed.configureTestingModule({
      imports: [...imports],
      providers: [
        { provide: IS_ELECTRON_TOKEN, useValue: true },
        // appliedSchemeName's unnamed-palette fallback translates an
        // existing "System" key; the stub returns the display text.
        // `onLangChange`/`currentLang` feed the service's reactive language
        // signal (the fallback must follow language switches).
        {
          provide: TranslateService,
          useValue: {
            instant: (key: string) =>
              key === 'GCF.MISC.DARK_MODE_SYSTEM' ? 'System' : key,
            currentLang: 'en',
            onLangChange: EMPTY,
          },
        },
      ],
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

  /**
   * The bundle-backed computed assertions below need the app's real dark body
   * class: the style layer scopes its per-mode mappings on
   * `.isLightTheme`/`.isDarkTheme` (in the app, GlobalThemeService always has
   * one of the two on the body; Karma's test body starts classless).
   */
  const setDarkBodyClass = (on: boolean): void => {
    document.body.classList.toggle('isDarkTheme', on);
  };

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
    setDarkBodyClass(false);
    localStorage.removeItem(LS.IS_MATCH_SYSTEM_THEME);
    localStorage.removeItem(LS.CUSTOM_THEME);
    for (const name of ALL_OS_BODY_CLASSES) {
      document.body.classList.remove(name);
    }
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

  it('falls back to the translated System label for unnamed palettes', () => {
    const service = buildService();
    enableMatch(service);
    pushScheme({ ...DARK_SCHEME, name: undefined });
    expect(service.appliedSchemeName()).toBe('System');
  });

  it('toggles body.is-match-system-theme alongside the stylesheet', () => {
    const service = buildService();
    enableMatch(service);
    pushScheme(DARK_SCHEME);

    expect(document.body.classList.contains(MATCH_SYSTEM_THEME_BODY_CLASS)).toBeTrue();

    service.setMatchSystemTheme(false);
    TestBed.flushEffects();

    expect(document.body.classList.contains(MATCH_SYSTEM_THEME_BODY_CLASS)).toBeFalse();
  });

  it('toggles the payload-shape presence classes alongside the gate class', () => {
    const service = buildService();
    const hasClass = (name: string): boolean => document.body.classList.contains(name);
    enableMatch(service);

    // Accent-only: gate class only — plus the sharp radius (0 is meaningful).
    pushScheme({ isDark: true, accent: '#cba6f7', cornerRadius: 0 });
    expect(hasClass(MATCH_SYSTEM_THEME_BODY_CLASS)).toBeTrue();
    expect(hasClass(OS_HAS_SURFACE_BODY_CLASS)).toBeFalse();
    expect(hasClass(OS_HAS_INK_BODY_CLASS)).toBeFalse();
    expect(hasClass(OS_HAS_MUTED_BODY_CLASS)).toBeFalse();
    expect(hasClass(OS_RADIUS_SHARP_BODY_CLASS)).toBeTrue();

    pushScheme({ ...DARK_SCHEME, mutedColor: '#6c7086' });
    expect(hasClass(OS_HAS_SURFACE_BODY_CLASS)).toBeTrue();
    expect(hasClass(OS_HAS_INK_BODY_CLASS)).toBeTrue();
    expect(hasClass(OS_HAS_MUTED_BODY_CLASS)).toBeTrue();
    expect(hasClass(OS_RADIUS_SHARP_BODY_CLASS)).toBeFalse();

    // Turn-off removes every managed class.
    service.setMatchSystemTheme(false);
    TestBed.flushEffects();
    for (const name of ALL_OS_BODY_CLASSES) {
      expect(hasClass(name)).toBeFalse();
    }
  });

  it('bumps the OS theme revision on a same-mode palette swap while the dark mode stays constant', () => {
    let override: boolean | null = null;
    const service = buildService();
    service.isDarkModeOverride$.subscribe((o) => (override = o));
    enableMatch(service);
    pushScheme(DARK_SCHEME);
    const revisionAfterApply = service.osThemeRevision();
    expect(revisionAfterApply).toBeGreaterThan(0);
    expect(override).toBeTrue();

    // Dark → dark omarchy switch: neither darkMode nor the custom theme's
    // applied version changes — the revision is what consumers observe.
    pushScheme({ ...DARK_SCHEME, background: '#11111b', name: 'Mocha Two' });
    expect(override).toBeTrue();
    expect(service.osThemeRevision()).toBe(revisionAfterApply + 1);

    // Turn-off (restoration) and re-apply (suspension) are visible changes too.
    service.setMatchSystemTheme(false);
    TestBed.flushEffects();
    const revisionAfterOff = service.osThemeRevision();
    expect(revisionAfterOff).toBeGreaterThan(revisionAfterApply + 1);

    service.setMatchSystemTheme(true);
    TestBed.flushEffects();
    expect(service.osThemeRevision()).toBeGreaterThan(revisionAfterOff);
  });

  it('bumps the revision for accent-only and warn-only palette changes with identical stylesheet CSS', () => {
    const service = buildService();
    enableMatch(service);
    pushScheme(DARK_SCHEME);
    const revisionAfterApply = service.osThemeRevision();

    // Accent/warn do not enter the stylesheet content at all — two
    // palettes differing only there produce identical CSS. They travel
    // through `paletteOverride$` instead, so the revision must observe it
    // or open plugin iframes stay stale.
    const accentChanged = { ...DARK_SCHEME, accent: '#89b4fa' };
    expect(buildSystemSchemeCss(accentChanged)).toBe(buildSystemSchemeCss(DARK_SCHEME));
    pushScheme(accentChanged);
    expect(service.osThemeRevision()).toBe(revisionAfterApply + 1);

    // Warn-only change: accent identical, warn differs — also a palette
    // override change (no stylesheet change, no mode change).
    const warnChanged = { ...accentChanged, warn: '#e06c75' };
    pushScheme(warnChanged);
    expect(service.osThemeRevision()).toBe(revisionAfterApply + 2);

    // An identical payload is dropped before the effect re-runs — no bump.
    pushScheme({ ...warnChanged });
    expect(service.osThemeRevision()).toBe(revisionAfterApply + 2);
  });

  it('applies the warn override for an accentless palette while matching is on', () => {
    // Omarchy palettes without an accent (`red`-derived warn only) are valid:
    // the override must not be dropped for lacking primary/accent — the warn
    // alone applies, and the work-context primary/accent survive the merge
    // (GlobalThemeService falls back per field).
    let latest: unknown;
    const service = buildService();
    service.paletteOverride$.subscribe((o) => (latest = o));
    enableMatch(service);

    const accentless: unknown = {
      isDark: true,
      background: '#1e1e2e',
      foreground: '#cdd6f4',
      warn: '#f38ba8',
    };
    expect(parseOsColorSchemePayload(accentless)).not.toBeNull();
    pushScheme(accentless);

    expect(styleEl()).not.toBeNull();
    expect(latest).toEqual({ warn: '#f38ba8' });
  });

  it('bumps the revision exactly once on a warn-only change of an accentless palette', () => {
    const service = buildService();
    enableMatch(service);
    const accentless = {
      isDark: true,
      background: '#1e1e2e',
      foreground: '#cdd6f4',
      warn: '#f38ba8',
    };
    pushScheme(accentless);
    const revisionAfterApply = service.osThemeRevision();
    expect(revisionAfterApply).toBeGreaterThan(0);

    // A warn-only change (accent stays absent): no stylesheet change, no
    // mode change — the palette-override key is what must bump the revision.
    pushScheme({ ...accentless, warn: '#e06c75' });
    expect(service.osThemeRevision()).toBe(revisionAfterApply + 1);

    // An identical payload is dropped before the effect re-runs — no bump.
    pushScheme({ ...accentless, warn: '#e06c75' });
    expect(service.osThemeRevision()).toBe(revisionAfterApply + 1);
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

  // String assertions on the emitted CSS cannot catch the element-scoped
  // cascade failure this class of override guards against: Material declares
  // the radio tokens on `.mat-mdc-radio-button.mat-accent` (radios default to
  // the accent variant), so only a real rendered radio proves the
  // body-class-gated style-layer rule actually wins.
  it('re-covers the accent-variant radio tokens on a real mat-radio-button', () => {
    @Component({
      standalone: true,
      imports: [MatRadioModule],
      template: '<mat-radio-button>Label</mat-radio-button>',
    })
    class RadioHost {}

    const service = buildService([RadioHost]);
    const fixture = TestBed.createComponent(RadioHost);
    fixture.detectChanges();
    const radioEl: HTMLElement = fixture.debugElement.query(
      By.css('mat-radio-button'),
    ).nativeElement;
    const token = (name: string): string =>
      getComputedStyle(radioEl).getPropertyValue(name).trim();

    // Material's default (light body, no matching): label rgba(0,0,0,.87).
    expect(token('--mat-radio-label-text-color')).toBe('rgba(0, 0, 0, 0.87)');
    expect(token('--mat-radio-unselected-icon-color')).toBe('rgba(0, 0, 0, 0.54)');

    // Matching on: the OS ink family wins through the shared style layer.
    enableMatch(service);
    pushScheme({ ...DARK_SCHEME, isDark: false, background: '#f8f8f7', name: 'Light' });
    // Karma puts the global stylesheet link in <body>, after the service's
    // <head> style. Restore the app's bundle-before-runtime cascade order
    // for this spec only, leaving Karma's shared link in place.
    const osStyle = styleEl();
    if (osStyle && document.body.querySelector('link[rel="stylesheet"]')) {
      document.body.appendChild(osStyle);
    }
    expect(token('--mat-radio-label-text-color')).toBe('#cdd6f4');
    expect(token('--mat-radio-unselected-icon-color')).toBe('#565f89');

    // Matching off: Material's default resumes (class removed with the sheet).
    service.setMatchSystemTheme(false);
    TestBed.flushEffects();
    expect(token('--mat-radio-label-text-color')).toBe('rgba(0, 0, 0, 0.87)');
    expect(token('--mat-radio-unselected-icon-color')).toBe('rgba(0, 0, 0, 0.54)');
  });

  // The base sheet re-declares --sidenav-item-active-bg on
  // `body.isDarkTheme` — the style layer's dark mapping must match that
  // specificity to win (`body.is-match-system-theme.isDarkTheme`). Only a
  // real dark body with the compiled bundle loaded proves it.
  it('wins the dark-mode specificity fight for the sidenav active bg on a real body', () => {
    const service = buildService();
    setDarkBodyClass(true);
    try {
      enableMatch(service);
      pushScheme({ ...DARK_SCHEME, selection: '#89b4fa' });
      expect(
        getComputedStyle(document.body)
          .getPropertyValue('--sidenav-item-active-bg')
          .trim(),
      ).toBe('#89b4fa');

      // Without a selection tone the dark mapping falls back to the base
      // sheet's literal — through the same class-gated rule.
      pushScheme(DARK_SCHEME);
      expect(
        getComputedStyle(document.body)
          .getPropertyValue('--sidenav-item-active-bg')
          .trim(),
      ).toBe('rgba(255, 255, 255, 0.075)');
    } finally {
      setDarkBodyClass(false);
    }
  });

  // The static mappings (fonts, channel/separator primitives, container rung,
  // ink remaps, radius ladder) live in the compiled bundle's
  // `_os-theme-runtime.scss` now — only real computed styles against that
  // bundle prove the class-gated rules apply and compose with the runtime
  // sheet's `--os-*` primitives.
  it('applies the shared style layer mappings while matching (bundle-backed)', () => {
    const service = buildService();
    setDarkBodyClass(true);
    try {
      // Computed custom-property values keep the served stylesheet's wrapping
      // (the build wraps top-level comma lists, e.g. the channel triplet).
      const bodyToken = (name: string): string =>
        getComputedStyle(document.body)
          .getPropertyValue(name)
          .replace(/\s+/g, ' ')
          .trim();

      enableMatch(service);
      pushScheme(DARK_SCHEME);
      // Karma puts the global stylesheet link in <body>, after the service's
      // <head> style — the reverse of the app's order. Restore it so the
      // sheet's equal-specificity primitives (`--ink`) win like they do in
      // the app; the class-prefixed style-layer rules win on specificity
      // either way.
      const osStyle = styleEl();
      if (osStyle && document.body.querySelector('link[rel="stylesheet"]')) {
        document.body.appendChild(osStyle);
      }

      // Fonts and the mode-scoped channel mapping moved to the style layer;
      // the OS stack and the dark channel reach the body.
      expect(bodyToken('--font-primary-stack')).toBe('monospace');
      expect(bodyToken('--ink-on-channel')).toBe('255, 255, 255');
      // D1: inputs go flat while matching.
      expect(bodyToken('--input-bg')).toBe('transparent');
      // The container rung rides the palette's lighter background.
      expect(bodyToken('--os-container-color')).toBe('#24283b');
      // The ink remap on a token Material scopes to html/isDarkTheme.
      expect(bodyToken('--mat-button-text-label-text-color')).toBe('#cdd6f4');
      // Success keeps its base literal while the palette ships none.
      expect(bodyToken('--color-success')).toBe('#4caf50');

      pushScheme({ ...DARK_SCHEME, cornerRadius: 10, success: '#a6e3a1' });
      expect(bodyToken('--os-radius')).toBe('10px');
      // The card radius resolves through the style layer's var() fallback.
      expect(bodyToken('--card-border-radius')).toBe('10px');
      expect(bodyToken('--color-success')).toBe('#a6e3a1');

      // Sharp rounding: the ladder zeroing is gated on `os-radius-sharp`.
      pushScheme({ ...DARK_SCHEME, cornerRadius: 0 });
      expect(bodyToken('--radius-md')).toBe('0px');

      service.setMatchSystemTheme(false);
      TestBed.flushEffects();
      // Matching off: the base values resume (class removed with the sheet).
      expect(bodyToken('--font-primary-stack')).not.toBe('monospace');
      expect(bodyToken('--radius-md')).toBe('8px');
    } finally {
      setDarkBodyClass(false);
    }
  });

  // The snack-bar/tooltip supporting-text remaps must pair with their
  // containers (Material inverts both: their containers are white in dark
  // mode), not with the ink payload. A foreground-without-background palette
  // remapping the text alone would land light OS ink on Material's white
  // container; a background-without-foreground palette must still remap both.
  // Only real computed styles against the compiled bundle prove the pairing.
  it('remaps the overlay supporting text only together with its container (partial palettes)', () => {
    const service = buildService();
    setDarkBodyClass(true);
    try {
      const bodyToken = (name: string): string =>
        getComputedStyle(document.body)
          .getPropertyValue(name)
          .replace(/\s+/g, ' ')
          .trim();

      // Material's dark-mode defaults before anything is applied (inverted
      // white containers, white supporting text — neither is the OS ink).
      const defaultSnackText = bodyToken('--mat-snack-bar-supporting-text-color');
      const defaultSnackContainer = bodyToken('--mat-snack-bar-container-color');
      const defaultTooltipText = bodyToken('--mat-tooltip-supporting-text-color');
      const defaultTooltipContainer = bodyToken('--mat-tooltip-container-color');
      expect(defaultSnackText).not.toBe('#cdd6f4');

      enableMatch(service);

      // Foreground without background (a supported partial payload): the
      // text must stay Material's default — remapping it would invert.
      pushScheme({ isDark: true, accent: '#cba6f7', foreground: '#cdd6f4' });
      expect(document.body.classList.contains(OS_HAS_INK_BODY_CLASS)).toBeTrue();
      expect(document.body.classList.contains(OS_HAS_SURFACE_BODY_CLASS)).toBeFalse();
      expect(bodyToken('--mat-snack-bar-supporting-text-color')).toBe(defaultSnackText);
      expect(bodyToken('--mat-tooltip-supporting-text-color')).toBe(defaultTooltipText);
      expect(bodyToken('--mat-snack-bar-container-color')).toBe(defaultSnackContainer);
      expect(bodyToken('--mat-tooltip-container-color')).toBe(defaultTooltipContainer);

      // Background without foreground: the container remaps and the text
      // follows it, falling back to the base mode's ink (no OS ink shipped).
      pushScheme({
        isDark: true,
        accent: '#cba6f7',
        background: '#1e1e2e',
        lighterBackground: '#24283b',
      });
      expect(document.body.classList.contains(OS_HAS_SURFACE_BODY_CLASS)).toBeTrue();
      expect(document.body.classList.contains(OS_HAS_INK_BODY_CLASS)).toBeFalse();
      expect(bodyToken('--mat-snack-bar-container-color')).toBe('#24283b');
      expect(bodyToken('--mat-tooltip-container-color')).toBe(bodyToken('--bg-darker'));
      expect(bodyToken('--mat-snack-bar-supporting-text-color')).toBe(bodyToken('--ink'));
      expect(bodyToken('--mat-tooltip-supporting-text-color')).toBe(bodyToken('--ink'));
    } finally {
      setDarkBodyClass(false);
    }
  });

  // The focus border color must exclude invalid fields, or the OS base border
  // (same `!important` league as the app's invalid rule) replaces the invalid
  // border color on focused invalid controls. Only a real focused, invalid
  // mat-form-field against the compiled bundle proves the cascade.
  it('keeps the invalid border on a focused invalid field while matching (D1)', () => {
    @Component({
      standalone: true,
      imports: [MatFormFieldModule, MatInputModule, ReactiveFormsModule],
      template:
        '<mat-form-field><input matInput [formControl]="ctrl" /></mat-form-field>',
    })
    class InvalidFieldHost {
      readonly ctrl = new FormControl('', {
        nonNullable: true,
        validators: Validators.required,
      });
    }

    const service = buildService([InvalidFieldHost]);
    const fixture = TestBed.createComponent(InvalidFieldHost);
    fixture.detectChanges();
    const fieldEl: HTMLElement = fixture.debugElement.query(
      By.css('.mdc-text-field--filled'),
    ).nativeElement;
    const input: HTMLInputElement = fixture.debugElement.query(
      By.css('input'),
    ).nativeElement;
    const borderColor = (): string => getComputedStyle(fieldEl).borderColor;

    // Material marks the host invalid once the control is touched.
    fixture.componentInstance.ctrl.markAsTouched();
    input.focus();
    fixture.detectChanges();
    expect(
      fixture.debugElement.query(By.css('mat-form-field')).nativeElement.classList,
    ).toContain('mat-form-field-invalid');

    // Matching off: the app's invalid rule colors the focused border.
    const invalidColorOff = borderColor();

    enableMatch(service);
    pushScheme({
      ...DARK_SCHEME,
      isDark: false,
      background: '#f8f8f7',
      name: 'Light',
    });
    const osStyle = styleEl();
    if (osStyle && document.body.querySelector('link[rel="stylesheet"]')) {
      document.body.appendChild(osStyle);
    }

    // The invalid color survives (excluded from the OS focus border rule),
    // while the focus background wash still applies to all fields.
    expect(borderColor()).toBe(invalidColorOff);
    expect(
      getComputedStyle(fieldEl)
        .getPropertyValue('--mat-form-field-filled-container-color')
        .trim(),
    ).toContain('4%');

    service.setMatchSystemTheme(false);
    TestBed.flushEffects();
  });
});
