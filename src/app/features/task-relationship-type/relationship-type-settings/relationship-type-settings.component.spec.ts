import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { Store } from '@ngrx/store';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { of } from 'rxjs';
import { RelationshipTypeSettingsComponent } from './relationship-type-settings.component';
import { TaskArchiveService } from '../../archive/task-archive.service';
import { TaskRelationshipTypeService } from '../task-relationship-type.service';
import {
  selectTaskRelationshipTypeEntities,
  selectTaskRelationshipTypeVocabulary,
} from '../store/task-relationship-type.reducer';
import { selectRelationshipTypeUsageByTypeId } from '../../tasks/store/task-relationship.selectors';
import { TaskRelationshipType } from '../task-relationship-type.model';
import { buildTaskRelationshipTypeVocabulary } from '../task-relationship-type.vocabulary';
import {
  BLOCKING_TASK_RELATIONSHIP_TYPE,
  BLOCKING_TASK_RELATIONSHIP_TYPE_ID,
} from '../task-relationship-type.const';
import { validateTaskRelationshipTypeDraft } from '../task-relationship-type.util';
import { DialogTaskRelationshipTypeComponent } from '../dialog-task-relationship-type/dialog-task-relationship-type.component';
import { DialogConfirmComponent } from '../../../ui/dialog-confirm/dialog-confirm.component';
import { GlobalConfigService } from '../../config/global-config.service';
import { T } from '../../../t.const';

const USER_TYPES: TaskRelationshipType[] = [
  { id: 'related-to', forwardLabel: 'related to', modified: 0, createdAt: 10 },
  { id: 'custom', forwardLabel: 'custom', modified: 5, createdAt: 20 },
];

const setup = async (
  options: {
    types?: TaskRelationshipType[];
    liveUsage?: [string, number][];
    archivedUsage?: [string, number][];
    dialogResult?: unknown;
    confirmResult?: boolean;
    isBlockingEnabled?: boolean;
    isArchivedLoadStuck?: boolean;
    storedEntities?: Record<string, TaskRelationshipType | undefined>;
  } = {},
): Promise<{
  fixture: ComponentFixture<RelationshipTypeSettingsComponent>;
  dialogOpen: jasmine.Spy;
  typeService: jasmine.SpyObj<TaskRelationshipTypeService>;
  updateSection: jasmine.Spy;
  appFeatures: ReturnType<typeof signal<{ isBlockedByRelationshipsEnabled?: boolean }>>;
}> => {
  const dialogOpen = jasmine.createSpy('open').and.callFake((component: unknown) => ({
    afterClosed: () =>
      of(
        component === DialogConfirmComponent
          ? options.confirmResult
          : options.dialogResult,
      ),
  }));
  const typeService = jasmine.createSpyObj<TaskRelationshipTypeService>(
    'TaskRelationshipTypeService',
    ['addType', 'updateType', 'deleteType'],
  );
  typeService.addType.and.returnValue('new-id');

  const vocabulary = signal(
    buildTaskRelationshipTypeVocabulary(options.types ?? USER_TYPES),
  );
  const liveUsage = signal<ReadonlyMap<string, number>>(new Map(options.liveUsage ?? []));
  const appFeatures = signal({
    isBlockedByRelationshipsEnabled: options.isBlockingEnabled,
  });
  const updateSection = jasmine.createSpy('updateSection');
  const archivedEntities = Object.fromEntries(
    (options.archivedUsage ?? []).map(([typeId, count], index) => [
      `archived-${index}`,
      {
        id: `archived-${index}`,
        relationships: Array.from({ length: count }, (_, i) => ({
          targetTaskId: `target-${i}`,
          typeId,
        })),
      },
    ]),
  );

  await TestBed.configureTestingModule({
    imports: [
      RelationshipTypeSettingsComponent,
      NoopAnimationsModule,
      TranslateModule.forRoot(),
    ],
    providers: [
      {
        provide: Store,
        useValue: {
          selectSignal: (selector: unknown) =>
            selector === selectTaskRelationshipTypeVocabulary
              ? vocabulary
              : selector === selectRelationshipTypeUsageByTypeId
                ? liveUsage
                : selector === selectTaskRelationshipTypeEntities
                  ? signal(
                      options.storedEntities ??
                        Object.fromEntries(
                          (options.types ?? USER_TYPES).map((type) => [type.id, type]),
                        ),
                    )
                  : signal(undefined),
        },
      },
      { provide: MatDialog, useValue: { open: dialogOpen } },
      { provide: TaskRelationshipTypeService, useValue: typeService },
      {
        provide: GlobalConfigService,
        useValue: {
          appFeatures: () => appFeatures(),
          updateSection,
        },
      },
      {
        provide: TaskArchiveService,
        useValue: {
          load: () =>
            options.isArchivedLoadStuck
              ? new Promise(() => undefined)
              : Promise.resolve({
                  ids: Object.keys(archivedEntities),
                  entities: archivedEntities,
                }),
        },
      },
    ],
  }).compileComponents();

  // The default pipe returns the key when no translation is loaded; the
  // assertions read the label the user would actually see.
  const translate = TestBed.inject(TranslateService);
  translate.setTranslation('en', {
    [T.F.TASK.RELATED_TASKS.TYPE_BLOCKS]: 'blocks',
    [T.F.TASK.RELATED_TASKS.TYPE_BLOCKED_BY]: 'blocked by',
    [T.F.TASK.RELATED_TASKS.TYPE_RELATED_TO]: 'related to',
    [T.F.TASK.RELATED_TASKS.USAGE_ONE]: 'Used by 1 relationship',
    [T.F.TASK.RELATED_TASKS.USAGE_OTHER]: 'Used by {{count}} relationships',
  });
  translate.use('en');

  const fixture = TestBed.createComponent(RelationshipTypeSettingsComponent);
  fixture.componentRef.setInput('isExpanded', true);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return { fixture, dialogOpen, typeService, updateSection, appFeatures };
};

