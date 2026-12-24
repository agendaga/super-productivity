import { DOCUMENT } from '@angular/common';
import {
  computed,
  effect,
  EnvironmentInjector,
  inject,
  Injectable,
  runInInjectionContext,
  Signal,
  signal,
  untracked,
} from '@angular/core';
import { BehaviorSubject, Observable, map } from 'rxjs';
import { toSignal } from '@angular/core/rxjs-interop';
import { TranslateService } from '@ngx-translate/core';
import { IS_ELECTRON_TOKEN } from '../../app.constants';
import { Log } from '../log';
import { LS } from '../persistence/storage-keys.const';
import { T } from '../../t.const';
import { CustomThemeService } from './custom-theme.service';
import {
  OsColorScheme,
  parseOsColorSchemePayload,
} from '../../../../electron/shared-with-frontend/os-color-scheme.model';

export const SYSTEM_SCHEME_STYLESHEET_ID = 'system-color-scheme-stylesheet';

/**
 * Body class toggled alongside the OS stylesheet. Gates the shared style
 * layer (`styles/components/_os-theme-overrides.scss` and
 * `_os-theme-runtime.scss`), which carries the static OS-theme mappings and
 * re-covers the Material variant tokens Material declares at element scope —
 * declarations a body-scoped stylesheet cannot reach.
 */
export const MATCH_SYSTEM_THEME_BODY_CLASS = 'is-match-system-theme';

/**
 * Presence classes toggled alongside `is-match-system-theme` (see
 * `systemSchemeBodyClasses`). They gate the rules in the shared style layer
 * that must apply only when the payload carries the driving field — SCSS
 * cannot test a custom property's presence, and for the muted chrome the base
 * values are plain literals no static `color-mix` fallback can reproduce.
 */
export const OS_HAS_SURFACE_BODY_CLASS = 'os-has-surface';
export const OS_HAS_INK_BODY_CLASS = 'os-has-ink';
export const OS_HAS_MUTED_BODY_CLASS = 'os-has-muted';
export const OS_RADIUS_SHARP_BODY_CLASS = 'os-radius-sharp';

/** Every body class this service manages; removed together when matching turns off. */
const ALL_SYSTEM_SCHEME_BODY_CLASSES: readonly string[] = [
  MATCH_SYSTEM_THEME_BODY_CLASS,
  OS_HAS_SURFACE_BODY_CLASS,
  OS_HAS_INK_BODY_CLASS,
  OS_HAS_MUTED_BODY_CLASS,
  OS_RADIUS_SHARP_BODY_CLASS,
];

/**
 * The body classes for a payload: the gate class plus the presence classes
 * the shared style layer keys its static rules on:
 * - `os-has-surface` / `os-has-ink`: the palette carries a background /
 *   foreground (the mode-scoped block exists);
 * - `os-has-muted`: `muted` ships (chip outlines / progress tracks);
 * - `os-radius-sharp`: `cornerRadius === 0` (the app's radius ladder is
 *   zeroed; a non-zero rounding travels as `--os-radius` alone).
 */
export const systemSchemeBodyClasses = (scheme: OsColorScheme): readonly string[] => [
  MATCH_SYSTEM_THEME_BODY_CLASS,
  ...(scheme.background ? [OS_HAS_SURFACE_BODY_CLASS] : []),
  ...(scheme.foreground ? [OS_HAS_INK_BODY_CLASS] : []),
  ...(scheme.mutedColor ? [OS_HAS_MUTED_BODY_CLASS] : []),
  ...(scheme.cornerRadius === 0 ? [OS_RADIUS_SHARP_BODY_CLASS] : []),
];

/** Palette colors the OS scheme overrides while the OS palette wins. */
export interface OsPaletteOverride {
  primary?: string;
  accent?: string;
  warn?: string;
}

