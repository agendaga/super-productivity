import { DOCUMENT } from '@angular/common';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, Subject } from 'rxjs';
import { IS_ELECTRON_TOKEN } from '../../app.constants';
import { WorkContextThemeCfg } from '../../features/work-context/work-context.model';
import {
  DEFAULT_PROJECT_COLOR,
  DEFAULT_TAG_COLOR,
  DEFAULT_TODAY_TAG_COLOR,
  WORK_CONTEXT_DEFAULT_THEME,
} from '../../features/work-context/work-context.const';
import { TODAY_TAG } from '../../features/tag/tag.const';
import { DEFAULT_PROJECT } from '../../features/project/project.const';
import { isWorkContextThemeAtDefaults } from '../../features/work-context/work-context-default-theme.util';
import { CustomThemeRef, CustomThemeService } from './custom-theme.service';
import { SystemColorSchemeMobileTransport } from './system-color-scheme-mobile.transport';
import {
  buildSystemSchemeCss,
  SYSTEM_SCHEME_STYLESHEET_ID,
  SystemColorSchemeService,
} from './system-color-scheme.service';
import { parseOsColorSchemePayload } from '../../../../electron/shared-with-frontend/os-color-scheme.model';

const DARK_SCHEME = {
  isDark: true,
  accent: '#cba6f7',
  background: '#1e1e2e',
  foreground: '#cdd6f4',
  warn: '#f38ba8',
  name: 'Mocha',
};

interface TestEa {
  getOsColorScheme(): unknown;
  onOsColorSchemeChanged(listener: (payload: unknown) => void): void;
}

describe('parseOsColorSchemePayload', () => {
  it('drops malformed and inert payloads', () => {
    expect(parseOsColorSchemePayload({ isDark: true })).toBeNull();
    expect(parseOsColorSchemePayload({ isDark: 'yes', accent: '#123456' })).toBeNull();
    expect(parseOsColorSchemePayload(null)).toBeNull();
  });

  it('accepts a valid palette payload', () => {
    expect(parseOsColorSchemePayload(DARK_SCHEME)).toEqual(DARK_SCHEME);
  });
});

describe('isWorkContextThemeAtDefaults', () => {
  it('accepts the Today tag default theme', () => {
    expect(isWorkContextThemeAtDefaults(TODAY_TAG.theme)).toBeTrue();
  });

  it('accepts the default project and tag themes', () => {
    expect(isWorkContextThemeAtDefaults(DEFAULT_PROJECT.theme)).toBeTrue();
    expect(
      isWorkContextThemeAtDefaults({
        ...WORK_CONTEXT_DEFAULT_THEME,
        primary: DEFAULT_TAG_COLOR,
      }),
    ).toBeTrue();
  });

  it('rejects a customized primary color', () => {
    expect(
      isWorkContextThemeAtDefaults({ ...WORK_CONTEXT_DEFAULT_THEME, primary: '#123456' }),
    ).toBeFalse();
  });

  it('rejects a customized accent or warn color', () => {
    expect(
      isWorkContextThemeAtDefaults({ ...WORK_CONTEXT_DEFAULT_THEME, accent: '#123456' }),
    ).toBeFalse();
    expect(
      isWorkContextThemeAtDefaults({ ...WORK_CONTEXT_DEFAULT_THEME, warn: '#123456' }),
    ).toBeFalse();
  });

  it('rejects rgb() notation that is not a default color', () => {
    expect(
      isWorkContextThemeAtDefaults({
        ...WORK_CONTEXT_DEFAULT_THEME,
        primary: 'rgb(20, 30, 40)',
      }),
    ).toBeFalse();
  });

  it('rejects non-auto-contrast themes', () => {
    expect(
      isWorkContextThemeAtDefaults({
        ...WORK_CONTEXT_DEFAULT_THEME,
        isAutoContrast: false,
      }),
    ).toBeFalse();
    expect(
      isWorkContextThemeAtDefaults({
        ...WORK_CONTEXT_DEFAULT_THEME,
        isAutoContrast: undefined,
      }),
    ).toBeFalse();
  });

  it('rejects themes with a background image', () => {
    expect(
      isWorkContextThemeAtDefaults({
        ...WORK_CONTEXT_DEFAULT_THEME,
        backgroundImageDark: 'assets/bg/some.jpg',
      }),
    ).toBeFalse();
    expect(
      isWorkContextThemeAtDefaults({
        ...WORK_CONTEXT_DEFAULT_THEME,
        backgroundImageLight: '',
      }),
    ).toBeTrue();
  });

  it('rejects undefined/missing themes and colors', () => {
    expect(isWorkContextThemeAtDefaults(undefined)).toBeFalse();
    expect(isWorkContextThemeAtDefaults({} as WorkContextThemeCfg)).toBeFalse();
  });

  it('the shipped default colors are covered by the predicate', () => {
    expect(DEFAULT_PROJECT_COLOR).toBe('#29a1aa');
    expect(DEFAULT_TAG_COLOR).toBe('#a05db1');
    expect(DEFAULT_TODAY_TAG_COLOR).toBe('#6495ED');
  });
});

