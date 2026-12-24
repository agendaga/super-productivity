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
 * layer (`styles/components/_os-theme-overrides.scss`), which re-covers the
 * Material variant tokens Material declares at element scope — declarations
 * a body-scoped stylesheet cannot reach.
 */
export const MATCH_SYSTEM_THEME_BODY_CLASS = 'is-match-system-theme';

/** Palette colors the OS scheme overrides while the OS palette wins. */
export interface OsPaletteOverride {
  primary?: string;
  accent?: string;
  warn?: string;
}

/**
 * The OS font stack while the OS scheme wins everywhere: omarchy's system
 * font is the fontconfig `monospace` alias (set via `omarchy font set`), and
 * CSS `monospace` on Chromium/Electron/Linux resolves through fontconfig to
 * that same user choice.
 */
const OS_FONT_STACK = 'monospace';

/**
 * Material typography font-family tokens emitted by the app's Material
 * config (`mat.all-component-themes` via `angular-material-css-vars`). They
 * are literals (the typography config only accepts a string, not a CSS var)
 * and are scoped to `html` / `.isDarkTheme`, so the body-scoped block below
 * wins for the body subtree. Tokens also declared directly on component
 * classes (chip, tab and slide-toggle labels) keep the bundled stack there —
 * an accepted, narrow degradation.
 *
 * Mirrors the token set of the compiled styles bundle; a token that is not
 * emitted is a harmless no-op.
 */
const MATERIAL_FONT_FAMILY_TOKENS: readonly string[] = [
  '--mat-badge-text-font',
  '--mat-bottom-sheet-container-text-font',
  '--mat-button-filled-label-text-font',
  '--mat-button-outlined-label-text-font',
  '--mat-button-protected-label-text-font',
  '--mat-button-text-label-text-font',
  '--mat-button-toggle-label-text-font',
  '--mat-button-toggle-legacy-label-text-font',
  '--mat-button-tonal-label-text-font',
  '--mat-card-subtitle-text-font',
  '--mat-card-title-text-font',
  '--mat-checkbox-label-text-font',
  '--mat-chip-label-text-font',
  '--mat-datepicker-calendar-text-font',
  '--mat-dialog-subhead-font',
  '--mat-dialog-supporting-text-font',
  '--mat-expansion-container-text-font',
  '--mat-expansion-header-text-font',
  '--mat-fab-extended-label-text-font',
  '--mat-form-field-container-text-font',
  '--mat-form-field-filled-label-text-font',
  '--mat-form-field-outlined-label-text-font',
  '--mat-form-field-subscript-text-font',
  '--mat-list-list-item-label-text-font',
  '--mat-list-list-item-supporting-text-font',
  '--mat-list-list-item-trailing-supporting-text-font',
  '--mat-menu-item-label-text-font',
  '--mat-optgroup-label-text-font',
  '--mat-option-label-text-font',
  '--mat-paginator-container-text-font',
  '--mat-radio-label-text-font',
  '--mat-select-trigger-text-font',
  '--mat-slide-toggle-label-text-font',
  '--mat-slider-label-label-text-font',
  '--mat-snack-bar-supporting-text-font',
  '--mat-stepper-container-text-font',
  '--mat-stepper-header-label-text-font',
  '--mat-tab-label-text-font',
  '--mat-table-footer-supporting-text-font',
  '--mat-table-header-headline-font',
  '--mat-table-row-item-label-text-font',
  '--mat-toolbar-title-text-font',
  '--mat-tooltip-supporting-text-font',
  '--mat-tree-node-text-font',
];

