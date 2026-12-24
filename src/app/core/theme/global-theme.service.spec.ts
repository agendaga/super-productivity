import { EnvironmentInjector, signal, Signal, WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { BehaviorSubject, Observable } from 'rxjs';
import { IS_ELECTRON_TOKEN } from '../../app.constants';
import { type WorkContextThemeCfg } from '../../features/work-context/work-context.model';
import {
  GlobalThemeService,
  GlobalWallpaperCfg,
  resolveBackground,
  resolveSystemSurfaceColor,
} from './global-theme.service';
import { CustomThemeRef, CustomThemeService } from './custom-theme.service';
import { LS } from '../persistence/storage-keys.const';
import {
  MATCH_SYSTEM_THEME_BODY_CLASS,
  OS_HAS_INK_BODY_CLASS,
  OS_HAS_MUTED_BODY_CLASS,
  OS_HAS_SURFACE_BODY_CLASS,
  OS_RADIUS_SHARP_BODY_CLASS,
  SYSTEM_SCHEME_STYLESHEET_ID,
  SystemColorSchemeService,
} from './system-color-scheme.service';
import { OsColorScheme } from '../../../../electron/shared-with-frontend/os-color-scheme.model';

interface GlobalThemeInitHarness {
  init(): void;
  darkMode: WritableSignal<'system' | 'dark' | 'light'>;
  _hasInitialized: boolean;
  _environmentInjector: EnvironmentInjector;
  _customThemeService: { activeRef: Signal<CustomThemeRef> };
  _systemColorSchemeService: {
    init(): void;
    isMatchSystemTheme(): boolean;
    isPaletteDiscoveryPending(): boolean;
  };
  _setBackgroundTint(value: boolean): void;
  _initIcons(): void;
  _initHandlersForInitialBodyClasses(): void;
  _initThemeWatchers(): void;
}

describe('resolveSystemSurfaceColor()', () => {
  it('uses an opaque theme-supplied hex color', () => {
    expect(resolveSystemSurfaceColor('  #ece5d4  ', false)).toBe('#ece5d4');
    expect(resolveSystemSurfaceColor('#abc', false)).toBe('#aabbcc');
  });

  it('normalizes an opaque CSS rgb color for Android', () => {
    expect(resolveSystemSurfaceColor('rgb(26, 24, 22)', true)).toBe('#1a1816');
  });

  it('falls back to the current mode when the token is empty or not a solid color', () => {
    expect(resolveSystemSurfaceColor('', false)).toBe('#f8f8f7');
    expect(resolveSystemSurfaceColor('linear-gradient(red, blue)', true)).toBe('#131314');
    expect(resolveSystemSurfaceColor('rgb(256, 0, 0)', true)).toBe('#131314');
  });

  it('accepts a computed theme token that resolves through another custom property', () => {
    try {
      document.body.style.setProperty('--test-system-surface', '#abc');
      document.body.style.setProperty('--system-surface', 'var(--test-system-surface)');

      const computedColor = getComputedStyle(document.body).getPropertyValue(
        '--system-surface',
      );

      expect(resolveSystemSurfaceColor(computedColor, false)).toBe('#aabbcc');
    } finally {
      document.body.style.removeProperty('--system-surface');
      document.body.style.removeProperty('--test-system-surface');
    }
  });
});

describe('GlobalThemeService fixed-mode initialization', () => {
  beforeEach(() => TestBed.configureTestingModule({}));

  for (const testCase of [
    { themeId: 'arc', initial: 'light' as const, expected: 'dark' as const },
    {
      themeId: 'nord-snow-storm',
      initial: 'dark' as const,
      expected: 'light' as const,
    },
  ]) {
    it(`forces ${testCase.themeId} to ${testCase.expected} during init`, () => {
      const activeRef = signal<CustomThemeRef>({
        kind: 'builtin',
        id: testCase.themeId,
      });
      const service = Object.create(
        GlobalThemeService.prototype,
      ) as GlobalThemeInitHarness;
      service.darkMode = signal<'system' | 'dark' | 'light'>(testCase.initial);
      service._hasInitialized = false;
      service._environmentInjector = TestBed.inject(EnvironmentInjector);
      service._customThemeService = { activeRef: activeRef.asReadonly() };
      service._systemColorSchemeService = {
        init: (): void => undefined,
        isMatchSystemTheme: (): boolean => false,
        isPaletteDiscoveryPending: (): boolean => false,
      };
      service._setBackgroundTint = (): void => undefined;
      service._initIcons = (): void => undefined;
      service._initHandlersForInitialBodyClasses = (): void => undefined;
      service._initThemeWatchers = (): void => undefined;

      service.init();

      expect(service.darkMode()).toBe(testCase.expected);
    });
  }

  it('ignores required-mode pinning while match-system-theme is on', () => {
    const activeRef = signal<CustomThemeRef>({ kind: 'builtin', id: 'arc' });
    const service = Object.create(GlobalThemeService.prototype) as GlobalThemeInitHarness;
    service.darkMode = signal<'system' | 'dark' | 'light'>('light');
    service._hasInitialized = false;
    service._environmentInjector = TestBed.inject(EnvironmentInjector);
    service._customThemeService = { activeRef: activeRef.asReadonly() };
    service._systemColorSchemeService = {
      init: (): void => undefined,
      isMatchSystemTheme: (): boolean => true,
      isPaletteDiscoveryPending: (): boolean => false,
    };
    service._setBackgroundTint = (): void => undefined;
    service._initIcons = (): void => undefined;
    service._initHandlersForInitialBodyClasses = (): void => undefined;
    service._initThemeWatchers = (): void => undefined;

    service.init();

    expect(service.darkMode()).toBe('light');
  });
});

describe('GlobalThemeService required-mode enforcement vs palette discovery', () => {
  interface TestEa {
    getOsColorScheme(): unknown;
    onOsColorSchemeChanged(listener: (payload: unknown) => void): void;
  }

  const PALETTE: OsColorScheme = {
    isDark: true,
    accent: '#cba6f7',
    background: '#1e1e2e',
    foreground: '#cdd6f4',
    name: 'Mocha',
  };

  let eaListeners: ((payload: unknown) => void)[];

  const setEa = (ea: TestEa | null): void => {
    (window as unknown as { ea: unknown }).ea = ea;
  };

  const pushScheme = (payload: unknown): void => {
    eaListeners.forEach((listener) => listener(payload));
    TestBed.flushEffects();
  };

  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideTranslateService(),
        { provide: IS_ELECTRON_TOKEN, useValue: true },
      ],
    });
    eaListeners = [];
    [LS.DARK_MODE, LS.CUSTOM_THEME, LS.IS_MATCH_SYSTEM_THEME].forEach((key) =>
      localStorage.removeItem(key),
    );
    document.getElementById(SYSTEM_SCHEME_STYLESHEET_ID)?.remove();
    document.body.classList.remove(MATCH_SYSTEM_THEME_BODY_CLASS);
  });

  afterEach(() => {
    setEa(null);
    [LS.DARK_MODE, LS.CUSTOM_THEME, LS.IS_MATCH_SYSTEM_THEME].forEach((key) =>
      localStorage.removeItem(key),
    );
    document.getElementById(SYSTEM_SCHEME_STYLESHEET_ID)?.remove();
    [
      MATCH_SYSTEM_THEME_BODY_CLASS,
      OS_HAS_SURFACE_BODY_CLASS,
      OS_HAS_INK_BODY_CLASS,
      OS_HAS_MUTED_BODY_CLASS,
      OS_RADIUS_SHARP_BODY_CLASS,
    ].forEach((cls) => document.body.classList.remove(cls));
    TestBed.resetTestingModule();
  });

  const buildRealHarness = (
    storedPayload: unknown,
  ): {
    service: GlobalThemeInitHarness;
    darkMode: WritableSignal<'system' | 'dark' | 'light'>;
  } => {
    // Required-mode theme (arc pins dark), matching stored ON, darkMode pref
    // stored as 'system' — enforcement must not overwrite it while the OS
    // service settles its palette discovery.
    localStorage.setItem(LS.CUSTOM_THEME, 'builtin:arc');
    localStorage.setItem(LS.IS_MATCH_SYSTEM_THEME, 'true');
    localStorage.setItem(LS.DARK_MODE, 'system');
    setEa({
      getOsColorScheme: () => storedPayload,
      onOsColorSchemeChanged: (listener: (payload: unknown) => void) => {
        eaListeners.push(listener);
      },
    });

    const systemService = TestBed.inject(SystemColorSchemeService);
    const service = Object.create(GlobalThemeService.prototype) as GlobalThemeInitHarness;
    const darkMode = signal<'system' | 'dark' | 'light'>(
      localStorage.getItem(LS.DARK_MODE) as 'system',
    );
    service.darkMode = darkMode;
    service._hasInitialized = false;
    service._environmentInjector = TestBed.inject(EnvironmentInjector);
    service._customThemeService = TestBed.inject(CustomThemeService);
    service._systemColorSchemeService = systemService;
    service._setBackgroundTint = (): void => undefined;
    service._initIcons = (): void => undefined;
    service._initHandlersForInitialBodyClasses = (): void => undefined;
    service._initThemeWatchers = (): void => undefined;
    return { service, darkMode };
  };

  it('survives the stored darkMode pref when a buffered palette turns matching on during init', () => {
    const { service } = buildRealHarness(PALETTE);

    service.init();
    TestBed.flushEffects();

    // The buffered palette was consumed by SystemColorSchemeService's init
    // (ordered before required-mode enforcement), so matching is effective
    // and the required-mode pass stepped aside — 'system' is untouched.
    expect(localStorage.getItem(LS.DARK_MODE)).toBe('system');
    expect(service.darkMode()).toBe('system');
  });

  it('survives the stored darkMode pref when the palette is delivered after init', () => {
    // No buffered push yet: the discovery window is open during init.
    const { service } = buildRealHarness(null);

    service.init();
    TestBed.flushEffects();

    // Still unsettled — required-mode resolution must not write the pref.
    expect(localStorage.getItem(LS.DARK_MODE)).toBe('system');
    expect(service.darkMode()).toBe('system');

    // The readiness push arrives late and flips matching on: enforcement
    // steps aside via the effective gate, the pref still survives.
    pushScheme(PALETTE);
    expect(localStorage.getItem(LS.DARK_MODE)).toBe('system');
    expect(service.darkMode()).toBe('system');
    expect(service._systemColorSchemeService.isMatchSystemTheme()).toBeTrue();
  });
});