/**
 * Build the runtime core of the OS theme surface: the palette literals and
 * `--os-*` primitives the shared style layer composes its static mappings
 * from (three-layer contract in `styles/_css-variables.scss` and
 * `docs/theming-contract.md`).
 *
 * Split contract: every static formula and token mapping lives in
 * `styles/components/_os-theme-runtime.scss`, gated on
 * `body.is-match-system-theme` plus the presence classes above. This sheet
 * emits only what has no static form:
 * - `--os-*`: the payload tones, consumed by the style layer via
 *   `var(--os-*, <base value>)` — absent when the payload omits them, so the
 *   base values stand.
 * - `--surface-0/1`, `--ink/--ink-strong/--ink-muted`: the OS background and
 *   ink family; the darker-rung and muted-ink fallbacks are per-mode mix
 *   formulas wrapped around the runtime value, so they cannot move to a
 *   static layer.
 * - `::selection`: a bare selector applies to every element; a class-gated
 *   SCSS form would have to become a descendant selector and change what it
 *   matches (and its specificity) — kept here as a one-line runtime literal.
 *
 * The mode block is emitted only when the palette carries surfaces or ink
 * (both optional), on the palette's own isDark selector (`body` /
 * `body.isDarkTheme`) — while matching is on, the app's effective dark/light
 * mode follows that isDark (the `isDarkModeOverride$` consumed by
 * GlobalThemeService), so the selector agrees with the live body class before
 * anything paints. The accent is deliberately NOT set here: it travels
 * through the Material palette (`MaterialCssVarsService`), which owns
 * `--c-primary`/`--brand`.
 */
export const buildSystemSchemeCss = (scheme: OsColorScheme): string => {
  // The scheme name is deliberately NOT interpolated into the CSS: it is
  // user-controlled (omarchy theme names) and `*/` would break out of the
  // comment and inject selectors, bypassing the theme-CSS validation
  // documented in `validate-theme-css.util.ts`. The name stays available for
  // Angular display via text interpolation (`appliedSchemeName`).
  const header = `/* OS color scheme (${scheme.isDark ? 'dark' : 'light'}) */`;

  // Runtime tones for the style layer's `var(--os-*, <base value>)` fallbacks.
  const primitives = [
    ...(scheme.lighterBackground
      ? [`--os-lighter-bg: ${scheme.lighterBackground};`]
      : []),
    ...(scheme.selection ? [`--os-selection-bg: ${scheme.selection};`] : []),
    ...(scheme.success ? [`--os-success: ${scheme.success};`] : []),
    ...(scheme.mutedColor ? [`--os-muted: ${scheme.mutedColor};`] : []),
    ...(scheme.cornerRadius !== undefined
      ? [`--os-radius: ${scheme.cornerRadius}px;`]
      : []),
  ];
  const primitiveBlock = primitives.length
    ? `body {\n  ${primitives.join('\n  ')}\n}`
    : null;

  const modeLines: string[] = [];
  if (scheme.background) {
    // Dark themes ship their own darker rung (`dark_background`); use it for
    // the recessed surface when present, otherwise derive a mix (80%/93% per
    // mode — the same recipes the style layer's static ladder builds on).
    modeLines.push(
      `--surface-0: ${
        scheme.darkBackground ??
        `color-mix(in srgb, var(--surface-1) ${scheme.isDark ? 80 : 93}%, black)`
      };`,
      `--surface-1: ${scheme.background};`,
    );
  }
  if (scheme.foreground) {
    const fg = scheme.foreground;
    // Omarchy's plain `foreground` is the working ink; `bright_foreground`
    // (when the theme ships it) provides the strong step the base sheet has,
    // falling back to the plain foreground otherwise. The muted step follows
    // the theme's own secondary text color (`dark_foreground`), with the
    // alpha derivation (mirroring each mode's base literal, 0.66 light /
    // 0.65 dark) as fallback.
    modeLines.push(
      `--ink-strong: ${scheme.brightForeground ?? fg};`,
      `--ink: ${fg};`,
      `--ink-muted: ${
        scheme.darkForeground ??
        `color-mix(in srgb, var(--ink) ${scheme.isDark ? 65 : 66}%, transparent)`
      };`,
    );
  }
  const modeBlock = modeLines.length
    ? `${scheme.isDark ? 'body.isDarkTheme' : 'body'} {\n  ${modeLines.join('\n  ')}\n}`
    : null;

  // D3: the OS selection tone also drives the text-selection highlight (see
  // the doc comment above for why this stays in the runtime sheet).
  const selectionRule = scheme.selection
    ? `::selection {\n  background: ${scheme.selection};\n}`
    : null;

  return [header, primitiveBlock, modeBlock, selectionRule]
    .filter((part): part is string => part !== null)
    .join('\n');
};

/**
 * Material palette colors derived from the OS payload. Partial: only fields
 * the payload carries are set (an accentless omarchy palette — no
 * `accent`/`blue`/`color4` — still ships a warn from `red`), and the merge in
 * `GlobalThemeService._initThemeWatchers` falls back to the work-context
 * theme per field. Null only when neither accent nor warn applies.
 */
