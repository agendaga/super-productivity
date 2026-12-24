import { OsColorScheme } from './shared-with-frontend/os-color-scheme.model';

/**
 * Parser + mapper for omarchy's active theme palette:
 * `~/.local/state/omarchy/current/theme/colors.toml` (Omarchy 4) or
 * `~/.config/omarchy/current/theme/colors.toml` (Omarchy 3).
 *
 * Schema (pinned against omarchy's theming docs, quattro branch): flat
 * `key = "value"` lines with `#` comments and no tables in the canonical
 * file. Palette keys are grouped semantic-first — `accent`, `selection`,
 * `muted`, `background` (+ `dark_background`/`darker_background`/
 * `lighter_background`), `foreground` (+ variants), named colors (`red`,
 * `blue`, …) and the ANSI ramp `color0..color15` — plus a `mode` key
 * ("dark"|"light"). Canonical names take precedence over the legacy short
 * aliases (`bg`, `fg`, `dark_bg`, …). Some third-party themes (e.g. the
 * Catppuccin Mocha community theme) only ship `accent`/`background`/
 * `foreground` + `color0..color15`; the fallbacks below cover those too.
 */
export const parseColorsToml = (content: string): Record<string, string> => {
  const result: Record<string, string> = {};
  for (const rawLine of content.split('\n')) {
    const line = stripComment(rawLine).trim();
    // Table headers don't appear in canonical colors.toml, but third-party
    // themes and hand edits happen — skip them instead of failing.
    if (!line || line.startsWith('[')) continue;
    const match = line.match(/^([A-Za-z0-9_-]+)\s*=\s*"((?:[^"\\]|\\.)*)"\s*$/);
    if (!match) continue;
    result[match[1]] = unescapeTomlString(match[2]);
  }
  return result;
};

/** Cut a trailing `#` comment, ignoring `#` inside quoted values. */
const stripComment = (line: string): string => {
  let inString = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\' && inString) {
      i++;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
    } else if (ch === '#' && !inString) {
      return line.slice(0, i);
    }
  }
  return line;
};

const unescapeTomlString = (value: string): string =>
  value.replace(/\\(.)/g, (_match: string, ch: string) => {
    switch (ch) {
      case 'n':
        return '\n';
      case 't':
        return '\t';
      default:
        return ch;
    }
  });

/**
 * Normalize every omarchy color notation to `#rrggbb`. Handles `#rgb`,
 * `#rrggbb`, `#rrggbbaa` (alpha dropped — every mapped token is opaque),
 * `0xAARRGGBB` and `rgb()/rgba()` channels. Returns null for anything
 * unmappable so callers can fall back instead of passing junk into CSS.
 */