describe('GlobalThemeService mode-follows-palette override', () => {
  interface IsDarkPipelineHarness {
    darkMode: WritableSignal<'system' | 'dark' | 'light'>;
    _systemColorSchemeService: { isDarkModeOverride$: Observable<boolean | null> };
    _buildIsDarkThemeObs$(): Observable<boolean>;
  }

  beforeEach(() => TestBed.configureTestingModule({}));

  it('follows the palette isDark while matching and restores the user preference on off', () => {
    const override$ = new BehaviorSubject<boolean | null>(null);
    const service = Object.create(GlobalThemeService.prototype) as IsDarkPipelineHarness;
    service.darkMode = signal<'system' | 'dark' | 'light'>('light');
    service._systemColorSchemeService = { isDarkModeOverride$: override$ };

    let obs!: Observable<boolean>;
    TestBed.runInInjectionContext(() => {
      obs = service._buildIsDarkThemeObs$();
    });
    const values: boolean[] = [];
    obs.subscribe((v) => values.push(v));
    // The user-preference side emits through a scheduled effect.
    TestBed.flushEffects();
    expect(values).toEqual([false]);

    // Matching turns ON with a dark palette: the mode follows the palette.
    override$.next(true);
    expect(values).toEqual([false, true]);

    // The stored preference changes while ON (dark-mode toggle stays
    // usable): it updates the preference, the override still masks it.
    service.darkMode.set('dark');
    TestBed.flushEffects();
    expect(values).toEqual([false, true]);

    // The omarchy theme flips light while ON.
    override$.next(false);
    expect(values).toEqual([false, true, false]);

    // Matching turns OFF: the user's own preference resumes unchanged.
    override$.next(null);
    expect(values).toEqual([false, true, false, true]);
  });
});