/**
 * Design-round tokens that follow the OS palette in both modes and don't
 * need the mode-scoped surface/ink machinery. Emitted for every active
 * payload — including accent-only ones:
 * - active sidenav labels/icons follow the accent (`--c-primary`, owned by
 *   MaterialCssVarsService);
 * - omarchy `selection` replaces the brand color-mix as the active-item
 *   background and drives the text-selection highlight;
 * - omarchy `green` drives the app's success color;
 * - omarchy `muted` tints decorative chrome (chip outlines, progress
 *   tracks) — outlines/tracks only, never text.
 *
 * Their base declarations sit on `:root` or the zero-specificity
 * `:where(body, ...)` layer, so a plain body-scoped block wins — except
 * `--sidenav-item-active-bg`: the base sheet re-declares it on
 * `body.isDarkTheme` (rgba(255,255,255,.075)), which beats plain `body`
 * regardless of order. The dark selection tone is therefore emitted on the
 * matching-mode selector (below); light stays on plain `body`, where the
 * base value sits on the zero-specificity layer. Audited against the
 * compiled styles bundle: no other token of this block (fonts, radius
 * ladder, Material container shapes, `--sidenav-active-text`,
 * `--color-success`/`--success-green`, `--chip-outline-color`,
 * `--progress-bg`) is re-declared at `body.isDarkTheme` scope.
 */
const buildModeIndependentBlockCss = (scheme: OsColorScheme): string => {
  // D3: selection tone — replaces the brand color-mix for the active
  // sidenav item background and drives ::selection.
  const selectionBgLine = scheme.selection
    ? `--sidenav-item-active-bg: ${scheme.selection};`
    : null;
  const lines = [
    `--font-primary-stack: ${OS_FONT_STACK};`,
    ...MATERIAL_FONT_FAMILY_TOKENS.map((token) => `${token}: ${OS_FONT_STACK};`),
    ...(scheme.cornerRadius !== undefined ? buildRadiusLines(scheme.cornerRadius) : []),
    // D2: sidenav accent — active item text+icon follow the accent;
    // unselected/hover items keep their ink-family colors.
    '--sidenav-active-text: var(--c-primary);',
    ...(selectionBgLine && !scheme.isDark ? [selectionBgLine] : []),
    // D4: success tone (both token names exist in `_css-variables.scss`).
    ...(scheme.success
      ? [`--color-success: ${scheme.success};`, `--success-green: ${scheme.success};`]
      : []),
    // D5: muted chrome — chip outlines and progress tracks, not text.
    ...(scheme.mutedColor
      ? [
          `--chip-outline-color: color-mix(in srgb, ${scheme.mutedColor} 45%, transparent);`,
          `--progress-bg: color-mix(in srgb, ${scheme.mutedColor} 20%, transparent);`,
        ]
      : []),
  ];
  const block = `body {\n  ${lines.join('\n  ')}\n}`;
  // Dark mode: emit at matching-mode specificity — plain `body` would lose
  // the specificity fight against the base sheet's `body.isDarkTheme`
  // re-declaration (see the doc comment above).
  return selectionBgLine && scheme.isDark
    ? `${block}\nbody.isDarkTheme {\n  ${selectionBgLine}\n}`
    : block;
};

/**
 * Material container-shape tokens the compiled theme emits as literals (the
 * relevant ones are all 4px; dialog also 0). While matching, these — and the
 * app's radius ladder — follow Hyprland's window rounding (omarchy
 * precedent: its own T3 Code integration); sharp themes go fully square on
 * the container family and ladder (controls like buttons/chips/fabs keep
 * their shapes). Mirrors the token set of the compiled styles bundle; a
 * token that is not emitted is a harmless no-op.
 */
const MATERIAL_CONTAINER_SHAPE_TOKENS: readonly string[] = [
  '--mat-card-elevated-container-shape',
  '--mat-card-filled-container-shape',
  '--mat-card-outlined-container-shape',
  '--mat-menu-container-shape',
  '--mat-dialog-container-shape',
  '--mat-expansion-container-shape',
  '--mat-autocomplete-container-shape',
  '--mat-bottom-sheet-container-shape',
  '--mat-button-toggle-shape',
  '--mat-button-toggle-legacy-shape',
  '--mat-datepicker-calendar-container-shape',
  '--mat-datepicker-calendar-container-touch-shape',
  '--mat-timepicker-container-shape',
  '--mat-tooltip-container-shape',
  '--mat-form-field-outlined-container-shape',
];