describe('buildSystemSchemeCss', () => {
  it('emits only the mode block matching the scheme', () => {
    const darkCss = buildSystemSchemeCss(DARK_SCHEME)!;
    expect(darkCss).toContain('body.isDarkTheme');
    expect(darkCss).not.toMatch(/^body \{/m);
    expect(darkCss).toContain(`--surface-1: #1e1e2e;`);
    expect(darkCss).toContain(`--ink: #cdd6f4;`);
    expect(darkCss).toContain('--ink-on-channel: 255, 255, 255;');

    const lightCss = buildSystemSchemeCss({ ...DARK_SCHEME, isDark: false })!;
    expect(lightCss).toMatch(/^body \{/m);
    expect(lightCss).not.toContain('body.isDarkTheme');
    expect(lightCss).toContain('--ink-on-channel: 0, 0, 0;');
  });

  it('returns null for a payload with no mappable colors', () => {
    expect(buildSystemSchemeCss({ isDark: true, accent: '#cba6f7' })).toBeNull();
  });

  it('names the theme in the header comment', () => {
    expect(buildSystemSchemeCss(DARK_SCHEME)).toContain(
      '/* OS color scheme: Mocha (dark) */',
    );
  });
});

describe('SystemColorSchemeService', () => {
  let eaListeners: ((payload: unknown) => void)[];
  let storedPayload: unknown;
  let activeRef: ReturnType<typeof signal<CustomThemeRef>>;
  let appliedVersion: ReturnType<typeof signal<number>>;
  let themeDefaults: BehaviorSubject<boolean>;

  const setEa = (ea: TestEa | null): void => {
    (window as unknown as { ea: unknown }).ea = ea;
  };

  const buildService = (): SystemColorSchemeService => {
    TestBed.configureTestingModule({
      providers: [
        { provide: IS_ELECTRON_TOKEN, useValue: true },
        {
          provide: CustomThemeService,
          useValue: {
            activeRef: activeRef.asReadonly(),
            appliedThemeVersion: appliedVersion.asReadonly(),
          },
        },
      ],
    });
    const service = TestBed.inject(SystemColorSchemeService);
    service.init({ themeDefaults$: themeDefaults });
    TestBed.flushEffects();
    return service;
  };

  const pushScheme = (payload: unknown): void => {
    eaListeners.forEach((listener) => listener(payload));
    TestBed.flushEffects();
  };

  const styleEl = (): HTMLElement | null =>
    (TestBed.inject(DOCUMENT) as Document).getElementById(SYSTEM_SCHEME_STYLESHEET_ID);

  beforeEach(() => {
    eaListeners = [];
    storedPayload = null;
    activeRef = signal<CustomThemeRef>({ kind: 'builtin', id: 'default' });
    appliedVersion = signal(0);
    themeDefaults = new BehaviorSubject<boolean>(true);
    setEa({
      getOsColorScheme: () => storedPayload,
      onOsColorSchemeChanged: (listener: (payload: unknown) => void) => {
        eaListeners.push(listener);
      },
    });
    document.getElementById(SYSTEM_SCHEME_STYLESHEET_ID)?.remove();
  });

  afterEach(() => {
    setEa(null);
    document.getElementById(SYSTEM_SCHEME_STYLESHEET_ID)?.remove();
    TestBed.resetTestingModule();
  });

  it('stays inert while no scheme has arrived', () => {
    const overrides: unknown[] = [];
    const service = buildService();
    service.paletteOverride$.subscribe((o) => overrides.push(o));
    expect(styleEl()).toBeNull();
    expect(service.appliedSchemeName()).toBeNull();
    expect(overrides).toEqual([null]);
  });

  it('applies the OS surfaces and palette override when the gate holds', () => {
    const overrides: unknown[] = [];
    const service = buildService();
    service.paletteOverride$.subscribe((o) => overrides.push(o));

    pushScheme(DARK_SCHEME);

    const style = styleEl();
    expect(style).not.toBeNull();
    expect(style?.textContent).toContain('--surface-1: #1e1e2e;');
    expect(service.appliedSchemeName()).toBe('Mocha');
    expect(overrides).toEqual([
      null,
      { primary: '#cba6f7', accent: '#cba6f7', warn: '#f38ba8' },
    ]);
  });

  it('removes the stylesheet and override when the context theme is customized', () => {
    const service = buildService();
    pushScheme(DARK_SCHEME);
    expect(styleEl()).not.toBeNull();

    themeDefaults.next(false);
    TestBed.flushEffects();

    expect(styleEl()).toBeNull();
    expect(service.appliedSchemeName()).toBeNull();
  });

  it('defers to an explicitly picked CSS theme', () => {
    const service = buildService();
    pushScheme(DARK_SCHEME);
    expect(styleEl()).not.toBeNull();

    activeRef.set({ kind: 'user', id: 'my-theme' });
    appliedVersion.update((v) => v + 1);
    TestBed.flushEffects();

    expect(styleEl()).toBeNull();
    expect(service.appliedSchemeName()).toBeNull();
  });

  it('replays the buffered payload from preload on init', () => {
    storedPayload = DARK_SCHEME;
    const service = buildService();
    expect(styleEl()).not.toBeNull();
    expect(service.appliedSchemeName()).toBe('Mocha');
  });

  it('ignores inert isDark-only pushes and keeps the last good palette', () => {
    const service = buildService();
    pushScheme(DARK_SCHEME);
    expect(styleEl()).not.toBeNull();

    pushScheme({ isDark: false });
    expect(styleEl()).not.toBeNull();
    expect(service.osScheme()?.background).toBe('#1e1e2e');
  });

  it('updates in place when the omarchy theme changes', () => {
    const service = buildService();
    pushScheme(DARK_SCHEME);
    pushScheme({ ...DARK_SCHEME, isDark: false, background: '#f8f8f7', name: 'Light' });

    const style = styleEl();
    expect(style?.textContent).toContain('--surface-1: #f8f8f7;');
    expect(style?.textContent).toMatch(/^body \{/m);
    expect(service.appliedSchemeName()).toBe('Light');
  });
});

const MATERIAL_YOU_SCHEME = {
  isDark: true,
  accent: '#B692FF',
  background: '#1D1B20',
  foreground: '#E3E3E3',
  name: 'System colors',
};

/** Test double for the Capacitor Android transport seam. */
class FakeMobileTransport {
  isAvailable = true;
  started = 0;
  /** Simulates the native init pull: emitted synchronously by start(). */
  pullPayload: unknown = null;
  readonly payload$ = new Subject<unknown>();

  async start(): Promise<void> {
    this.started++;
    if (this.pullPayload != null) {
      this.payload$.next(this.pullPayload);
    }
  }
}

describe('SystemColorSchemeService mobile ingestion (Capacitor Android)', () => {
  let transport: FakeMobileTransport;
  let activeRef: ReturnType<typeof signal<CustomThemeRef>>;
  let appliedVersion: ReturnType<typeof signal<number>>;
  let themeDefaults: BehaviorSubject<boolean>;

  const buildMobileService = (): SystemColorSchemeService => {
    TestBed.configureTestingModule({
      providers: [
        { provide: IS_ELECTRON_TOKEN, useValue: false },
        {
          provide: CustomThemeService,
          useValue: {
            activeRef: activeRef.asReadonly(),
            appliedThemeVersion: appliedVersion.asReadonly(),
          },
        },
        { provide: SystemColorSchemeMobileTransport, useValue: transport },
      ],
    });
    const service = TestBed.inject(SystemColorSchemeService);
    service.init({ themeDefaults$: themeDefaults });
    TestBed.flushEffects();
    return service;
  };

  const styleEl = (): HTMLElement | null =>
    (TestBed.inject(DOCUMENT) as Document).getElementById(SYSTEM_SCHEME_STYLESHEET_ID);

  beforeEach(() => {
    transport = new FakeMobileTransport();
    activeRef = signal<CustomThemeRef>({ kind: 'builtin', id: 'default' });
    appliedVersion = signal(0);
    themeDefaults = new BehaviorSubject<boolean>(true);
    document.getElementById(SYSTEM_SCHEME_STYLESHEET_ID)?.remove();
  });

  afterEach(() => {
    document.getElementById(SYSTEM_SCHEME_STYLESHEET_ID)?.remove();
    TestBed.resetTestingModule();
  });

  it('applies the palette from the native init pull', () => {
    transport.pullPayload = MATERIAL_YOU_SCHEME;
    const service = buildMobileService();

    expect(transport.started).toBe(1);
    expect(styleEl()).not.toBeNull();
    expect(styleEl()?.textContent).toContain('--surface-1: #1D1B20;');
    expect(service.appliedSchemeName()).toBe('System colors');
  });

  it('re-ingests native re-pushes (onResume / config change)', () => {
    buildMobileService();

    transport.payload$.next(MATERIAL_YOU_SCHEME);
    TestBed.flushEffects();
    expect(styleEl()?.textContent).toContain('--surface-1: #1D1B20;');

    transport.payload$.next({
      ...MATERIAL_YOU_SCHEME,
      isDark: false,
      background: '#EDE7F6',
    });
    TestBed.flushEffects();
    expect(styleEl()?.textContent).toContain('--surface-1: #EDE7F6;');
    expect(styleEl()?.textContent).toMatch(/^body \{/m);
  });

  it('ignores an inert isDark-only push and keeps the last palette', () => {
    const service = buildMobileService();
    transport.payload$.next(MATERIAL_YOU_SCHEME);
    TestBed.flushEffects();

    transport.payload$.next({ isDark: true });
    TestBed.flushEffects();

    expect(styleEl()).not.toBeNull();
    expect(service.osScheme()?.background).toBe('#1D1B20');
  });

  it('stays inert when the transport is unavailable (web / iOS / legacy shell)', () => {
    transport.isAvailable = false;
    const service = buildMobileService();

    expect(transport.started).toBe(0);
    transport.payload$.next(MATERIAL_YOU_SCHEME);
    TestBed.flushEffects();
    expect(styleEl()).toBeNull();
    expect(service.appliedSchemeName()).toBeNull();
  });

  it('does not read window.ea on the mobile path', () => {
    (window as unknown as { ea: unknown }).ea = null;
    transport.pullPayload = MATERIAL_YOU_SCHEME;
    const service = buildMobileService();

    expect(styleEl()).not.toBeNull();
    expect(service.appliedSchemeName()).toBe('System colors');
  });
});
