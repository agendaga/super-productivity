import { WorkContextThemeCfg, WorkContextType } from './work-context.model';
import {
  DEFAULT_PROJECT_COLOR,
  DEFAULT_TAG_COLOR,
  DEFAULT_TODAY_TAG_COLOR,
  WORK_CONTEXT_DEFAULT_THEME,
} from './work-context.const';
import { isBackgroundImageSet } from './work-context.const';
import { DEFAULT_TAG, IMPORTANT_TAG, TODAY_TAG, URGENT_TAG } from '../tag/tag.const';
import { DEFAULT_PROJECT, INBOX_PROJECT } from '../project/project.const';

/**
 * System entities ship a *distinct* theme, so falling back to the generic
 * default would silently restyle them — and where `auto-fix-typia-errors`
 * persists the value, permanently.
 *
 * A Map, not an object literal: a hostile entity id of `__proto__` resolves to
 * `Object.prototype` on a plain-object lookup, which is non-nullish and would
 * therefore be spread into an empty theme instead of falling through.
 *
 * IN_PROGRESS_TAG is deliberately absent: its theme differs from DEFAULT_TAG's
 * only in `backgroundImageDark` ('' vs null), and `isBackgroundImageSet` treats
 * both as unset — so a row for it could not change any rendered output.
 */
export const SYSTEM_ENTITY_THEMES: ReadonlyMap<string, WorkContextThemeCfg> = new Map(
  [TODAY_TAG, URGENT_TAG, IMPORTANT_TAG, INBOX_PROJECT].map(
    (e) => [e.id, e.theme] as const,
  ),
);

/**
 * The theme a work context should fall back to when it has none.
 *
 * Shared by the read side (`resolveContextTheme`) and the on-disk heal in
 * `auto-fix-typia-errors`. Those two must not diverge: hydration validates
 * without repairing, so a local-only user can render the read-side value for
 * many sessions before a repair ever runs — and TODAY is the active context at
 * startup (#9139).
 *
 * KNOWN RESIDUAL: `lwwUpdateMetaReducer`'s recreate branch is a third writer
 * and does NOT route through here — it spreads `RECREATE_FALLBACK[type].defaults`,
 * which is id-blind, so a system entity recreated from a partial LWW update
 * still gets the generic theme persisted. Narrow (needs a delete-vs-update race
 * on a system entity) and left alone deliberately: that file is sync-critical
 * and deserves its own change with its own convergence analysis.
 */
export const getDefaultWorkContextTheme = (
  type: WorkContextType,
  entityId: string,
): WorkContextThemeCfg =>
  SYSTEM_ENTITY_THEMES.get(entityId) ??
  (type === WorkContextType.TAG ? DEFAULT_TAG.theme : DEFAULT_PROJECT.theme);

/**
 * The theme an editor starts from and writes back.
 *
 * #9156: `{ ...undefined }` is `{}`, which validation accepts and never heals,
 * so a missing or empty theme starts from the default. "Empty" includes keys
 * holding only `undefined` (older versions of the settings dialog stored
 * `{ primary: undefined }`; sync JSON turns it into `{}`). A partial theme is
 * kept as stored: merging defaults into it would change how it renders, e.g.
 * legacy themes lack `isDisableBackgroundTint`, which TODAY's default sets.
 */
export const getStoredThemeOrDefault = (
  entity: { id: string; theme?: WorkContextThemeCfg | null },
  type: WorkContextType,
): WorkContextThemeCfg =>
  entity.theme && Object.values(entity.theme).some((v) => v !== undefined)
    ? entity.theme
    : getDefaultWorkContextTheme(type, entity.id);

/** Normalize a hex/`rgb()` color to lowercase `#rrggbb`, or null. */
const toHexColor = (raw: string | undefined): string | null => {
  if (!raw) return null;
  const value = raw.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(value)) return value;
  const rgbMatch = value.match(
    /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/,
  );
  if (!rgbMatch) return null;
  const channels = rgbMatch.slice(1).map(Number);
  if (channels.some((channel) => channel > 255)) return null;
  return `#${channels.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
};

// A context is "at defaults" when its primary is any of the per-type default
// colors — the Today tag, generic tags and projects each ship their own.
const DEFAULT_CONTEXT_PRIMARY_COLORS: ReadonlySet<string> = new Set(
  [DEFAULT_TODAY_TAG_COLOR, DEFAULT_TAG_COLOR, DEFAULT_PROJECT_COLOR]
    .map((color) => toHexColor(color) ?? color)
    .map((color) => color.toLowerCase()),
);
const DEFAULT_ACCENT_COLOR = toHexColor(WORK_CONTEXT_DEFAULT_THEME.accent) ?? '';
const DEFAULT_WARN_COLOR = toHexColor(WORK_CONTEXT_DEFAULT_THEME.warn) ?? '';

/**
 * Whether a work-context theme is entirely at its built-in defaults — every
 * knob a user could personalize (primary/accent/warn colors, auto contrast,
 * background images) untouched.
 *
 * The OS color scheme (system-color-scheme.service) only overlays the app
 * palette while this holds: explicit user colors always win. Compared
 * against the *current* default constants, so a context persisted with an
 * older default color reads as customized — erring toward leaving the user's
 * look alone.
 */
export const isWorkContextThemeAtDefaults = (
  theme: WorkContextThemeCfg | undefined,
): boolean => {
  if (!theme || theme.isAutoContrast !== true) return false;
  if (
    isBackgroundImageSet(theme.backgroundImageDark) ||
    isBackgroundImageSet(theme.backgroundImageLight)
  ) {
    return false;
  }
  if (
    !theme.primary ||
    !DEFAULT_CONTEXT_PRIMARY_COLORS.has(toHexColor(theme.primary) ?? '')
  ) {
    return false;
  }
  if ((toHexColor(theme.accent) ?? '') !== DEFAULT_ACCENT_COLOR) return false;
  if ((toHexColor(theme.warn) ?? '') !== DEFAULT_WARN_COLOR) return false;
  // Hues only apply when auto contrast is off (already rejected above), and
  // overlay opacity/blur and the tint toggle only matter with a background
  // image (also rejected) — both stay out of the comparison.
  return true;
};