/**
 * Radius lines for the OS window rounding. R > 0 drives the card radius
 * (and its derivations: --input-border-radius,
 * --mat-form-field-filled-container-shape) plus Material's container-shape
 * literals. R === 0 (sharp corners) goes fully square: the ladder too, so
 * nothing in the container family stays rounded.
 */
const buildRadiusLines = (radius: number): string[] => {
  const px = `${radius}px;`;
  const shapes = MATERIAL_CONTAINER_SHAPE_TOKENS.map((token) => `${token}: ${px}`);
  if (radius > 0) {
    return [`--card-border-radius: ${px}`, ...shapes];
  }
  return [
    '--card-border-radius: 0px;',
    '--radius-xs: 0px;',
    '--radius-sm: 0px;',
    '--radius-md: 0px;',
    '--radius-lg: 0px;',
    '--radius-xl: 0px;',
    ...shapes,
  ];
};

/**
 * Build the body-scoped CSS that maps the OS palette onto the app's theme
 * tokens (three-layer contract in `styles/_css-variables.scss` and
 * `docs/theming-contract.md`).
 *
 * The mode-independent font block is always emitted: fonts are part of
 * matching even when a palette only carries an accent (no surfaces/ink). The
 * OS window radius (`cornerRadius`, Hyprland's `decoration:rounding`) rides
 * the same mode-independent block: while matching, Material's
 * container-shape literals (4px) and the app ladder follow the window
 * rounding (omarchy precedent: its own T3 Code integration); sharp themes go
 * fully square on the container family and ladder (controls like
 * buttons/chips/fabs keep their shapes); it is omitted when Hyprland's
 * rounding is unreadable, leaving base radii. The
 * mode block is emitted only when the palette carries surfaces or ink (both
 * optional), and matches the palette's own isDark — while matching is on the
 * app's effective dark/light mode follows that isDark (the
 * `isDarkModeOverride$` consumed by GlobalThemeService), so the selector
 * always agrees with the live body class. Only the required primitives (and
 * their close neighbors — including the ink/text tokens the base sheet
 * defines as literals) are set — everything else keeps its base value, so
 * the result is a tint of the default theme rather than a full retheme. The
 * accent is deliberately NOT set here: it travels through the Material
 * palette (`MaterialCssVarsService`), which owns `--c-primary`/`--brand`.
 */
/**
 * The `body:before` backdrop in `styles/page.scss` is the work-context primary
 * wash (two accent-tinted glows). While matching, the OS palette owns the
 * background — work-context color washes included — so the backdrop is hidden
 * for every active payload (the wash is `--c-primary`-driven, so accent-only
 * ones too), via the same mechanism bundled themes use to opt out.
 */
const HIDE_BACKDROP_CSS =
  'body.isLightTheme:before, body.isDarkTheme:before {\n  display: none;\n  opacity: 0;\n}\n';

