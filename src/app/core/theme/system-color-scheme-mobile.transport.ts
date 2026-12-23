import { Injectable, inject } from '@angular/core';
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { Observable, Subject } from 'rxjs';
import { CapacitorPlatformService } from '../platform/capacitor-platform.service';
import { Log } from '../log';

/**
 * Bridge to the in-repo Android `SystemColorSchemePlugin` (see
 * `android/app/src/main/java/com/superproductivity/superproductivity/plugins/
 * SystemColorSchemePlugin.kt`).
 *
 * The payload is the untrusted `OsColorScheme` shape shared with Electron;
 * validation happens in the consumer via `parseOsColorSchemePayload`, this
 * layer only transports it.
 */
interface SystemColorSchemePlugin {
  getOsColorScheme(): Promise<{ payload?: unknown }>;
  addListener(
    eventName: 'osColorSchemeChanged',
    listener: (data: { payload?: unknown }) => void,
  ): Promise<PluginListenerHandle>;
}

const SystemColorScheme = registerPlugin<SystemColorSchemePlugin>('SystemColorScheme', {
  web: {
    getOsColorScheme: async (): Promise<{ payload?: unknown }> => {
      throw new Error('SystemColorScheme is not supported on web platform');
    },
    addListener: async (): Promise<PluginListenerHandle> => {
      throw new Error('SystemColorScheme is not supported on web platform');
    },
  },
});

/**
 * Mobile transport for OS color-scheme pushes (Capacitor Android only).
 *
 * `init` pulls the current palette once and subscribes to native re-pushes
 * (the plugin re-pushes on `onResume` / `onConfigurationChanged`, because
 * Android has no broadcast for wallpaper-color changes). Inert everywhere
 * else: on web/iOS `isAvailable` is false, on the legacy Android WebView
 * shell there is no Capacitor bridge, and on Electron the desktop path
 * (`window.ea`) owns ingestion.
 */
@Injectable({ providedIn: 'root' })
export class SystemColorSchemeMobileTransport {
  private _platformService = inject(CapacitorPlatformService);

  private readonly _payload$ = new Subject<unknown>();

  /** Untrusted payloads as delivered by the native plugin. */
  readonly payload$: Observable<unknown> = this._payload$.asObservable();

  /** Native Capacitor Android only — not the legacy WebView shell. */
  get isAvailable(): boolean {
    return (
      this._platformService.isAndroid() && !this._platformService.isLegacyAndroidWebView
    );
  }

  async start(): Promise<void> {
    if (!this.isAvailable) {
      return;
    }
    try {
      const { payload } = await SystemColorScheme.getOsColorScheme();
      if (payload != null) {
        this._payload$.next(payload);
      }
    } catch (error) {
      Log.warn('SystemColorScheme: initial palette read failed', error);
    }
    try {
      await SystemColorScheme.addListener('osColorSchemeChanged', (data) => {
        if (data?.payload != null) {
          this._payload$.next(data.payload);
        }
      });
    } catch (error) {
      Log.warn('SystemColorScheme: listener registration failed', error);
    }
  }
}
