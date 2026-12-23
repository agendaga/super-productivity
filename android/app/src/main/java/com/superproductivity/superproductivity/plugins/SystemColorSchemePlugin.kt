package com.superproductivity.superproductivity.plugins

import android.app.WallpaperColors
import android.app.WallpaperManager
import android.content.Context
import android.graphics.Color
import android.os.Build
import android.util.Log
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.util.Locale

/**
 * Exposes the OS color palette to the WebView so the app's theme can follow
 * Material You / dynamic color on Android 12+.
 *
 * The payload shape mirrors the Electron `OsColorScheme` contract
 * (`electron/shared-with-frontend/os-color-scheme.model.ts`):
 * `{ isDark, accent?, background?, foreground?, name? }` — the same validator
 * runs on both sides, so the renderer's ingestion path is identical.
 *
 * How the palette is read:
 *
 * `com.google.android.material` is NOT a project dependency (and must not be
 * added — see the root AGENTS.md dependency rule), so Monet's tonal tokens
 * (`colorPrimary`/`colorSurface`/...) are not available. Instead this reads the
 * raw system-wallpaper palette via `WallpaperManager.getWallpaperColors()` —
 * a coarser approximation of Material You: one dominant, one secondary and one
 * tertiary color plus a "supports dark text" hint, not a full tonal ramp.
 *
 * Mapping (deliberately conservative — the wallpaper's saturated colors must
 * never become large app surfaces):
 * - `accent`  → wallpaper primary color (drives `colorPrimary`/`colorAccent`)
 * - `background` → the primary color's hue desaturated to a near-neutral and
 *   set to a dark/light surface lightness (`--surface-1` ladder base)
 * - `foreground` → fixed near-neutral ink for the derived mode
 * - `isDark`  → !HINT_SUPPORTS_DARK_TEXT (light wallpaper inks => dark app)
 * - `name`    → "System colors"
 * - `warn` is intentionally omitted: mapping a wallpaper color onto the app's
 *   urgent/warn color would be arbitrary.
 *
 * Push semantics: there is no broadcast for wallpaper-color changes, so the
 * plugin re-pushes on `onResume` and `onConfigurationChanged` (Material You
 * colors can change while the app is backgrounded, and uiMode is declared in
 * `configChanges`, so a day/night switch reaches the running activity as a
 * config change rather than a recreation). Early pushes before the web side
 * registers its listener are dropped by Capacitor — that is why the web side
 * also pulls once via [getOsColorScheme] at init.
 *
 * Gated on API 31+ (`Build.VERSION_CODES.S`): dynamic color only exists from
 * Android 12, and older builds keep the app's built-in theme. No payload is
 * sent there at all — the renderer treats a missing/empty payload as inert.
 */
@CapacitorPlugin(name = "SystemColorScheme")
class SystemColorSchemePlugin : Plugin() {

    /** Pull-style read: resolves once with the current payload (or nothing). */
    @PluginMethod
    fun getOsColorScheme(call: PluginCall) {
        val data = JSObject()
        val payload = buildPayload()
        if (payload != null) {
            data.put("payload", payload)
        }
        call.resolve(data)
    }

    override fun handleOnResume() {
        pushToJs()
    }

    override fun handleOnConfigurationChanged(newConfig: android.content.res.Configuration?) {
        super.handleOnConfigurationChanged(newConfig)
        pushToJs()
    }

    private fun pushToJs() {
        val payload = buildPayload() ?: return
        val data = JSObject()
        data.put("payload", payload)
        notifyListeners(EVENT_OS_COLOR_SCHEME_CHANGED, data)
    }

    /**
     * Build the renderer payload, or null when there is nothing applicable:
     * below API 31, no system-wallpaper colors (API gate itself), or a failed
     * read. All failures are swallowed — a missing palette is the app's
     * built-in theme, never an error surface.
     */
    private fun buildPayload(): JSObject? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            return null
        }
        return try {
            val wallpaperManager =
                context.getSystemService(Context.WALLPAPER_SERVICE) as WallpaperManager
            val colors =
                wallpaperManager.getWallpaperColors(WallpaperManager.FLAG_SYSTEM)
                    ?: return null
            val supportsDarkText =
                (colors.colorHints and WallpaperColors.HINT_SUPPORTS_DARK_TEXT) != 0
            val isDark = !supportsDarkText

            val payload = JSObject()
            payload.put("isDark", isDark)
            payload.put("accent", toHex(colors.primaryColor))
            payload.put("background", toNeutralSurface(colors.primaryColor, isDark))
            payload.put("foreground", if (isDark) INK_DARK_MODE else INK_LIGHT_MODE)
            payload.put("name", SCHEME_NAME)
            payload
        } catch (e: Exception) {
            Log.w(TAG, "Failed to read system wallpaper colors: ${e.message}")
            null
        }
    }

    private fun toHex(color: Int): String =
        String.format(Locale.US, "#%06X", color and 0xFFFFFF)

    /**
     * Keep the wallpaper hue but strip saturation and pin lightness to a
     * surface value: the wallpaper's actual colors are for small accents, and
     * using them raw as the app background would bury the content.
     */
    private fun toNeutralSurface(color: Int, isDark: Boolean): String {
        val hsv = FloatArray(3)
        Color.colorToHSV(color, hsv)
        hsv[1] = hsv[1].coerceAtMost(NEUTRAL_MAX_SATURATION)
        hsv[2] = if (isDark) DARK_SURFACE_VALUE else LIGHT_SURFACE_VALUE
        return toHex(Color.HSVToColor(hsv))
    }

    companion object {
        private const val TAG = "SP_SystemColorScheme"
        private const val EVENT_OS_COLOR_SCHEME_CHANGED = "osColorSchemeChanged"
        private const val SCHEME_NAME = "System colors"

        /** Near-neutral inks that keep contrast on the tinted surfaces above. */
        private const val INK_DARK_MODE = "#E3E3E3"
        private const val INK_LIGHT_MODE = "#1F1F1F"

        private const val NEUTRAL_MAX_SATURATION = 0.12f
        private const val DARK_SURFACE_VALUE = 0.13f
        private const val LIGHT_SURFACE_VALUE = 0.97f
    }
}