describe('resolveBackground()', () => {
  const contextTheme: WorkContextThemeCfg = {
    backgroundImageDark: 'ctx-dark.jpg',
    backgroundImageLight: 'ctx-light.jpg',
    backgroundOverlayOpacity: 50,
    backgroundImageBlur: 8,
  };
  const contextThemeWithoutImage: WorkContextThemeCfg = {
    backgroundImageDark: null,
    backgroundImageLight: null,
    backgroundOverlayOpacity: 50,
    backgroundImageBlur: 8,
  };
  const globalCfg: GlobalWallpaperCfg = {
    backgroundImageDark: 'global-dark.jpg',
    backgroundImageLight: 'global-light.jpg',
    backgroundOverlayOpacity: 30,
    backgroundImageBlur: 4,
  };
  const globalCfgEmpty: GlobalWallpaperCfg = {
    backgroundImageDark: null,
    backgroundImageLight: null,
  };

  describe('before initial navigation resolves (empty url)', () => {
    it('shows no background when no global wallpaper is set', () => {
      expect(
        resolveBackground(contextTheme, globalCfgEmpty, false, '').imageUrl,
      ).toBeNull();
    });

    it('shows the global wallpaper when set (never the sticky context image)', () => {
      const res = resolveBackground(contextTheme, globalCfg, false, '');
      expect(res.imageUrl).toBe('global-light.jpg');
      // global styling, not the sticky context's
      expect(res.overlayOpacity).toBe(0.3);
      expect(res.blur).toBe(4);
    });
  });

  ['/planner', '/schedule', '/boards', '/config'].forEach((url) => {
    it(`never uses the active context image on non-context route ${url}`, () => {
      expect(
        resolveBackground(contextTheme, globalCfgEmpty, false, url).imageUrl,
      ).toBeNull();
    });

    it(`shows the global wallpaper + global styling on ${url}`, () => {
      const light = resolveBackground(contextTheme, globalCfg, false, url);
      expect(light.imageUrl).toBe('global-light.jpg');
      expect(light.overlayOpacity).toBe(0.3);
      expect(light.blur).toBe(4);

      const dark = resolveBackground(contextTheme, globalCfg, true, url);
      expect(dark.imageUrl).toBe('global-dark.jpg');
    });
  });

  ['/tag/TODAY/tasks', '/project/project-1/tasks'].forEach((url) => {
    it(`uses the context image + context styling on ${url}`, () => {
      const res = resolveBackground(contextTheme, globalCfg, false, url);
      expect(res.imageUrl).toBe('ctx-light.jpg');
      // styling must come from the context that owns the image
      expect(res.overlayOpacity).toBe(0.5);
      expect(res.blur).toBe(8);
    });

    it(`falls back to the global wallpaper + global styling on ${url} when the context has no image`, () => {
      const res = resolveBackground(contextThemeWithoutImage, globalCfg, false, url);
      expect(res.imageUrl).toBe('global-light.jpg');
      expect(res.overlayOpacity).toBe(0.3);
      expect(res.blur).toBe(4);
    });

    it(`treats a cleared (empty-string) context image as unset and falls back to global on ${url}`, () => {
      const cleared: WorkContextThemeCfg = {
        backgroundImageLight: '   ',
        backgroundImageDark: '',
      };
      expect(resolveBackground(cleared, globalCfg, false, url).imageUrl).toBe(
        'global-light.jpg',
      );
    });
  });

  it('does not misclassify a non-context route that mentions /tag/ in its query', () => {
    // regex is anchored to the path start
    expect(
      resolveBackground(contextTheme, globalCfgEmpty, false, '/planner?ref=/tag/TODAY')
        .imageUrl,
    ).toBeNull();
  });

  it('uses the dark context image in dark mode', () => {
    expect(
      resolveBackground(contextTheme, globalCfgEmpty, true, '/tag/TODAY/tasks').imageUrl,
    ).toBe('ctx-dark.jpg');
  });

  describe('overlay-opacity + blur math (migrated from app.component helpers)', () => {
    it('defaults to 20% overlay / 0 blur when the winning source sets neither', () => {
      const res = resolveBackground(
        {},
        { backgroundImageLight: 'g.jpg' },
        false,
        '/planner',
      );
      expect(res.overlayOpacity).toBe(0.2);
      expect(res.blur).toBe(0);
    });

    it('converts overlay opacity to a CSS alpha and clamps blur', () => {
      const highOpacity = resolveBackground(
        { backgroundImageLight: 'c.jpg', backgroundOverlayOpacity: 65 },
        globalCfgEmpty,
        false,
        '/tag/TODAY/tasks',
      );
      expect(highOpacity.overlayOpacity).toBe(0.65);

      const negativeBlur = resolveBackground(
        { backgroundImageLight: 'c.jpg', backgroundImageBlur: -5 },
        globalCfgEmpty,
        false,
        '/tag/TODAY/tasks',
      );
      expect(negativeBlur.blur).toBe(0);
    });
  });
});