const toPaletteOverride = (os: OsColorScheme): OsPaletteOverride | null => {
  if (!os.accent && !os.warn) return null;
  return {
    ...(os.accent ? { primary: os.accent, accent: os.accent } : {}),
    ...(os.warn ? { warn: os.warn } : {}),
  };
};

/**
 * Follow the OS color scheme (omarchy palette on Linux, Electron's
 * `nativeTheme` for dark/light everywhere).
 *
 * Responsibilities:
 * - Receive `IPC.OS_COLOR_SCHEME_CHANGED` pushes (buffered by preload).
 * - While the user's "Match system theme" toggle is on (and a palette is
 *   available), apply the OS surfaces via a body-scoped runtime stylesheet,
 *   expose the OS accent and warn as a `paletteOverride$` that
 *   `GlobalThemeService` feeds into the Material palette — overriding both
 *   work-context colors and explicitly picked custom themes — and publish the palette's isDark as an
 *   `isDarkModeOverride$` the app's dark/light mode follows while on.
 * - Toggle `body.is-match-system-theme` plus the payload-shape presence
 *   classes (`systemSchemeBodyClasses`) alongside the stylesheet so the
 *   shared style layer can apply the static mappings and re-cover the
 *   element-scoped Material variant declarations a body-scoped block cannot
 *   reach.
 * - Suspend the picked theme's stylesheet while matching (via
 *   CustomThemeService; the selection itself stays untouched) so its tokens
 *   cannot win underneath the OS surface.
 * - While the toggle is off, apply nothing: picked themes and context colors
 *   win, unconditionally.
 * - Expose `appliedSchemeName` for the theme picker's moment-of-relevance
 *   note and `osThemeRevision` for consumers that must refresh on every
 *   applied change (plugin iframes).
 *
 * Deliberately inert on the web/mobile: without Electron the payload stream
 * stays empty. The toggle is device-local localStorage, never synced; no
 * persisted fields, no NgRx state.
 */
@Injectable({ providedIn: 'root' })
export class SystemColorSchemeService {
  private _document = inject<Document>(DOCUMENT);
  private _isElectron = inject(IS_ELECTRON_TOKEN);
  private _environmentInjector = inject(EnvironmentInjector);
  private _customThemeService = inject(CustomThemeService);
  private _translateService = inject(TranslateService);

  private _hasInitialized = false;
  private readonly _osScheme = signal<OsColorScheme | null>(null);
  private readonly _paletteOverride = new BehaviorSubject<OsPaletteOverride | null>(null);
  private readonly _isDarkModeOverride = new BehaviorSubject<boolean | null>(null);
  private readonly _osThemeRevision = signal(0);
  /** Last suspension gate passed to CustomThemeService; drives revision bumps. */
  private _lastSuspendedGate = false;
  /** Last effective palette-override content; drives revision bumps too (F1). */
  private _lastPaletteKey: string | null = null;

  /**
   * The active language, made reactive through `onLangChange`:
   * `appliedSchemeName`'s unnamed-palette fallback calls `instant()` inside
   * a computed that otherwise depends only on the scheme and the gate — a
   * language switch would leave the previous language's rendering.
   */
  private readonly _activeLang = toSignal(
    this._translateService.onLangChange.pipe(
      map(() => this._translateService.currentLang),
    ),
    { initialValue: this._translateService.currentLang },
  );

  /**
   * The stored "Match system theme" preference. Persisted in localStorage
   * like `darkMode` (global-theme.service.ts), never synced. Not the gate:
   * user-facing behavior follows the *effective* value below, so a stored ON
   * without a palette never locks the toggle away or applies anything.
   */
  private readonly _matchSystemTheme = signal<boolean>(
    localStorage.getItem(LS.IS_MATCH_SYSTEM_THEME) === 'true',
  );

  /**
   * True once the service has confirmed whether a palette exists: a push
   * arrived (buffered or live — a valid palette or an inert isDark-only
   * one), or the platform has no scheme channel at all. Before that, a
   * stored-ON preference could still flip matching on the moment the
   * buffered palette lands.
   */
  private readonly _isSchemeDiscoverySettled = signal(false);

