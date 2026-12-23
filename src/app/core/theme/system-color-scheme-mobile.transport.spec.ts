import { TestBed } from '@angular/core/testing';
import { CapacitorPlatformService } from '../platform/capacitor-platform.service';
import { SystemColorSchemeMobileTransport } from './system-color-scheme-mobile.transport';

/**
 * The native plugin itself can't run in a Karma web test, so these cover the
 * seam that is testable in isolation: the availability gate and the fact that
 * a rejected plugin bridge (the throwing web fallback every non-Android
 * runtime hits) is swallowed instead of crashing init.
 */
describe('SystemColorSchemeMobileTransport', () => {
  const build = (
    platform: Partial<CapacitorPlatformService>,
  ): SystemColorSchemeMobileTransport => {
    TestBed.configureTestingModule({
      providers: [{ provide: CapacitorPlatformService, useValue: platform }],
    });
    return TestBed.inject(SystemColorSchemeMobileTransport);
  };

  it('is unavailable on plain web', () => {
    const transport = build({
      isAndroid: () => false,
      isLegacyAndroidWebView: false,
    } as unknown as CapacitorPlatformService);
    expect(transport.isAvailable).toBe(false);
  });

  it('is unavailable on the legacy Android WebView shell (no Capacitor bridge)', () => {
    const transport = build({
      isAndroid: () => true,
      isLegacyAndroidWebView: true,
    } as unknown as CapacitorPlatformService);
    expect(transport.isAvailable).toBe(false);
  });

  it('is available on native Capacitor Android', () => {
    const transport = build({
      isAndroid: () => true,
      isLegacyAndroidWebView: false,
    } as unknown as CapacitorPlatformService);
    expect(transport.isAvailable).toBe(true);
  });

  it('swallows the rejected plugin calls instead of crashing init', async () => {
    // isAvailable forced true → start() really calls the registered plugin,
    // whose web fallback throws on this (non-native) runtime.
    const transport = build({
      isAndroid: () => true,
      isLegacyAndroidWebView: false,
    } as unknown as CapacitorPlatformService);
    const emit = jasmine.createSpy('emit');
    transport.payload$.subscribe(emit);

    // If the rejection ever escaped start(), this await would fail the spec.
    await transport.start();
    expect(emit).not.toHaveBeenCalled();
  });
});
