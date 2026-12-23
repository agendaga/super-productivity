import { DOCUMENT } from '@angular/common';
import {
  computed,
  DestroyRef,
  effect,
  EnvironmentInjector,
  inject,
  Injectable,
  runInInjectionContext,
  Signal,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { BehaviorSubject, Observable } from 'rxjs';
import { IS_ELECTRON_TOKEN } from '../../app.constants';
import { CustomThemeRef, CustomThemeService } from './custom-theme.service';
import { SystemColorSchemeMobileTransport } from './system-color-scheme-mobile.transport';
import {
  OsColorScheme,
  parseOsColorSchemePayload,
} from '../../../../electron/shared-with-frontend/os-color-scheme.model';

export const SYSTEM_SCHEME_STYLESHEET_ID = 'system-color-scheme-stylesheet';

/** Palette colors the OS scheme overrides on a default work-context theme. */
export interface OsPaletteOverride {
  primary?: string;
  accent?: string;
  warn?: string;
}

/**
 * Build the body-scoped CSS that maps the OS palette onto the app's theme
 * tokens (three-layer contract in `styles/_css-variables.scss` and
 * `docs/theming-contract.md`).
 *
 * Only the mode block matching the OS palette's own isDark is emitted: if the
 * app's dark/light mode differs, the block is inert and the built-in surfaces
 * keep working instead of fighting them. Only the required primitives (and
 * their close neighbors) are set — everything else keeps its base value, so
 * the result is a tint of the default theme rather than a full retheme. The
 * accent is deliberately NOT set here: it travels through the Material
 * palette (`MaterialCssVarsService`), which owns `--c-primary`/`--brand`.
 */
export const buildSystemSchemeCss = (scheme: OsColorScheme): string | null => {
  if (!scheme.background && !scheme.foreground) return null;
  const selector = scheme.isDark ? 'body.isDarkTheme' : 'body';
  const lines: string[] = [];

  if (scheme.background) {
    if (scheme.isDark) {
      lines.push(
        // Slightly darker (toolbar), then a lift per surface rung, mixed
        // toward the ink channel — mirrors how the default dark theme steps
        // --surface-0..4.
        '--surface-0: color-mix(in srgb, var(--surface-1) 80%, black);',
        `--surface-1: ${scheme.background};`,
        '--surface-2: color-mix(in srgb, var(--surface-1) 93%, rgb(var(--ink-on-channel)));',
        '--surface-3: color-mix(in srgb, var(--surface-1) 86%, rgb(var(--ink-on-channel)));',
        '--surface-4: color-mix(in srgb, var(--surface-1) 78%, rgb(var(--ink-on-channel)));',
      );
    } else {
      lines.push(
        // Light themes lift upward: the card rung is a white blend of the
        // base surface, matching the default light ladder.
        '--surface-0: color-mix(in srgb, var(--surface-1) 93%, black);',
        `--surface-1: ${scheme.background};`,
        '--surface-2: color-mix(in srgb, white 62%, var(--surface-1));',
        '--surface-3: color-mix(in srgb, white 82%, var(--surface-1));',
        '--surface-4: white;',
      );
    }
  }

  if (scheme.foreground) {
    // Omarchy only defines one primary text color; strong/muted derive from
    // it. `--ink-muted` at 66% mirrors the default theme's alpha.
    lines.push(
      `--ink-strong: ${scheme.foreground};`,
      `--ink: ${scheme.foreground};`,
      '--ink-muted: color-mix(in srgb, var(--ink) 66%, transparent);',
    );
  }

  lines.push(
    scheme.isDark ? '--ink-on-channel: 255, 255, 255;' : '--ink-on-channel: 0, 0, 0;',
    `--separator: color-mix(in srgb, rgb(var(--ink-on-channel)) ${
      scheme.isDark ? 10 : 16
    }%, transparent);`,
    '--divider: color-mix(in srgb, rgb(var(--ink-on-channel)) 12%, transparent);',
  );

  const label = `${scheme.name ? `: ${scheme.name}` : ''} (${
    scheme.isDark ? 'dark' : 'light'
  })`;
  return `/* OS color scheme${label} */\n${selector} {\n  ${lines.join('\n  ')}\n}\n`;
};

/** Whether this CSS-theme selection owns the surfaces (default theme only). */
const isDefaultSurfaceRef = (ref: CustomThemeRef): boolean =>
  ref.kind === 'builtin' && ref.id === 'default';

/** Material palette colors derived from the OS payload (accent-driven). */
const toPaletteOverride = (os: OsColorScheme): OsPaletteOverride | null => {
  if (!os.accent) return null;
  return {
    primary: os.accent,
    accent: os.accent,
    ...(os.warn ? { warn: os.warn } : {}),
  };
};

/**
 * Follow the OS color scheme (omarchy palette on Linux, Electron's
 * `nativeTheme` for dark/light everywhere, the Material You wallpaper palette
 * on Capacitor Android 12+).
 *
 * Responsibilities:
 * - Receive `IPC.OS_COLOR_SCHEME_CHANGED` pushes (buffered by preload) on
 *   Electron, or the native Android plugin's payloads via its transport.
 * - When the active work context's theme is at its defaults (gate provided
 *   by `WorkContextService.isThemeAtDefaults$`) and the user has not picked
 *   an explicit CSS theme, apply the OS surfaces via a body-scoped
 *   stylesheet and expose the OS accent as a `paletteOverride$` that
 *   `GlobalThemeService` feeds into the Material palette.
 * - Expose `appliedSchemeName` for the theme picker's moment-of-relevance
 *   note.
 *
 * Deliberately inert on plain web/iOS: no payload stream exists there. No
 * persisted fields, no NgRx state.
 */
@Injectable({ providedIn: 'root' })
export class SystemColorSchemeService {
  private _document = inject<Document>(DOCUMENT);
  private _customThemeService = inject(CustomThemeService);
  private _isElectron = inject(IS_ELECTRON_TOKEN);
  private _mobileTransport = inject(SystemColorSchemeMobileTransport);
  private _environmentInjector = inject(EnvironmentInjector);
  private _destroyRef = inject(DestroyRef);

  private _hasInitialized = false;
  private readonly _themeDefaults = signal(false);
  private readonly _osScheme = signal<OsColorScheme | null>(null);
  private readonly _paletteOverride = new BehaviorSubject<OsPaletteOverride | null>(null);

  /** The OS color scheme payload; null while unavailable. */
  readonly osScheme: Signal<OsColorScheme | null> = this._osScheme.asReadonly();

  /**
   * Display name for the theme picker note; null while the OS scheme is not
   * actively applied (no payload, context colors customized, or an explicit
   * CSS theme is active).
   */
  readonly appliedSchemeName = computed<string | null>(() => {
    const os = this._osScheme();
    if (
      !os ||
      !this._themeDefaults() ||
      !isDefaultSurfaceRef(this._customThemeService.activeRef())
    ) {
      return null;
    }
    return os.name ?? 'System';
  });

  /** Palette colors the OS scheme overrides; null when none apply. */
  readonly paletteOverride$: Observable<OsPaletteOverride | null> =
    this._paletteOverride.asObservable();

  init({ themeDefaults$ }: { themeDefaults$: Observable<boolean> }): void {
    if (this._hasInitialized) {
      return;
    }
    this._hasInitialized = true;

    themeDefaults$
      .pipe(takeUntilDestroyed(this._destroyRef))
      .subscribe((atDefaults) => this._themeDefaults.set(atDefaults));

    this._loadFromElectron();
    this._loadFromMobile();

    runInInjectionContext(this._environmentInjector, () => {
      // Single reactive pass: applies/removes the OS surface stylesheet and
      // publishes the palette override. Inputs: the OS payload, the
      // work-context defaults gate, and the picker's theme choice (the
      // applied-version counter is touched because it commits after
      // activeRef, so a picker change always retriggers).
      effect(() => {
        const os = this._osScheme();
        const atDefaults = this._themeDefaults();
        const ref = this._customThemeService.activeRef();
        this._customThemeService.appliedThemeVersion();
        const gate = !!os && atDefaults && isDefaultSurfaceRef(ref);
        const css = gate && os ? buildSystemSchemeCss(os) : null;
        untracked(() => {
          this._applyStylesheet(css);
          this._paletteOverride.next(gate && os ? toPaletteOverride(os) : null);
        });
      });
    });
  }

  private _loadFromElectron(): void {
    if (!this._isElectron || !window.ea) {
      return;
    }
    const initial = parseOsColorSchemePayload(window.ea.getOsColorScheme());
    if (initial) {
      this._ingest(initial);
    }
    window.ea.onOsColorSchemeChanged((payload) => {
      this._ingest(parseOsColorSchemePayload(payload));
    });
  }

  /**
   * Capacitor Android leg: subscribe first (so the init pull can't slip past
   * the subscription), then start the transport. Same `_ingest` path as
   * Electron, so the gates, stylesheet and palette override behave
   * identically. The transport is inert off Android; on the legacy Android
   * WebView shell it is unavailable too (no Capacitor bridge).
   */
  private _loadFromMobile(): void {
    if (this._isElectron || !this._mobileTransport.isAvailable) {
      return;
    }
    this._mobileTransport.payload$
      .pipe(takeUntilDestroyed(this._destroyRef))
      .subscribe((payload) => {
        this._ingest(parseOsColorSchemePayload(payload));
      });
    this._mobileTransport.start();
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
   * Swap in the OS stylesheet. Body-scoped like the custom-theme lane; the
   * app's `MaterialCssVarsService` is untouched here (it manages its own
   * body classes, and the palette goes through `paletteOverride$`).
   */
  private _applyStylesheet(css: string | null): void {
    const existing = this._document.getElementById(SYSTEM_SCHEME_STYLESHEET_ID);
    if (!css) {
      existing?.remove();
      return;
    }
    if (existing && existing.tagName === 'STYLE') {
      const style = existing as HTMLStyleElement;
      if (style.textContent !== css) {
        style.textContent = css;
      }
      return;
    }
    existing?.remove();
    const style = this._document.createElement('style');
    style.id = SYSTEM_SCHEME_STYLESHEET_ID;
    style.textContent = css;
    this._document.head.appendChild(style);
  }
}
