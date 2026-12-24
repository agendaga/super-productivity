/**
 * Payload the main process pushes on `IPC.OS_COLOR_SCHEME_CHANGED` whenever
 * the desktop's color scheme or the omarchy theme palette changes (and once
 * when the renderer signals readiness).
 *
 * This file is pulled into the frontend TS program via `electronAPI.d.ts`,
 * so it must stay free of electron imports.
 */
export interface OsColorScheme {
  /** Whether the OS / omarchy palette is dark. */
  isDark: boolean;
  /** Desktop accent (omarchy `accent`, falling back to `blue`/`color4`). */
  accent?: string;
  /** Desktop background (omarchy `background`). Drives the app surfaces. */
  background?: string;
  /**
   * Theme's own mid tone between background and foreground (omarchy
   * `lighter_background`). Drives elevated Material containers.
   */
  lighterBackground?: string;
  /** Desktop text color (omarchy `foreground`). Drives the app ink tokens. */
  foreground?: string;
  /**
   * Theme's brighter ink step (omarchy `bright_foreground`). Drives the
   * strong-ink token (`--ink-strong`); falls back to `foreground`.
   */
  brightForeground?: string;
  /** Desktop secondary text color (omarchy `dark_foreground`). Drives the app's muted ink. */
  darkForeground?: string;
  /**
   * Theme's own darker background rung (omarchy `dark_background`). Drives
   * the recessed surface token (`--surface-0`); falls back to a mix.
   */
  darkBackground?: string;
  /** Desktop urgent color (omarchy `red`). Maps onto the app's warn color. */
  warn?: string;
  /**
   * omarchy `selection` — drives the app's active-item background and
   * text-selection highlight.
   */
  selection?: string;
  /** omarchy `green` — drives the app's success color. */
  success?: string;
  /** omarchy `muted` — the theme's decorative chrome tone; drives outlines/tracks, not text. */
  mutedColor?: string;
  /** Active omarchy theme name (from `current/theme.name`). */
  name?: string;
  /**
   * Hyprland's window corner rounding in px (omarchy). Drives the app's
   * radius tokens; omitted when Hyprland's rounding is unreadable so the
   * app keeps its base radii.
   */
  cornerRadius?: number;
}

// Matches exactly 3, 6 or 8 hex digits — 4/5/7-digit junk is rejected.
const HEX_COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

const isHexColor = (value: unknown): value is string =>
  typeof value === 'string' && HEX_COLOR_PATTERN.test(value);

/**
 * Validate an untrusted main-process payload. Returns null when nothing
 * applicable is present — e.g. an isDark-only push from a machine without an
 * omarchy palette, which keeps the renderer inert instead of half-applying.
 */
export const parseOsColorSchemePayload = (data: unknown): OsColorScheme | null => {
  if (!data || typeof data !== 'object') return null;
  const raw = data as Record<string, unknown>;
  if (typeof raw.isDark !== 'boolean') return null;
  const accent = isHexColor(raw.accent) ? raw.accent : undefined;
  const background = isHexColor(raw.background) ? raw.background : undefined;
  const lighterBackground = isHexColor(raw.lighterBackground)
    ? raw.lighterBackground
    : undefined;
  const foreground = isHexColor(raw.foreground) ? raw.foreground : undefined;
  const brightForeground = isHexColor(raw.brightForeground)
    ? raw.brightForeground
    : undefined;
  const darkForeground = isHexColor(raw.darkForeground) ? raw.darkForeground : undefined;
  const darkBackground = isHexColor(raw.darkBackground) ? raw.darkBackground : undefined;
  if (!accent && !background && !foreground) return null;
  const warn = isHexColor(raw.warn) ? raw.warn : undefined;
  const selection = isHexColor(raw.selection) ? raw.selection : undefined;
  const success = isHexColor(raw.success) ? raw.success : undefined;
  const mutedColor = isHexColor(raw.mutedColor) ? raw.mutedColor : undefined;
  const name =
    typeof raw.name === 'string' && raw.name.trim().length > 0
      ? raw.name.trim()
      : undefined;
  // Cap guards against junk values; 0 is meaningful (sharp corners).
  const cornerRadius =
    typeof raw.cornerRadius === 'number' &&
    Number.isInteger(raw.cornerRadius) &&
    raw.cornerRadius >= 0 &&
    raw.cornerRadius <= 64
      ? raw.cornerRadius
      : undefined;
  return {
    isDark: raw.isDark,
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
    ...(cornerRadius !== undefined ? { cornerRadius } : {}),
  };
};