  /**
   * The palette-discovery window: matching is stored ON but the service has
   * not yet confirmed whether a palette exists. Required-mode enforcement
   * (GlobalThemeService) must hold off while this is true — resolving the
   * required mode now could write a darkMode value the persistence effect
   * saves, moments before the buffered palette flips matching on and takes
   * the mode over.
   */
  readonly isPaletteDiscoveryPending = computed(
    () => this._matchSystemTheme() && !this._isSchemeDiscoverySettled(),
  );

  /** The stored "Match system theme" preference (device-local). */
  readonly matchSystemThemePref: Signal<boolean> = this._matchSystemTheme.asReadonly();

  /**
   * Whether the OS palette currently wins everywhere: the stored preference
   * AND a palette actually available. Everything user-facing gates on this —
   * stylesheet application, the dark/light override, the picker disabling
   * and required-mode suspension — so the toggle stays reachable whenever
   * the preference is ON, even after a restart without a palette.
   */
  readonly isMatchSystemTheme: Signal<boolean> = computed(
    () => this._matchSystemTheme() && !!this._osScheme(),
  );

  /** The OS color scheme payload; null while unavailable. */
  readonly osScheme: Signal<OsColorScheme | null> = this._osScheme.asReadonly();

  /**
   * Display name for the theme picker's moment-of-relevance note; the
   * translated fallback while nothing is named (omarchy themes without a
   * `name` field). Null while nothing is applied.
   */
  readonly appliedSchemeName = computed<string | null>(() => {
    if (!this.isMatchSystemTheme()) return null;
    const os = this._osScheme();
    // Language dependency: the fallback below uses `instant()`, so a
    // language switch must re-run this computed (it would otherwise only
    // depend on the scheme and the gate).
    this._activeLang();
    return os
      ? (os.name ?? this._translateService.instant(T.GCF.MISC.DARK_MODE_SYSTEM))
      : null;
  });

  /**
   * Monotonic revision of the applied OS theme surface: increments on every
   * actual stylesheet change (apply, content swap, removal), on the
   * suspension/restoration of the picked theme's stylesheet that rides the
   * gate, and on changes to the effective Material palette override
   * (primary/accent/warn derived from the payload) — accent and warn travel
   * separately through `paletteOverride$`, so two palettes differing only
   * there produce identical stylesheet CSS and would otherwise be invisible
   * to consumers. Consumers that hold a copy of the theme (open plugin
   * iframes) refresh on it — a same-mode palette switch changes neither
   * `darkMode` nor CustomThemeService's applied version, so it is the only
   * signal they can observe. No public plugin API change.
   */
  readonly osThemeRevision = this._osThemeRevision.asReadonly();

  /**
   * Dark/light mode the app should follow while the OS palette wins: the
   * palette's isDark, or null when matching is off (the user's own darkMode
   * preference resumes control unchanged — the override never mutates it).
   */
  readonly isDarkModeOverride$: Observable<boolean | null> =
    this._isDarkModeOverride.asObservable();

  /** Palette colors the OS scheme overrides; null when none apply. */
  readonly paletteOverride$: Observable<OsPaletteOverride | null> =
    this._paletteOverride.asObservable();

