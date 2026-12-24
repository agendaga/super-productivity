import { TestBed, ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { computed, signal, Signal } from '@angular/core';
import { MatSelect } from '@angular/material/select';
import { MatCheckboxChange } from '@angular/material/checkbox';
import { ThemeSelectorComponent } from './theme-selector.component';
import { GlobalThemeService } from '../global-theme.service';
import { CustomTheme, CustomThemeService } from '../custom-theme.service';
import { ThemeStorageService, StoredTheme } from '../theme-storage.service';
import { SnackService } from '../../snack/snack.service';
import { SystemColorSchemeService } from '../system-color-scheme.service';
import { OsColorScheme } from '../../../../../electron/shared-with-frontend/os-color-scheme.model';
import { TranslateService } from '@ngx-translate/core';
import { T } from '../../../t.const';

const makeFile = (name: string, contents: string): File =>
  new File([contents], name, { type: 'text/css' });

const OS_SCHEME: OsColorScheme = {
  isDark: true,
  accent: '#cba6f7',
  background: '#1e1e2e',
  foreground: '#cdd6f4',
  name: 'Mocha',
};

/** Shared SystemColorSchemeService mock state for both describes below. */
const osScheme = signal<OsColorScheme | null>(null);
const isMatch = signal(false);
const setMatchSpy = jasmine.createSpy('setMatchSystemTheme');

interface SystemSchemeMock {
  osScheme: Signal<OsColorScheme | null>;
  /** Effective gate: stored preference AND a palette available. */
  isMatchSystemTheme: Signal<boolean>;
  /** Stored preference (what the checkbox reflects). */
  matchSystemThemePref: Signal<boolean>;
  appliedSchemeName: Signal<string | null>;
  setMatchSystemTheme: typeof setMatchSpy;
}

const systemSchemeMock = (): SystemSchemeMock => ({
  osScheme: osScheme.asReadonly(),
  isMatchSystemTheme: computed(() => isMatch() && !!osScheme()),
  matchSystemThemePref: isMatch.asReadonly(),
  appliedSchemeName: computed(() =>
    isMatch() && !!osScheme() ? (osScheme()?.name ?? 'System') : null,
  ),
  setMatchSystemTheme: setMatchSpy,
});

describe('ThemeSelectorComponent — install warnings', () => {
  let storageMock: jasmine.SpyObj<ThemeStorageService>;
  let customMock: jasmine.SpyObj<CustomThemeService>;
  let snackMock: jasmine.SpyObj<SnackService>;
  const darkMode = signal<'system' | 'dark' | 'light'>('system');
  const activeRef = signal({ kind: 'builtin' as const, id: 'default' });
  const themes = signal<CustomTheme[]>([]);

  const buildComponent = (): ThemeSelectorComponent => {
    TestBed.configureTestingModule({
      imports: [ThemeSelectorComponent],
      providers: [
        {
          provide: GlobalThemeService,
          useValue: {
            darkMode,
          },
        },
        { provide: CustomThemeService, useValue: customMock },
        { provide: ThemeStorageService, useValue: storageMock },
        { provide: SnackService, useValue: snackMock },
        { provide: SystemColorSchemeService, useValue: systemSchemeMock() },
        {
          provide: TranslateService,
          useValue: {
            // 18.x's TranslatePipe calls translate(key, params) and expects a
            // signal-like callable back.
            instant: (k: string) => k,
            translate: (k: string) => (): string => k,
            get: () => ({ subscribe: () => {} }),
          },
        },
      ],
    });
    return TestBed.createComponent(ThemeSelectorComponent).componentInstance;
  };

  beforeEach(() => {
    storageMock = jasmine.createSpyObj<ThemeStorageService>('ThemeStorageService', [
      'installFromFile',
    ]);
    customMock = Object.assign(
      jasmine.createSpyObj<CustomThemeService>('CustomThemeService', ['setActiveTheme']),
      {
        activeRef,
        themes,
      },
    );
    customMock.setActiveTheme.and.resolveTo(true);
    snackMock = jasmine.createSpyObj<SnackService>('SnackService', ['open']);
    darkMode.set('system');
    activeRef.set({ kind: 'builtin', id: 'default' });
    themes.set([]);
    osScheme.set(null);
    isMatch.set(false);
    setMatchSpy.calls.reset();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  /**
   * Stub a `change` event with a single file attached. The component reads
   * `event.target.files[0]` and resets `event.target.value`, so we hand it
   * a minimal HTMLInputElement-like object.
   */
  const makeFileEvent = (file: File): Event =>
    ({
      target: { files: [file], value: 'x' } as unknown as HTMLInputElement,
    }) as unknown as Event;

  const makeThemeSelection = (
    value: string,
  ): Parameters<ThemeSelectorComponent['updateCustomTheme']>[0] =>
    ({ value }) as Parameters<ThemeSelectorComponent['updateCustomTheme']>[0];

  it('distinguishes built-in and user themes that share a filename slug', () => {
    const cmp = buildComponent();

    expect(cmp.optionValue({ id: 'arc', name: 'Arc', kind: 'builtin' })).toBe(
      'builtin:arc',
    );
    expect(cmp.optionValue({ id: 'arc', name: 'Arc fork', kind: 'user' })).toBe(
      'user:arc',
    );
  });

  it('preserves an explicit mode when selecting a dual-mode theme', async () => {
    darkMode.set('dark');
    themes.set([
      {
        id: 'plainspace',
        name: 'Plainspace',
        kind: 'builtin',
        requiredMode: 'system',
      },
    ]);
    const cmp = buildComponent();

    await cmp.updateCustomTheme(makeThemeSelection('builtin:plainspace'));

    expect(darkMode()).toBe('dark');
  });

  it('applies the declared mode for dark-only and light-only themes', async () => {
    themes.set([
      { id: 'arc', name: 'Arc', kind: 'builtin', requiredMode: 'dark' },
      {
        id: 'nord-snow-storm',
        name: 'Nord Snow Storm',
        kind: 'builtin',
        requiredMode: 'light',
      },
    ]);
    const cmp = buildComponent();

    darkMode.set('light');
    await cmp.updateCustomTheme(makeThemeSelection('builtin:arc'));
    expect(darkMode()).toBe('dark');

    await cmp.updateCustomTheme(makeThemeSelection('builtin:nord-snow-storm'));
    expect(darkMode()).toBe('light');
  });

  it('does not apply a mode for a theme selection that failed', async () => {
    darkMode.set('light');
    themes.set([{ id: 'arc', name: 'Arc', kind: 'builtin', requiredMode: 'dark' }]);
    customMock.setActiveTheme.and.resolveTo(false);
    const cmp = buildComponent();

    await cmp.updateCustomTheme(makeThemeSelection('builtin:arc'));

    expect(darkMode()).toBe('light');
  });

  it('does not re-pin dark mode when a pending selection completes after matching turns on', async () => {
    themes.set([{ id: 'arc', name: 'Arc', kind: 'builtin', requiredMode: 'dark' }]);
    darkMode.set('light');
    let resolve!: (value: boolean) => void;
    customMock.setActiveTheme.and.returnValue(
      new Promise<boolean>((res) => (resolve = res)),
    );
    const cmp = buildComponent();

    // The selection is picked up, then the user flips "Match system theme"
    // on while the stylesheet is still loading.
    const selection = cmp.updateCustomTheme(makeThemeSelection('builtin:arc'));
    isMatch.set(true);
    osScheme.set(OS_SCHEME);
    resolve(true);
    await selection;

    expect(darkMode()).toBe('light');
  });

  it('does not allow a fixed-mode theme to be switched into an incompatible mode', () => {
    activeRef.set({ kind: 'builtin', id: 'arc' });
    themes.set([{ id: 'arc', name: 'Arc', kind: 'builtin', requiredMode: 'dark' }]);
    darkMode.set('dark');
    const cmp = buildComponent();

    cmp.updateDarkMode({
      value: 'light',
    } as Parameters<ThemeSelectorComponent['updateDarkMode']>[0]);

    expect(darkMode()).toBe('dark');
  });

  it('opens a warning snack when installFromFile returns warnings', async () => {
    const stored: StoredTheme = {
      id: 'spartan',
      name: 'Spartan',
      css: ':root { --bg: #111; }',
      uploadDate: 1,
      warnings: [{ token: '--surface-1' }, { token: '--ink' }],
    };
    storageMock.installFromFile.and.resolveTo(stored);

    const cmp = buildComponent();
    await cmp.onFileSelected(makeFileEvent(makeFile('spartan.css', ':root {}')));

    expect(snackMock.open).toHaveBeenCalledTimes(1);
    const arg = snackMock.open.calls.mostRecent().args[0] as {
      type: string;
      msg: string;
      translateParams: { tokens: string };
    };
    expect(arg.type).toBe('CUSTOM');
    expect(arg.msg).toBe(T.GCF.MISC.THEME_INSTALLED_WITH_WARNINGS);
    expect(arg.translateParams.tokens).toContain('--surface-1');
    expect(arg.translateParams.tokens).toContain('--ink');
  });

  it('does not open a snack when installFromFile returns no warnings', async () => {
    const stored: StoredTheme = {
      id: 'complete',
      name: 'Complete',
      css: '/* complete contract */',
      uploadDate: 1,
    };
    storageMock.installFromFile.and.resolveTo(stored);

    const cmp = buildComponent();
    await cmp.onFileSelected(makeFileEvent(makeFile('complete.css', ':root {}')));

    expect(snackMock.open).not.toHaveBeenCalled();
  });
});

describe('ThemeSelectorComponent — match system theme toggle', () => {
  let storageMock: jasmine.SpyObj<ThemeStorageService>;
  let customMock: jasmine.SpyObj<CustomThemeService>;
  let snackMock: jasmine.SpyObj<SnackService>;
  const darkMode = signal<'system' | 'dark' | 'light'>('system');
  const activeRef = signal({ kind: 'builtin' as const, id: 'default' });
  const themes = signal<CustomTheme[]>([]);

  const buildFixture = (): {
    fixture: ComponentFixture<ThemeSelectorComponent>;
    cmp: ThemeSelectorComponent;
  } => {
    TestBed.configureTestingModule({
      imports: [ThemeSelectorComponent],
      providers: [
        {
          provide: GlobalThemeService,
          useValue: { darkMode },
        },
        { provide: CustomThemeService, useValue: customMock },
        { provide: ThemeStorageService, useValue: storageMock },
        { provide: SnackService, useValue: snackMock },
        { provide: SystemColorSchemeService, useValue: systemSchemeMock() },
        {
          provide: TranslateService,
          // The pipe subscribes to these when the template is actually
          // rendered (detectChanges), unlike the componentInstance-only tests.
          useValue: {
            instant: (k: string) => k,
            translate: (k: string) => (): string => k,
            get: (k: string) => ({ subscribe: (cb: (v: string) => void) => cb(k) }),
            currentLang: 'en',
            defaultLang: 'en',
            onLangChange: { subscribe: () => {} },
            onTranslationChange: { subscribe: () => {} },
            onFallbackLangChange: { subscribe: () => {} },
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(ThemeSelectorComponent);
    fixture.detectChanges();
    return { fixture, cmp: fixture.componentInstance };
  };

  beforeEach(() => {
    storageMock = jasmine.createSpyObj<ThemeStorageService>('ThemeStorageService', [
      'installFromFile',
    ]);
    customMock = Object.assign(
      jasmine.createSpyObj<CustomThemeService>('CustomThemeService', ['setActiveTheme']),
      {
        activeRef,
        themes,
      },
    );
    snackMock = jasmine.createSpyObj<SnackService>('SnackService', ['open']);
    darkMode.set('system');
    activeRef.set({ kind: 'builtin', id: 'default' });
    themes.set([]);
    osScheme.set(null);
    isMatch.set(false);
    setMatchSpy.calls.reset();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('hides the toggle while no OS palette is available', () => {
    const { fixture } = buildFixture();
    expect(fixture.nativeElement.querySelector('.match-system-theme')).toBeNull();
  });

  it('keeps the toggle reachable but selection enabled when the preference is on without a palette', () => {
    // Restart with the stored preference ON and no omarchy palette: the row
    // must render (no lockout) while the effective gate is off.
    isMatch.set(true);
    const { fixture } = buildFixture();

    expect(fixture.nativeElement.querySelector('.match-system-theme')).not.toBeNull();
    const checkbox: HTMLInputElement = fixture.nativeElement.querySelector(
      '.match-system-toggle input',
    );
    expect(checkbox.checked).toBeTrue();
    expect(fixture.nativeElement.querySelector('.theme-select-disabled-note')).toBeNull();

    const installBtn: HTMLButtonElement =
      fixture.nativeElement.querySelector('.install-theme-btn');
    expect(installBtn.disabled).toBeFalse();

    const select: MatSelect = fixture.debugElement.query(
      By.css('mat-select'),
    ).componentInstance;
    expect(select.disabled).toBeFalse();
  });

  it('labels the checkbox input for accessibility', () => {
    osScheme.set(OS_SCHEME);
    const { fixture } = buildFixture();
    const input: HTMLInputElement = fixture.nativeElement.querySelector(
      '.match-system-toggle input',
    );
    expect(input.getAttribute('aria-label')).toBe(T.GCF.MISC.IS_MATCH_SYSTEM_THEME);
  });

  it('shows the toggle once the OS palette is available and forwards changes', () => {
    osScheme.set(OS_SCHEME);
    const { fixture, cmp } = buildFixture();
    expect(fixture.nativeElement.querySelector('.match-system-theme')).not.toBeNull();

    cmp.toggleMatchSystemTheme({ checked: true } as MatCheckboxChange);

    expect(setMatchSpy).toHaveBeenCalledWith(true);
  });

  it('disables theme selection with helper text while the toggle is on', () => {
    osScheme.set(OS_SCHEME);
    isMatch.set(true);
    const { fixture } = buildFixture();

    const note = fixture.nativeElement.querySelector('.theme-select-disabled-note');
    expect(note?.textContent).toContain(T.GCF.MISC.THEME_SELECT_DISABLED_SYSTEM_MATCH);

    const installBtn: HTMLButtonElement =
      fixture.nativeElement.querySelector('.install-theme-btn');
    expect(installBtn.disabled).toBeTrue();

    const select: MatSelect = fixture.debugElement.query(
      By.css('mat-select'),
    ).componentInstance;
    expect(select.disabled).toBeTrue();
  });

  it('re-enables theme selection when the toggle is off', () => {
    osScheme.set(OS_SCHEME);
    isMatch.set(false);
    const { fixture } = buildFixture();

    expect(fixture.nativeElement.querySelector('.theme-select-disabled-note')).toBeNull();

    const installBtn: HTMLButtonElement =
      fixture.nativeElement.querySelector('.install-theme-btn');
    expect(installBtn.disabled).toBeFalse();

    const select: MatSelect = fixture.debugElement.query(
      By.css('mat-select'),
    ).componentInstance;
    expect(select.disabled).toBeFalse();
  });

  it('keeps the dark-mode toggle usable while matching, even with a fixed-mode theme', () => {
    activeRef.set({ kind: 'builtin', id: 'arc' });
    themes.set([{ id: 'arc', name: 'Arc', kind: 'builtin', requiredMode: 'dark' }]);
    osScheme.set(OS_SCHEME);
    isMatch.set(true);
    const { fixture, cmp } = buildFixture();

    // aria-disabled is bound to the group's `disabled` input; it renders as
    // "false" when usable, "true" when disabled.
    const groupEl = fixture.debugElement.query(By.css('.dark-mode-toggle')).nativeElement;
    expect(groupEl.getAttribute('aria-disabled')).not.toBe('true');

    cmp.updateDarkMode({
      value: 'light',
    } as Parameters<ThemeSelectorComponent['updateDarkMode']>[0]);
    expect(darkMode()).toBe('light');
  });

  it('still disables the dark-mode toggle for a fixed-mode theme while off', () => {
    activeRef.set({ kind: 'builtin', id: 'arc' });
    themes.set([{ id: 'arc', name: 'Arc', kind: 'builtin', requiredMode: 'dark' }]);
    osScheme.set(OS_SCHEME);
    isMatch.set(false);
    const { fixture } = buildFixture();

    const groupEl = fixture.debugElement.query(By.css('.dark-mode-toggle')).nativeElement;
    expect(groupEl.getAttribute('aria-disabled')).toBe('true');
  });
});