const itemIds = (
  fixture: ComponentFixture<RelationshipTypeSettingsComponent>,
): string[] =>
  Array.from<Element>(
    fixture.nativeElement.querySelectorAll(
      '.relationship-types__item',
    ) as NodeListOf<Element>,
  ).map((item) => item.getAttribute('data-type-id') as string);

/** Clicks the edit button and waits for the archived-usage read that gates the dialog open. */
const clickEdit = async (
  fixture: ComponentFixture<RelationshipTypeSettingsComponent>,
  typeId: string,
): Promise<void> => {
  (
    fixture.nativeElement.querySelector(
      `[data-type-id="${typeId}"] .relationship-types__edit`,
    ) as HTMLElement
  ).click();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

describe('RelationshipTypeSettingsComponent', () => {
  it('lists only user types in picker order, never the built-in kind', async () => {
    const { fixture } = await setup();

    expect(itemIds(fixture)).toEqual(['related-to', 'custom']);
    const texts = Array.from<Element>(
      fixture.nativeElement.querySelectorAll(
        '.relationship-types__label',
      ) as NodeListOf<Element>,
    ).map((el) => el.textContent?.trim());
    expect(texts).toEqual(['related to', 'custom']);
  });

  it('renders both user labels literally and confirms deletion with the forward label', async () => {
    const { fixture, dialogOpen } = await setup({
      types: [
        { id: 'user', forwardLabel: 'blocks', inverseLabel: 'blocked by', modified: 0 },
      ],
    });
    const row: HTMLElement = fixture.nativeElement.querySelector('[data-type-id="user"]');
    expect(row.querySelector('.relationship-types__label')?.textContent?.trim()).toBe(
      'blocks',
    );
    expect(row.querySelector('.relationship-types__inverse')?.textContent?.trim()).toBe(
      'blocked by',
    );
    row.querySelector<HTMLButtonElement>('.relationship-types__delete')?.click();
    expect(dialogOpen.calls.mostRecent().args[1].data.translateParams).toEqual({
      label: 'blocks',
    });
  });

  it('shows the built-in blocking toggle, on by default', async () => {
    const { fixture, updateSection } = await setup();

    const toggle = fixture.nativeElement.querySelector(
      '.blocked-by-toggle button[role="switch"]',
    ) as HTMLButtonElement;
    expect(toggle.getAttribute('aria-checked')).toBe('true');

    toggle.click();
    fixture.detectChanges();

    expect(updateSection).toHaveBeenCalledOnceWith('appFeatures', {
      isBlockedByRelationshipsEnabled: false,
    });
  });

  it('reflects the stored blocking switch', async () => {
    const { fixture } = await setup({ isBlockingEnabled: false });

    const toggle = fixture.nativeElement.querySelector(
      '.blocked-by-toggle button[role="switch"]',
    ) as HTMLButtonElement;
    expect(toggle.getAttribute('aria-checked')).toBe('false');
  });

  it('shows how many relationships use a type', async () => {
    const { fixture } = await setup({ liveUsage: [['custom', 1]] });

    const usage = fixture.nativeElement.querySelector(
      '[data-type-id="custom"] .relationship-types__usage',
    ) as HTMLElement;
    expect(usage.textContent).toContain('1 relationship');
  });

  it('adds a type through the dialog and the service', async () => {
    const { fixture, dialogOpen, typeService } = await setup({
      dialogResult: { forwardLabel: 'depends on' },
    });

    (
      fixture.nativeElement.querySelector('.relationship-types__add') as HTMLElement
    ).click();

    const [component, config] = dialogOpen.calls.mostRecent().args;
    expect(component).toBe(DialogTaskRelationshipTypeComponent);
    expect(config.data.types).toEqual([BLOCKING_TASK_RELATIONSHIP_TYPE, ...USER_TYPES]);
    expect(config.data.isDirectionLocked()).toBe(false);
    expect(typeService.addType).toHaveBeenCalledOnceWith({ forwardLabel: 'depends on' });
    expect(typeService.updateType).not.toHaveBeenCalled();
  });

  it('validates against stored hidden collision losers, not only visible winners', async () => {
    // A loser record stays stored but hidden. A draft adopting its label
    // would join that collision group as the newest record and flip the
    // winner — the local uniqueness rule must reject it up front.
    const { fixture, dialogOpen } = await setup({
      types: USER_TYPES,
      // Kebab-case ids as computed entries: the naming rule forbids them as
      // literal object keys.
      storedEntities: Object.fromEntries([
        ['related-to', USER_TYPES[0]],
        [
          'hidden-loser',
          { id: 'hidden-loser', forwardLabel: 'hidden label', modified: 1 },
        ],
      ]),
    });

    (
      fixture.nativeElement.querySelector('.relationship-types__add') as HTMLElement
    ).click();

    const [, config] = dialogOpen.calls.mostRecent().args;
    expect(config.data.types.map((type: TaskRelationshipType) => type.id)).toContain(
      'hidden-loser',
    );
    // Adding still validates against every record: the loser's label is a
    // real collision for a new type unless the winner already has it.
    expect(
      validateTaskRelationshipTypeDraft(
        { forwardLabel: 'hidden label' },
        config.data.types,
      ),
    ).toBe(T.F.TASK.RELATED_TASKS.DUPLICATE_LABEL);
    // The visible list still shows winners only.
    expect(
      fixture.nativeElement.querySelectorAll('.relationship-types__item').length,
    ).toBe(USER_TYPES.length);
  });

  it('lets the collision winner keep its label despite its hidden losers', async () => {
    // Editing the winner must not report DUPLICATE_LABEL because of its own
    // group's hidden losers: every read resolves them to the edited type, so
    // their labels are effectively its own.
    const { fixture, dialogOpen } = await setup({
      types: [
        { id: 'older', forwardLabel: 'DEPENDS ON', modified: 1, createdAt: 1 },
        { id: 'newer', forwardLabel: 'depends on', modified: 2, createdAt: 2 },
        { id: 'custom', forwardLabel: 'custom', modified: 3, createdAt: 3 },
      ],
    });

    await clickEdit(fixture, 'newer');

    const [, config] = dialogOpen.calls.mostRecent().args;
    expect(config.data.types.map((type: TaskRelationshipType) => type.id)).toEqual([
      BLOCKING_TASK_RELATIONSHIP_TYPE_ID,
      'custom',
    ]);
    expect(
      validateTaskRelationshipTypeDraft(
        { forwardLabel: 'depends on' },
        config.data.types,
        'newer',
      ),
    ).toBeNull();
  });

  it('still rejects an edit that collides with a different group', async () => {
    const { fixture, dialogOpen } = await setup({
      types: [
        { id: 'older', forwardLabel: 'DEPENDS ON', modified: 1, createdAt: 1 },
        { id: 'newer', forwardLabel: 'depends on', modified: 2, createdAt: 2 },
        { id: 'custom', forwardLabel: 'custom', modified: 3, createdAt: 3 },
      ],
    });

    await clickEdit(fixture, 'newer');

    const [, config] = dialogOpen.calls.mostRecent().args;
    expect(
      validateTaskRelationshipTypeDraft(
        { forwardLabel: 'custom' },
        config.data.types,
        'newer',
      ),
    ).toBe(T.F.TASK.RELATED_TASKS.DUPLICATE_LABEL);
  });

  it('renames an unused type and lets its direction change', async () => {
    const { fixture, dialogOpen, typeService } = await setup({
      dialogResult: { forwardLabel: 'requires', inverseLabel: 'required by' },
    });

    await clickEdit(fixture, 'custom');

    const [, config] = dialogOpen.calls.mostRecent().args;
    expect(config.data.type).toEqual(USER_TYPES[1]);
    expect(config.data.isDirectionLocked()).toBe(false);
    expect(typeService.updateType).toHaveBeenCalledOnceWith(USER_TYPES[1], {
      forwardLabel: 'requires',
      inverseLabel: 'required by',
    });
  });

  it('locks a type direction once a live relationship uses it', async () => {
    const { fixture, dialogOpen } = await setup({
      liveUsage: [['custom', 2]],
      dialogResult: undefined,
    });

    await clickEdit(fixture, 'custom');

    expect(dialogOpen.calls.mostRecent().args[1].data.isDirectionLocked()).toBe(true);
  });

  it('locks direction when only archived tasks use the type', async () => {
    const { fixture, dialogOpen } = await setup({
      archivedUsage: [['related-to', 1]],
      dialogResult: undefined,
    });

    await clickEdit(fixture, 'related-to');

    expect(dialogOpen.calls.mostRecent().args[1].data.isDirectionLocked()).toBe(true);
  });

  it('keeps the editor closed until the archived-usage read settles', async () => {
    const { fixture, dialogOpen } = await setup({ isArchivedLoadStuck: true });

    await clickEdit(fixture, 'custom');

    expect(dialogOpen).not.toHaveBeenCalled();
  });

  it('confirms before deleting and states that relationships go too', async () => {
    const { fixture, dialogOpen, typeService } = await setup({ confirmResult: true });

    (
      fixture.nativeElement.querySelector(
        '[data-type-id="custom"] .relationship-types__delete',
      ) as HTMLElement
    ).click();

    const [component, config] = dialogOpen.calls.mostRecent().args;
    expect(component).toBe(DialogConfirmComponent);
    expect(config.data.title).toBe(T.F.TASK.RELATED_TASKS.DELETE_TITLE);
    expect(config.data.message).toBe(T.F.TASK.RELATED_TASKS.DELETE_MESSAGE);
    expect(config.data.translateParams).toEqual({ label: 'custom' });
    expect(typeService.deleteType).toHaveBeenCalledOnceWith('custom', []);
  });

  it('deletes the whole merged group behind the row the user sees', async () => {
    // Both records share a label, so only the newer one is listed. Deleting it
    // must remove the older record too, or it would reappear immediately.
    const { fixture, typeService } = await setup({
      types: [
        { id: 'older', forwardLabel: 'depends on', modified: 1, createdAt: 1 },
        {
          id: 'newer',
          forwardLabel: 'DEPENDS ON',
          inverseLabel: 'depends on this',
          modified: 2,
          createdAt: 2,
        },
      ],
      confirmResult: true,
    });

    expect(itemIds(fixture)).toEqual(['newer']);

    (
      fixture.nativeElement.querySelector(
        '[data-type-id="newer"] .relationship-types__delete',
      ) as HTMLElement
    ).click();

    expect(typeService.deleteType).toHaveBeenCalledOnceWith('newer', ['older']);
  });

  it('keeps the type when the delete confirmation is dismissed', async () => {
    const { fixture, typeService } = await setup({ confirmResult: undefined });

    (
      fixture.nativeElement.querySelector(
        '[data-type-id="custom"] .relationship-types__delete',
      ) as HTMLElement
    ).click();

    expect(typeService.deleteType).not.toHaveBeenCalled();
  });

  it('does nothing when the add dialog is dismissed', async () => {
    const { fixture, typeService } = await setup({ dialogResult: undefined });

    (
      fixture.nativeElement.querySelector('.relationship-types__add') as HTMLElement
    ).click();

    expect(typeService.addType).not.toHaveBeenCalled();
  });
});
