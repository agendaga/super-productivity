/**
 * Pure decoding for the XDG settings portal color-scheme value
 * (`org.freedesktop.appearance color-scheme`, a uint32).
 *
 * The portal is read directly instead of trusting Electron's own resolution:
 * on Linux, Electron reads the desktop color scheme once and ignores later
 * portal changes (upstream electron/electron#48736, mirrored by T3 Code's
 * ElectronTheme/LinuxColorScheme). The decoded value is written back into
 * `nativeTheme.themeSource`, so Chromium's matchMedia, the window chrome and
 * `nativeTheme.on('updated')` all keep working on top of it.
 *
 * Mapping follows GNOME's behavior: 1 = prefer dark; 0 (no preference) and
 * 2 (prefer light) both resolve to light. Anything else — or an unparseable
 * reply — means "unknown" and the caller falls back to Electron's own value.
 */
export type PortalColorScheme = 'dark' | 'light';

export const decodePortalColorScheme = (value: number): PortalColorScheme | null => {
  if (!Number.isInteger(value)) return null;
  if (value === 1) return 'dark';
  if (value === 0 || value === 2) return 'light';
  return null;
};

/** `gdbus call` replies `(<uint32 1>,)`; `dbus-send` replies `<uint32 1>`. */
export const parsePortalReadOneOutput = (stdout: string): PortalColorScheme | null => {
  const match = stdout.match(/uint32\s+(\d+)/);
  if (!match) return null;
  return decodePortalColorScheme(parseInt(match[1], 10));
};