export const buildSystemSchemeCss = (scheme: OsColorScheme): string => {
  // The scheme name is deliberately NOT interpolated into the CSS: it is
  // user-controlled (omarchy theme names) and `*/` would break out of the
  // comment and inject selectors, bypassing the theme-CSS validation
  // documented in `validate-theme-css.util.ts`. The name stays available for
  // Angular display via text interpolation (`appliedSchemeName`).
  const header = `/* OS color scheme (${scheme.isDark ? 'dark' : 'light'}) */`;
  const modeIndependentBlock = buildModeIndependentBlockCss(scheme);
  if (!scheme.background && !scheme.foreground) {
    // Accent-only payload: matching still applies (fonts + backdrop hide),
    // but there is nothing to map onto the mode-scoped surface/ink tokens.
    return `${header}\n${modeIndependentBlock}\n${HIDE_BACKDROP_CSS}`;
  }
  const selector = scheme.isDark ? 'body.isDarkTheme' : 'body';
  const lines: string[] = [];
  let extras = HIDE_BACKDROP_CSS;
  // Material's theme output declares these container surfaces as literals
  // (#424242 at .isDarkTheme / white at html), which clash with tinted OS
  // themes; they now sit on the theme's own lighter background rung, falling
  // back per mode when the palette doesn't carry lighter_background: dark
  // keeps the derived mix between the OS background and foreground (keeps
  // the foreground's hue), light lifts onto the app's own second surface
  // rung instead — mixing ink into a light palette darkened menus/dialogs
  // below the page, the opposite of what an elevated container is for.
  // Colored variants (buttons, fabs, primary/accent/warn toolbars)
  // re-declare their tokens at element scope and are unaffected (the ones
  // that beat the body-scoped block here are re-covered by the shared style
  // layer, see `styles/components/_os-theme-overrides.scss`).
  const containerColor =
    scheme.lighterBackground ??
    (scheme.isDark
      ? 'color-mix(in srgb, var(--ink) 10%, var(--surface-1))'
      : 'var(--surface-2)');

  if (scheme.background) {
    if (scheme.isDark) {
      // Dark themes ship their own darker rung (`dark_background`); use it
      // for the recessed surface when present, otherwise derive a mix. Then
      // a lift per surface rung, mixed toward the ink channel — mirrors how
      // the default dark theme steps --surface-0..4.
      lines.push(
        `--surface-0: ${scheme.darkBackground ?? 'color-mix(in srgb, var(--surface-1) 80%, black)'};`,
        `--surface-1: ${scheme.background};`,
        '--surface-2: color-mix(in srgb, var(--surface-1) 93%, rgb(var(--ink-on-channel)));',
        '--surface-3: color-mix(in srgb, var(--surface-1) 86%, rgb(var(--ink-on-channel)));',
        '--surface-4: color-mix(in srgb, var(--surface-1) 78%, rgb(var(--ink-on-channel)));',
      );
    } else {
      lines.push(
        // Light themes lift upward: the card rung is a white blend of the
        // base surface, matching the default light ladder. A palette that
        // still ships a dark rung (`dark_background`) drives the recessed
        // surface instead of the derived mix.
        `--surface-0: ${scheme.darkBackground ?? 'color-mix(in srgb, var(--surface-1) 93%, black)'};`,
        `--surface-1: ${scheme.background};`,
        '--surface-2: color-mix(in srgb, white 62%, var(--surface-1));',
        '--surface-3: color-mix(in srgb, white 82%, var(--surface-1));',
        '--surface-4: white;',
      );
    }
    // The container tokens are body-scoped like the rest of the block, so
    // they inherit into menu/dialog/select panels living in CDK overlays;
    // the menu panel gets a separator border on top. `--os-container-color`
    // carries the same rung to the shared style layer, which re-covers the
    // element-scoped Material variants the body-scoped values cannot reach.
    lines.push(
      ...[
        '--os-container-color',
        '--mat-menu-container-color',
        '--mat-card-elevated-container-color',
        '--mat-card-filled-container-color',
        '--mat-card-outlined-container-color',
        '--mat-dialog-container-color',
        '--mat-expansion-container-background-color',
        '--mat-stepper-container-color',
        '--mat-table-background-color',
        '--mat-paginator-container-background-color',
        '--mat-tree-container-background-color',
        '--mat-datepicker-calendar-container-background-color',
        '--mat-timepicker-container-background-color',
        '--mat-select-panel-background-color',
        '--mat-autocomplete-background-color',
        '--mat-bottom-sheet-container-background-color',
        '--mat-button-toggle-background-color',
        '--mat-toolbar-container-background-color',
      ].map((token) => `${token}: ${containerColor};`),
    );
    // D6: the snack bar joins the container rung too. This lifts the earlier
    // deliberate exclusion per user report — Material's inverted snack-bar
    // literals (#424242 in light, white in dark) read as a hardcoded slab
    // against tinted themes. Scope verified against the compiled bundle: the
    // literals are declared only at html/.isDarkTheme (never element scope),
    // so this body-scoped value beats them in both modes and inherits into
    // the CDK overlay the snack bar renders in — no extras rule needed. The
    // action-button token (`--mat-snack-bar-button-color`) is accent-derived
    // (var(--palette-primary-300)/600) and stays palette-driven.
    lines.push('--mat-snack-bar-container-color: var(--os-container-color);');
    // Tooltip containers are Material literals (#424242 at .isDarkTheme /
    // white) deliberately left out until now; they sit on the recessed
    // rung (--bg-darker = --surface-0) rather than the container rung so
    // tooltips stay distinct from the panels. The task detail panel's rows
    // ride the card rung, replacing the base sheet's Cat B literals
    // (--task-detail-bg: --dark8 dark / --card-bg light; hover --dark12
    // dark / #eeeeee light) with a small ink-mixed hover lift. The last
    // `--dark*`-scale app surfaces (standard notes, the bottom panel,
    // side-panel schedule events, the slightly-lighter rung) move onto the
    // surface rungs; light-mode opaque hairlines (--grid-color/
    // --extra-border-color) follow the separator recipe.
    lines.push(
      '--mat-tooltip-container-color: var(--bg-darker);',
      '--task-detail-bg: var(--card-bg);',
      '--task-detail-bg-hover: color-mix(in srgb, rgb(var(--ink-on-channel)) 3%, var(--card-bg));',
      '--standard-note-bg: var(--card-bg);',
      '--standard-note-bg-hovered: color-mix(in srgb, rgb(var(--ink-on-channel)) 3%, var(--card-bg));',
      `--bottom-panel-bg: ${scheme.isDark ? 'var(--bg-darker)' : 'var(--card-bg)'};`,
      '--schedule-event-bg-in-side-panel: var(--surface-3);',
      '--bg-slightly-lighter: var(--surface-2);',
    );
    // Partial palette (background without foreground): the supporting-text
    // tokens live in the foreground block below, so without this fallback
    // they keep Material's inverted literals — white text on a light
    // overlay in light mode, dark text on a dark one in dark mode. Mapped
    // onto the base ink, which is mode-appropriate (`--ink-on-channel` is
    // set further down; `--ink` itself keeps the base sheet's mode literal
    // when the palette carries no foreground).
    if (!scheme.foreground) {
      lines.push(
        '--mat-snack-bar-supporting-text-color: var(--ink);',
        '--mat-tooltip-supporting-text-color: var(--ink);',
      );
    }
    if (!scheme.isDark) {
      // Light-mode hairlines are opaque literals; they take the same
      // ink→white mix the light --separator uses.
      lines.push(
        '--grid-color: color-mix(in srgb, var(--ink) 22.3%, white);',
        '--extra-border-color: color-mix(in srgb, var(--ink) 22.3%, white);',
      );
    }
    extras += '.mat-mdc-menu-panel { border: 1px solid var(--separator-color); }\n';
    // D1 (design round): flat bordered inputs while matching. The container
    // is transparent with a faint ink border; focus lifts it to a 4% ink
    // wash with a stronger border. Selector shape follows the app's
    // `_overwrite-material.scss` filled-field rules as compiled
    // (`.mdc-text-field--filled:not(.mdc-text-field--disabled)` is the
    // element that consumes the container-color token, and the app ships
    // `border`/`background` with `!important` at the same specificity —
    // plain declarations would lose; the OS sheet lands after the compiled
    // bundle in the head, so equal specificity + later order wins).
    // Labels, placeholders and secondary text stay exactly as they are —
    // no lift, no accent (user decision; the `dark_foreground` contrast
    // trade is accepted). The app's hover wash (`--input-bg-hover`,
    // unchanged) stays as the transient affordance.
    //
    // The focus border color is declared with `:not(.mat-form-field-invalid)`
    // (the invalid class the bundle puts on the form-field host): the app's
    // invalid rule (`_overwrite-material.scss` "Error / Invalid state") sets
    // the border color at the same specificity with `!important`, and this
    // sheet lands later — an unexcluded focus border would replace the
    // invalid border color on focused invalid controls. The focus
    // background wash intentionally stays on for all fields (invalid ones
    // included); their border color falls through to the app's invalid rule.
    extras += `.mat-mdc-form-field .mdc-text-field--filled:not(.mdc-text-field--disabled) {
  --mat-form-field-filled-container-color: transparent;
  border: 1px solid color-mix(in srgb, rgb(var(--ink-on-channel)) 12%, transparent) !important;
}
.mat-mdc-form-field.mat-focused .mdc-text-field--filled:not(.mdc-text-field--disabled) {
  --mat-form-field-filled-container-color: color-mix(in srgb, rgb(var(--ink-on-channel)) 4%, transparent);
  background: color-mix(in srgb, rgb(var(--ink-on-channel)) 4%, transparent) !important;
}
.mat-mdc-form-field.mat-focused:not(.mat-form-field-invalid) .mdc-text-field--filled:not(.mdc-text-field--disabled) {
  border-color: color-mix(in srgb, rgb(var(--ink-on-channel)) 22%, transparent) !important;
}
`;
  }

  if (scheme.selection) {
    // D3: the OS selection tone also drives the text-selection highlight.
    extras += `::selection {\n  background: ${scheme.selection};\n}\n`;
  }

  if (scheme.foreground) {
    const fg = scheme.foreground;
    // Omarchy's plain `foreground` is the working ink; `bright_foreground`
    // (when the theme ships it) provides the strong step the base sheet has
    // (`--ink-strong` brighter than `--ink`), falling back to the plain
    // foreground otherwise. The muted step follows the theme's own secondary
    // text color (`dark_foreground`), with the alpha derivation (mirroring
    // each mode's base literal, 0.66 light / 0.65 dark) as fallback.
    lines.push(
      `--ink-strong: ${scheme.brightForeground ?? fg};`,
      `--ink: ${fg};`,
      `--ink-muted: ${
        scheme.darkForeground ??
        `color-mix(in srgb, var(--ink) ${scheme.isDark ? 65 : 66}%, transparent)`
      };`,
      // The base sheet defines these text-family tokens as literals instead
      // of deriving them from --ink, so they must be re-derived here. Alpha
      // mirrors each literal (0.9 light / 0.8 dark); --text-color-less-intense
      // feeds --sidenav-text (unselected sidebar items).
      `--text-color-less-intense: color-mix(in srgb, ${fg} ${
        scheme.isDark ? 80 : 90
      }%, transparent);`,
      // Text/outlined button labels and menu-item icons are literals in the
      // Material theme output (rgba(0,0,0,.87) at html / white at
      // .isDarkTheme). Our block is later in the head than the bundle, and
      // body/body.isDarkTheme out-match html/.isDarkTheme; the runtime lib
      // only writes --palette-* variables, so nothing regenerates these
      // tokens underneath us. Menu-item icons consume the icon token
      // directly, beating the row's color: inheritance; the sidebar's
      // mat-menu-item rows sit outside .mat-mdc-menu-panel.mat-menu-grouped
      // (which redefines it to var(--text-color-muted)), so the literal
      // would win for them. Menu labels follow the OS foreground too; the
      // panel itself keeps Material's default elevation shadow (container
      // and border come from the background block).
      `--mat-button-text-label-text-color: ${fg};`,
      `--mat-button-outlined-label-text-color: ${fg};`,
      `--mat-menu-item-label-text-color: ${fg};`,
      `--mat-menu-item-icon-color: ${fg};`,
      // The remaining Material text/icon literals: button-toggle labels
      // (white / rgba(0,0,0,.87), incl. the legacy and selected-state
      // variants), list-item labels and tooltip supporting text follow the
      // OS foreground; secondary text (card subtitle rgba(255,255,255,.7),
      // list supporting lines) and list icons map onto --ink-muted, the OS
      // theme's own secondary tone. Button-toggle backgrounds/state layers,
      // radio label/unselected-icon colors, radio selected/ripple/checked
      // colors and the disabled variants keep the palette semantics (radio
      // labels/icons are re-covered by the shared style layer — Material
      // re-declares them at element scope for the color variants, so a
      // body-scoped value loses exactly there); the tooltip container rides
      // the background block below. The last Material text/icon literals
      // (dialog supporting text and subhead, option/optgroup, form-field
      // input/labels, select trigger and chevrons, checkbox/slide-toggle
      // labels, expansion text and pseudo-checkbox) join the ink family too;
      // the slide-toggle handle surface rides the container rung so knobs
      // match menus/cards.
      `--mat-button-toggle-text-color: ${fg};`,
      `--mat-button-toggle-legacy-text-color: ${fg};`,
      `--mat-button-toggle-selected-state-text-color: ${fg};`,
      `--mat-button-toggle-legacy-selected-state-text-color: ${fg};`,
      `--mat-tooltip-supporting-text-color: ${fg};`,
      // D6: snack-bar supporting text follows the OS ink (container rides
      // the container rung in the background block above).
      '--mat-snack-bar-supporting-text-color: var(--ink);',
      '--mat-card-subtitle-text-color: var(--ink-muted);',
      ...[
        '--mat-list-list-item-label-text-color',
        '--mat-list-list-item-hover-label-text-color',
        '--mat-list-list-item-focus-label-text-color',
      ].map((token) => `${token}: ${fg};`),
      ...[
        '--mat-list-list-item-supporting-text-color',
        '--mat-list-list-item-hover-supporting-text-color',
        '--mat-list-list-item-trailing-supporting-text-color',
        '--mat-list-list-item-leading-icon-color',
        '--mat-list-list-item-hover-leading-icon-color',
        '--mat-list-list-item-trailing-icon-color',
        '--mat-list-list-item-hover-trailing-icon-color',
        '--mat-list-list-item-selected-trailing-icon-color',
      ].map((token) => `${token}: var(--ink-muted);`),
      // Dialogs, options, form fields, selects, checkboxes, slide-toggles,
      // expansion panels and the pseudo-checkbox: primary text on --ink,
      // secondary text, placeholders and chevrons on --ink-muted. The
      // slide-toggle handle surface rides the container rung (matching
      // menus/cards) and its unselected glyph gets a subtle ink tint,
      // mirroring the base's near-invisible knob glyph.
      '--mat-dialog-supporting-text-color: var(--ink);',
      '--mat-dialog-subhead-color: var(--ink-strong);',
      '--mat-option-label-text-color: var(--ink);',
      '--mat-optgroup-label-text-color: var(--ink-muted);',
      '--mat-form-field-filled-input-text-color: var(--ink);',
      '--mat-form-field-outlined-input-text-color: var(--ink);',
      '--mat-form-field-filled-label-text-color: var(--ink-muted);',
      '--mat-form-field-filled-hover-label-text-color: var(--ink-muted);',
      '--mat-form-field-outlined-label-text-color: var(--ink-muted);',
      '--mat-form-field-filled-input-text-placeholder-color: var(--ink-muted);',
      '--mat-form-field-outlined-input-text-placeholder-color: var(--ink-muted);',
      '--mat-select-enabled-trigger-text-color: var(--ink);',
      '--mat-select-placeholder-text-color: var(--ink-muted);',
      '--mat-select-enabled-arrow-color: var(--ink-muted);',
      '--mat-form-field-enabled-select-arrow-color: var(--ink-muted);',
      '--mat-checkbox-label-text-color: var(--ink);',
      '--mat-slide-toggle-label-text-color: var(--ink);',
      `--mat-slide-toggle-handle-surface-color: ${containerColor};`,
      '--mat-slide-toggle-unselected-icon-color: color-mix(in srgb, var(--ink) 40%, var(--surface-1));',
      '--mat-expansion-container-text-color: var(--ink);',
      '--mat-expansion-header-text-color: var(--ink);',
      '--mat-expansion-header-description-color: var(--ink-muted);',
      '--mat-expansion-header-indicator-color: var(--ink-muted);',
      '--mat-pseudo-checkbox-full-unselected-icon-color: var(--ink-muted);',
    );
    if (scheme.isDark) {
      // Base dark literals: --ink rgb(230,230,230), --text-color-more-intense
      // rgb(245,245,245), --standard-note-fg #eeeeee. The last two sit 60%
      // and 32% of the ink→white gap above ink; keep those lifts, derived
      // from the OS foreground.
      lines.push(
        `--text-color-more-intense: color-mix(in srgb, ${fg} 40%, white);`,
        `--standard-note-fg: color-mix(in srgb, ${fg} 68%, white);`,
      );
    }
    // The light-mode values of --text-color-more-intense and
    // --standard-note-fg are var()-derived in the base sheet (--ink) and are
    // covered by the --ink override above. --improvement-text/
    // --improvement-button-text have no consumers (dead tokens) and stay out.
  }

  lines.push(
    scheme.isDark ? '--ink-on-channel: 255, 255, 255;' : '--ink-on-channel: 0, 0, 0;',
  );
  if (scheme.isDark) {
    // Base dark --separator is rgba(255,255,255,0.1): a translucent overlay,
    // expressed through the ink channel like the rest of the sheet.
    lines.push(
      '--separator: color-mix(in srgb, rgb(var(--ink-on-channel)) 10%, transparent);',
    );
  } else {
    // Base light --separator is the opaque #d0d0d0 — ink (rgb(44,44,44))
    // lifted ~78% of the way to white. Kept opaque and derived from the OS
    // foreground with the same mix.
    lines.push('--separator: color-mix(in srgb, var(--ink) 22.3%, white);');
  }
  lines.push(
    '--divider: color-mix(in srgb, rgb(var(--ink-on-channel)) 12%, transparent);',
  );
  // D1: inputs go flat (transparent) while matching. Mode-scoped, not
  // mode-independent: the base sheet declares `--input-bg` on real `body` /
  // `body.isDarkTheme` selectors, so a plain-`body` declaration would lose
  // to the dark one. Labels/placeholders keep their base values.
  lines.push('--input-bg: transparent;');

  return `${header}\n${modeIndependentBlock}\n${selector} {\n  ${lines.join('\n  ')}\n}\n${extras}`;
};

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
 * `nativeTheme` for dark/light everywhere).
 *
 * Responsibilities:
 * - Receive `IPC.OS_COLOR_SCHEME_CHANGED` pushes (buffered by preload).
 * - While the user's "Match system theme" toggle is on (and a palette is
 *   available), apply the OS surfaces via a body-scoped stylesheet, expose
 *   the OS accent as a `paletteOverride$` that `GlobalThemeService` feeds
 *   into the Material palette — overriding both work-context colors and
 *   explicitly picked custom themes — and publish the palette's isDark as an
 *   `isDarkModeOverride$` the app's dark/light mode follows while on.
 * - Toggle `body.is-match-system-theme` alongside the stylesheet so the
 *   shared style layer (`styles/components/_os-theme-overrides.scss`) can
 *   re-cover the element-scoped Material variant declarations a body-scoped
 *   block cannot reach.
 * - Suspend the picked theme's stylesheet while matching (via
 *   CustomThemeService; the selection itself stays untouched) so its tokens
 *   cannot win underneath the OS sheet.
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
        const palette = gate && os ? toPaletteOverride(os) : null;
        // Key of the effective Material override content: accent and warn
        // reach the app through `paletteOverride$`, not through the
        // stylesheet text — two palettes differing only there produce
        // identical CSS, so the revision must observe the override too or
        // open plugin iframes stay stale.
        const paletteKey = palette ? JSON.stringify(palette) : null;
        untracked(() => {
          if (this._applyStylesheet(css)) {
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
   * Swap in the OS stylesheet and toggle `body.is-match-system-theme` with
   * it (apply → add; dispose/turn-off → remove): the shared style layer
   * keys its element-scoped variant remaps on that class. Body-scoped like
   * the custom-theme lane; the app's `MaterialCssVarsService` is untouched
   * here (it manages its own body classes, and the palette goes through
   * `paletteOverride$`). Returns whether anything actually changed — the
   * revision bumps only on real changes.
   */
  private _applyStylesheet(css: string | null): boolean {
    const existing = this._document.getElementById(SYSTEM_SCHEME_STYLESHEET_ID);
    if (!css) {
      this._document.body.classList.remove(MATCH_SYSTEM_THEME_BODY_CLASS);
      if (existing) {
        existing.remove();
        return true;
      }
      return false;
    }
    this._document.body.classList.add(MATCH_SYSTEM_THEME_BODY_CLASS);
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