export const normalizeHexColor = (raw: string | undefined): string | null => {
  if (!raw) return null;
  const value = raw.trim();
  let match: RegExpMatchArray | null;
  if ((match = value.match(/^#([0-9a-fA-F]{3,8})$/))) {
    const hex = match[1];
    if (hex.length === 3) {
      return `#${hex
        .split('')
        .map((ch) => ch + ch)
        .join('')}`.toLowerCase();
    }
    if (hex.length === 6 || hex.length === 8) {
      return `#${hex.slice(0, 6).toLowerCase()}`;
    }
    return null;
  }
  if ((match = value.match(/^0[xX]([0-9a-fA-F]{8})$/))) {
    // 0xAARRGGBB — alpha comes first and is dropped.
    return `#${match[1].slice(2).toLowerCase()}`;
  }
  const rgbMatch = value.match(/^rgba?\(\s*([^)]+)\)$/i);
  if (rgbMatch) {
    const parts = rgbMatch[1]
      .split(/[,\s]+/)
      .filter(Boolean)
      .map(parseFloat);
    if (
      parts.length >= 3 &&
      parts.slice(0, 3).every((n) => Number.isFinite(n) && n >= 0 && n <= 255)
    ) {
      return `#${parts
        .slice(0, 3)
        .map((n) => Math.round(n).toString(16).padStart(2, '0'))
        .join('')}`;
    }
  }
  return null;
};

/**
 * Rec. 601-ish weighted luminance in 0..1 — accurate enough to tell a dark
 * terminal palette from a light one without a full sRGB transfer function.
 */
export const relativeLuminance = (hex: string): number => {
  const match = hex.match(/^#([0-9a-fA-F]{6})$/);
  if (!match) return 0.5;
  const channels = [0, 2, 4].map(
    (offset) => parseInt(match[1].slice(offset, offset + 2), 16) / 255,
  );
  const [r, g, b] = channels;
  // Rec. 601 primaries, one term per variable so +/* mixing is unambiguous.
  const weightedR = 0.299 * r;
  const weightedG = 0.587 * g;
  const weightedB = 0.114 * b;
  return weightedR + weightedG + weightedB;
};

/** Canonical keys the mapper reads, with their legacy short aliases. */
const LEGACY_ALIASES: Record<string, string> = {
  background: 'bg',
  foreground: 'fg',
};

/**
 * Map omarchy palette keys onto what the app needs. Missing keys fall back
 * the way omarchy's own consumers do: accent → `blue` → `color4`; warn comes
 * from `red` → `color1`; elevated Material containers take the theme's own
 * `lighter_background` mid tone; the strong ink step takes the theme's own
 * `bright_foreground`, the muted ink takes its `dark_foreground` and the
 * recessed surface rung takes its `dark_background`; the success color comes
 * from `green`, the active/selection rung from `selection` and the decorative
 * chrome tone from `muted`; isDark prefers the
 * theme's `mode` key and otherwise reads it off the background's luminance.
 * Returns null when the
 * palette has neither a usable background nor accent, so the caller stays
 * inert.
 */
export const deriveOmarchyScheme = (
  colors: Record<string, string>,
  name?: string,
): OsColorScheme | null => {
  const canonical = (key: string): string | undefined =>
    colors[key] ?? (LEGACY_ALIASES[key] && colors[LEGACY_ALIASES[key]]);
  const background = normalizeHexColor(canonical('background'));
  const foreground = normalizeHexColor(canonical('foreground'));
  const accent =
    normalizeHexColor(canonical('accent')) ??
    normalizeHexColor(canonical('blue')) ??
    normalizeHexColor(colors['color4']);
  const warn = normalizeHexColor(canonical('red')) ?? normalizeHexColor(colors['color1']);
  // The theme's highlighted-row background tone (omarchy `selection`) — the
  // active-item background and text-selection highlight rung.
  const selection = normalizeHexColor(colors['selection']);
  // The theme's success color (omarchy `green`).
  const success = normalizeHexColor(colors['green']);
  // The theme's decorative chrome tone (omarchy `muted`): chip outlines and
  // progress tracks — deliberately not text (too dim next to dark_foreground).
  const mutedColor = normalizeHexColor(colors['muted']);
  // The theme's own elevated-surface mid tone (omarchy `lighter_background`).
  const lighterBackground = normalizeHexColor(colors['lighter_background']);
  // The theme's brighter ink step (omarchy `bright_foreground`).
  const brightForeground = normalizeHexColor(colors['bright_foreground']);
  // The theme's designed secondary-text color (omarchy `dark_foreground`).
  const darkForeground = normalizeHexColor(colors['dark_foreground']);
  // The theme's own darker background rung (omarchy `dark_background`).
  const darkBackground = normalizeHexColor(colors['dark_background']);
  if (!background && !accent) return null;

  const mode = colors['mode']?.trim().toLowerCase();
  const isDark =
    mode === 'dark'
      ? true
      : mode === 'light'
        ? false
        : background
          ? relativeLuminance(background) < 0.5
          : // Accent-only palettes: omarchy terminals default to dark.
            true;

  return {
    isDark,
    ...(accent ? { accent } : {}),
    ...(background ? { background } : {}),
    ...(lighterBackground ? { lighterBackground } : {}),
    ...(foreground ? { foreground } : {}),
    ...(brightForeground ? { brightForeground } : {}),
    ...(darkForeground ? { darkForeground } : {}),
    ...(darkBackground ? { darkBackground } : {}),
    ...(warn ? { warn } : {}),
    ...(selection ? { selection } : {}),
    ...(success ? { success } : {}),
    ...(mutedColor ? { mutedColor } : {}),
    ...(name ? { name } : {}),
  };
};
