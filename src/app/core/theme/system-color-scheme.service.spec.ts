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

  it('adds design-round tokens for selection, success and muted tones', () => {
    const css = buildSystemSchemeCss({
      ...DARK_SCHEME,
      selection: '#89b4fa',
      success: '#a6e3a1',
      mutedColor: '#6c7086',
    })!;
    // D2: sidenav accent follows the Material-owned --c-primary in both modes.
    expect(css).toContain('--sidenav-active-text: var(--c-primary);');
    // D3: the selection tone replaces the brand color-mix and drives ::selection.
    expect(css).toContain('::selection {\n  background: #89b4fa;\n}');
    // D4: both success token names exist in the base sheet.
    expect(css).toContain('--color-success: #a6e3a1;');
    expect(css).toContain('--success-green: #a6e3a1;');
    // D5: muted chrome tints outlines/tracks only.
    expect(css).toContain(
      '--chip-outline-color: color-mix(in srgb, #6c7086 45%, transparent);',
    );
    expect(css).toContain('--progress-bg: color-mix(in srgb, #6c7086 20%, transparent);');

    // The base sheet re-declares --sidenav-item-active-bg on
    // `body.isDarkTheme` (rgba(255,255,255,.075)) — higher specificity than
    // plain body wins regardless of order, so the dark tone is emitted on
    // the matching-mode selector; light stays on plain `body` (its base
    // value sits on the zero-specificity `:where(body, …)` layer).
    expect(css).toContain('body.isDarkTheme {\n  --sidenav-item-active-bg: #89b4fa;\n}');
    const lightCss = buildSystemSchemeCss({
      ...DARK_SCHEME,
      isDark: false,
      selection: '#89b4fa',
    })!;
    expect(lightCss).toContain('--sidenav-item-active-bg: #89b4fa;');
    expect(lightCss).not.toMatch(/^body\.isDarkTheme \{\n\s*--sidenav-item-active-bg/m);
  });

  it('goes flat on inputs while matching (D1)', () => {
    const css = buildSystemSchemeCss(DARK_SCHEME)!;
    expect(css).toContain('--input-bg: transparent;');
    expect(css).toContain(
      '.mat-mdc-form-field .mdc-text-field--filled:not(.mdc-text-field--disabled) {',
    );
    expect(css).toContain('--mat-form-field-filled-container-color: transparent;');
    expect(css).toContain(
      '.mat-mdc-form-field.mat-focused .mdc-text-field--filled:not(.mdc-text-field--disabled) {',
    );
    expect(css).toContain(
      '--mat-form-field-filled-container-color: color-mix(in srgb, rgb(var(--ink-on-channel)) 4%, transparent);',
    );
    // The focus border color excludes invalid fields: the app's invalid
    // rule (`_overwrite-material.scss`) sets it at equal specificity with
    // `!important`, and this sheet lands later — without the exclusion the
    // invalid border color would be replaced on focused invalid controls.
    expect(css).toContain(
      '.mat-mdc-form-field.mat-focused:not(.mat-form-field-invalid) ' +
        '.mdc-text-field--filled:not(.mdc-text-field--disabled) {',
    );
    // Labels/placeholders/secondary text are untouched — no lift, no accent.
    expect(css).toContain('--mat-form-field-filled-label-text-color: var(--ink-muted);');
  });

  it('maps overlay supporting text onto the base ink for a background-without-foreground palette', () => {
    // The snack-bar and tooltip containers are remapped in the background
    // block while their supporting-text tokens live in the foreground
    // block — without the fallback, text keeps Material's inverted literal
    // (white text on a light overlay in light mode, …).
    const css = buildSystemSchemeCss({
      ...DARK_SCHEME,
      foreground: undefined,
      brightForeground: undefined,
      darkForeground: undefined,
    })!;
    expect(css).not.toContain('--ink:');
    expect(css).toContain('--mat-snack-bar-supporting-text-color: var(--ink);');
    expect(css).toContain('--mat-tooltip-supporting-text-color: var(--ink);');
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
      // D6: the snack bar rides the container rung and the OS ink.
      expect(css).toContain(
        '--mat-snack-bar-container-color: var(--os-container-color);',
      );
      expect(css).toContain('--mat-snack-bar-supporting-text-color: var(--ink);');
      // The action-button token is accent-derived in the bundle and stays
      // palette-driven (not remapped here).
      expect(css).not.toContain('--mat-snack-bar-button-color:');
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

  it('falls back to a derived mid tone when the dark palette has no lighter_background', () => {
    const css = buildSystemSchemeCss({ ...DARK_SCHEME, lighterBackground: undefined })!;
    expect(css).toContain('color-mix(in srgb, var(--ink) 10%, var(--surface-1))');
  });

  it('lifts the light container fallback onto the app surface ladder instead of mixing ink in', () => {
    // Mixing ink into a light palette made menus/dialogs darker than the
    // page; light mode falls back to the app's own lift rung instead.
    const css = buildSystemSchemeCss({
      ...DARK_SCHEME,
      isDark: false,
      lighterBackground: undefined,
    })!;
    expect(css).toContain('--mat-menu-container-color: var(--surface-2);');
    expect(css).toContain('--os-container-color: var(--surface-2);');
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
    document.body.classList.remove(MATCH_SYSTEM_THEME_BODY_CLASS);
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
  // `body.isDarkTheme` — higher specificity than the sheet's plain-`body`
  // block, which loses regardless of order. Only a real dark body with the
  // compiled bundle loaded proves the matching-mode selector wins.
  it('wins the dark-mode specificity fight for the sidenav active bg on a real body', () => {
    const service = buildService();
    document.body.classList.add('isDarkTheme');
    try {
      enableMatch(service);
      pushScheme({ ...DARK_SCHEME, selection: '#89b4fa' });
      // Karma puts the global stylesheet link in <body>, after the
      // service's <head> style. Restore the app's bundle-before-runtime
      // cascade order for this spec only (see the radio spec above).
      const osStyle = styleEl();
      if (osStyle && document.body.querySelector('link[rel="stylesheet"]')) {
        document.body.appendChild(osStyle);
      }
      expect(
        getComputedStyle(document.body)
          .getPropertyValue('--sidenav-item-active-bg')
          .trim(),
      ).toBe('#89b4fa');
    } finally {
      document.body.classList.remove('isDarkTheme');
    }
  });

  // The focus border color must exclude invalid fields, or the sheet (later
  // in the head, same specificity, both `!important`) replaces the app's
  // invalid border color on focused invalid controls. Only a real focused,
  // invalid mat-form-field against the compiled bundle proves the cascade.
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