describe('GlobalThemeService.registerSvgIconFromContent()', () => {
  interface IconRegistrationHarness {
    registerSvgIconFromContent(iconName: string, svgContent: string): void;
    _registeredPluginIcons: Set<string>;
    _matIconRegistry: { addSvgIconLiteral: jasmine.Spy };
    _domSanitizer: { bypassSecurityTrustHtml: (value: string) => string };
  }

  let harness: IconRegistrationHarness;

  beforeEach(() => {
    harness = Object.create(GlobalThemeService.prototype) as IconRegistrationHarness;
    harness._registeredPluginIcons = new Set<string>();
    harness._matIconRegistry = {
      addSvgIconLiteral: jasmine.createSpy('addSvgIconLiteral'),
    };
    harness._domSanitizer = { bypassSecurityTrustHtml: (value: string) => value };
  });

  /** MatIconRegistry parses the registered literal with `div.innerHTML`. */
  const renderRegisteredLiteral = (): HTMLDivElement => {
    const div = document.createElement('div');
    div.innerHTML = harness._matIconRegistry.addSvgIconLiteral.calls.mostRecent()
      .args[1] as string;
    return div;
  };

  it('registers a benign plugin icon', () => {
    harness.registerSvgIconFromContent(
      'plugin-a-icon',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M1 2"></path></svg>',
    );

    expect(harness._matIconRegistry.addSvgIconLiteral).toHaveBeenCalledTimes(1);
    expect(renderRegisteredLiteral().querySelector('path')?.getAttribute('d')).toBe(
      'M1 2',
    );
    expect(harness._registeredPluginIcons.has('plugin-a-icon')).toBe(true);
  });

  it('does not register content that is not an SVG', () => {
    harness.registerSvgIconFromContent('plugin-b-icon', '<div>nope</div>');

    expect(harness._matIconRegistry.addSvgIconLiteral).not.toHaveBeenCalled();
    expect(harness._registeredPluginIcons.has('plugin-b-icon')).toBe(false);
  });

  it('registers no live markup for a plugin icon that smuggles CDATA', () => {
    harness.registerSvgIconFromContent(
      'plugin-c-icon',
      '<svg xmlns="http://www.w3.org/2000/svg"><desc><![CDATA[><img src=x onerror="window.alert(1)">]]></desc><circle r="4"></circle></svg>',
    );

    expect(harness._matIconRegistry.addSvgIconLiteral).toHaveBeenCalledTimes(1);
    const rendered = renderRegisteredLiteral();
    expect(rendered.querySelector('img')).toBeNull();
    expect(rendered.querySelector('[onerror]')).toBeNull();
    expect(rendered.querySelector('circle')?.getAttribute('r')).toBe('4');
  });

  it('does not register an icon whose content is entirely stripped', () => {
    harness.registerSvgIconFromContent(
      'plugin-e-icon',
      '<svg xmlns="http://www.w3.org/2000/svg"><desc><![CDATA[><img src=x onerror="window.alert(1)">]]></desc></svg>',
    );

    // Registering an empty literal would make `hasPluginIcon()` true, so callers would pick
    // this icon name over their own fallback and render nothing.
    expect(harness._matIconRegistry.addSvgIconLiteral).not.toHaveBeenCalled();
    expect(harness._registeredPluginIcons.has('plugin-e-icon')).toBe(false);
  });

  it('strips an event handler from a plugin icon before registering it', () => {
    harness.registerSvgIconFromContent(
      'plugin-d-icon',
      '<svg xmlns="http://www.w3.org/2000/svg" onload="window.alert(1)"><circle r="4"></circle></svg>',
    );

    const rendered = renderRegisteredLiteral();
    expect(rendered.querySelector('svg')?.getAttribute('onload')).toBeNull();
    expect(rendered.querySelector('circle')?.getAttribute('r')).toBe('4');
  });
});