  init(): void {
    if (this._hasInitialized) {
      return;
    }
    this._hasInitialized = true;

    this._loadFromElectron();
    if (!this._isElectron) {
      // No scheme channel: the discovery window can never open — nothing
      // will ever flip matching on after the fact.
      this._isSchemeDiscoverySettled.set(true);
    }

    runInInjectionContext(this._environmentInjector, () => {
      // Single reactive pass: applies/removes the OS surface stylesheet,
      // suspends the picked theme's stylesheet while matching, and publishes
      // the palette + dark/light overrides. Inputs: the OS payload and the
      // "Match system theme" preference — the only two things that can flip
      // the effective gate.
      effect(() => {
        const os = this._osScheme();
        const gate = !!os && this._matchSystemTheme();
        const css = gate && os ? buildSystemSchemeCss(os) : null;
        const classes = gate && os ? systemSchemeBodyClasses(os) : null;
        const palette = gate && os ? toPaletteOverride(os) : null;
        // Key of the effective Material override content: accent and warn
        // reach the app through `paletteOverride$`, not through the
        // stylesheet text — two palettes differing only there produce
        // identical CSS, so the revision must observe the override too or
        // open plugin iframes stay stale.
        const paletteKey = palette ? JSON.stringify(palette) : null;
        untracked(() => {
          if (this._applyStylesheet(css, classes)) {
            this._osThemeRevision.update((revision) => revision + 1);
          }
          // While the OS palette wins, the picked theme's stylesheet is
          // suspended (not unselected — the preference stays in
          // CustomThemeService); it is restored when matching turns off.
          // Both transitions are visible theme changes (the OS sheet takes
          // over / hands back), so they bump the revision too.
          this._customThemeService.setStylesheetSuspended(gate);
          if (this._lastSuspendedGate !== gate) {
            this._lastSuspendedGate = gate;
            this._osThemeRevision.update((revision) => revision + 1);
          }
          this._paletteOverride.next(palette);
          // Counted only while matching is on: the off transition is
          // already covered by the removal/suspension bumps above.
          if (gate && paletteKey !== this._lastPaletteKey) {
            this._lastPaletteKey = paletteKey;
            this._osThemeRevision.update((revision) => revision + 1);
          }
          this._isDarkModeOverride.next(gate && os ? os.isDark : null);
        });
      });

      // Persist the toggle; guarded like CustomThemeService's LS writes so a
      // privacy/quota failure keeps the in-memory state usable for the session.
      effect(() => {
        const on = this._matchSystemTheme();
        try {
          localStorage.setItem(LS.IS_MATCH_SYSTEM_THEME, on ? 'true' : 'false');
        } catch {
          Log.err({ reason: 'match-system-theme-persistence-failed' });
        }
      });
    });
  }

  setMatchSystemTheme(on: boolean): void {
    this._matchSystemTheme.set(on);
  }

  private _loadFromElectron(): void {
    if (!this._isElectron || !window.ea) {
      return;
    }
    const raw = window.ea.getOsColorScheme();
    if (raw) {
      // A push already arrived (valid palette, or an inert isDark-only one
      // from a machine without an omarchy palette): the discovery window is
      // closed either way — the buffer holds the latest push.
      this._isSchemeDiscoverySettled.set(true);
    }
    const initial = parseOsColorSchemePayload(raw);
    if (initial) {
      this._ingest(initial);
    }
    window.ea.onOsColorSchemeChanged((payload) => {
      // Any push — valid or inert — confirms the palette state and closes
      // the discovery window.
      this._isSchemeDiscoverySettled.set(true);
      this._ingest(parseOsColorSchemePayload(payload));
    });
  }

  private _ingest(next: OsColorScheme | null): void {
    // Null = an inert push (isDark-only, malformed, or missing colors) —
    // keep the last good palette rather than unapplying it.
    if (!next) return;
    const current = this._osScheme();
    if (current && JSON.stringify(current) === JSON.stringify(next)) return;
    this._osScheme.set(next);
  }

  /**
   * Swap in the OS stylesheet and sync the managed body classes with it
   * (apply → add the gate + presence classes; dispose/turn-off → remove all
   * of them): the shared style layer keys its static mappings and
   * element-scoped variant remaps on those classes. Body-scoped like the
   * custom-theme lane; the app's `MaterialCssVarsService` is untouched here
   * (it manages its own body classes, and the palette goes through
   * `paletteOverride$`). Returns whether the stylesheet actually changed —
   * the revision bumps only on real stylesheet changes. Class-set changes
   * need no revision of their own: every gated field enters the CSS text, so
   * a class change never occurs without one.
   */
  private _applyStylesheet(
    css: string | null,
    classes: readonly string[] | null,
  ): boolean {
    const existing = this._document.getElementById(SYSTEM_SCHEME_STYLESHEET_ID);
    if (!css) {
      for (const name of ALL_SYSTEM_SCHEME_BODY_CLASSES) {
        this._document.body.classList.remove(name);
      }
      if (existing) {
        existing.remove();
        return true;
      }
      return false;
    }
    for (const name of ALL_SYSTEM_SCHEME_BODY_CLASSES) {
      this._document.body.classList.toggle(name, !!classes?.includes(name));
    }
    if (existing && existing.tagName === 'STYLE') {
      const style = existing as HTMLStyleElement;
      if (style.textContent !== css) {
        style.textContent = css;
        return true;
      }
      return false;
    }
    existing?.remove();
    const style = this._document.createElement('style');
    style.id = SYSTEM_SCHEME_STYLESHEET_ID;
    style.textContent = css;
    this._document.head.appendChild(style);
    return true;
  }
}
