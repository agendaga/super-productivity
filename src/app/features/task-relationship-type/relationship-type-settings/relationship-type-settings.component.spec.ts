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
import { selectTaskRelationshipTypeVocabulary } from '../store/task-relationship-type.reducer';
import { selectRelationshipTypeUsageByTypeId } from '../../tasks/store/task-relationship.selectors';
import { TaskRelationshipType } from '../task-relationship-type.model';
import { buildTaskRelationshipTypeVocabulary } from '../task-relationship-type.vocabulary';
import { DialogTaskRelationshipTypeComponent } from '../dialog-task-relationship-type/dialog-task-relationship-type.component';
import { DialogConfirmComponent } from '../../../ui/dialog-confirm/dialog-confirm.component';
import { T } from '../../../t.const';

const TYPES: TaskRelationshipType[] = [
  { id: 'blocks', forwardLabel: 'blocks', inverseLabel: 'blocked by', modified: 0 },
  { id: 'related-to', forwardLabel: 'related to', modified: 0 },
  { id: 'custom', forwardLabel: 'custom', modified: 5 },
];

const setup = async (
  options: {
    types?: TaskRelationshipType[];
    liveUsage?: [string, number][];
    archivedUsage?: [string, number][];
    dialogResult?: unknown;
    confirmResult?: boolean;
  } = {},
): Promise<{
  fixture: ComponentFixture<RelationshipTypeSettingsComponent>;
  dialogOpen: jasmine.Spy;
  typeService: jasmine.SpyObj<TaskRelationshipTypeService>;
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

  const vocabulary = signal(buildTaskRelationshipTypeVocabulary(options.types ?? TYPES));
  const liveUsage = signal<ReadonlyMap<string, number>>(new Map(options.liveUsage ?? []));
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
                : signal(undefined),
        },
      },
      { provide: MatDialog, useValue: { open: dialogOpen } },
      { provide: TaskRelationshipTypeService, useValue: typeService },
      {
        provide: TaskArchiveService,
        useValue: {
          load: () =>
            Promise.resolve({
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
  return { fixture, dialogOpen, typeService };
};

const itemIds = (
  fixture: ComponentFixture<RelationshipTypeSettingsComponent>,
): string[] =>
  Array.from<Element>(
    fixture.nativeElement.querySelectorAll(
      '.relationship-types__item',
    ) as NodeListOf<Element>,
  ).map((item) => item.getAttribute('data-type-id') as string);

describe('RelationshipTypeSettingsComponent', () => {
  it('lists the types in picker order with their labels', async () => {
    const { fixture } = await setup();

    expect(itemIds(fixture)).toEqual(['blocks', 'related-to', 'custom']);
    const texts = Array.from<Element>(
      fixture.nativeElement.querySelectorAll(
        '.relationship-types__label',
      ) as NodeListOf<Element>,
    ).map((el) => el.textContent?.trim());
    expect(texts).toEqual(['blocks', 'related to', 'custom']);
    expect(
      fixture.nativeElement
        .querySelector('[data-type-id="blocks"] .relationship-types__inverse')
        .textContent.trim(),
    ).toBe('blocked by');
  });

  it('shows how many relationships use a type', async () => {
    const { fixture } = await setup({ liveUsage: [['custom', 1]] });

    const usage = fixture.nativeElement.querySelector(
      '[data-type-id="custom"] .relationship-types__usage',
    ) as HTMLElement;
    expect(usage.textContent).toContain('1 relationship');
    expect(
      fixture.nativeElement.querySelector(
        '[data-type-id="blocks"] .relationship-types__usage',
      ),
    ).toBeNull();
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
    expect(config.data).toEqual({ types: TYPES, isDirectionLocked: false });
    expect(typeService.addType).toHaveBeenCalledOnceWith({ forwardLabel: 'depends on' });
    expect(typeService.updateType).not.toHaveBeenCalled();
  });

  it('renames an unused type and lets its direction change', async () => {
    const { fixture, dialogOpen, typeService } = await setup({
      dialogResult: { forwardLabel: 'requires', inverseLabel: 'required by' },
    });

    (
      fixture.nativeElement.querySelector(
        '[data-type-id="custom"] .relationship-types__edit',
      ) as HTMLElement
    ).click();

    const [, config] = dialogOpen.calls.mostRecent().args;
    expect(config.data.type).toEqual(TYPES[2]);
    expect(config.data.isDirectionLocked).toBe(false);
    expect(typeService.updateType).toHaveBeenCalledOnceWith(TYPES[2], {
      forwardLabel: 'requires',
      inverseLabel: 'required by',
    });
  });

  it('locks a type direction once a live relationship uses it', async () => {
    const { fixture, dialogOpen } = await setup({
      liveUsage: [['blocks', 2]],
      dialogResult: undefined,
    });

    (
      fixture.nativeElement.querySelector(
        '[data-type-id="blocks"] .relationship-types__edit',
      ) as HTMLElement
    ).click();

    expect(dialogOpen.calls.mostRecent().args[1].data.isDirectionLocked).toBe(true);
  });

  it('locks direction when only archived tasks use the type', async () => {
    const { fixture, dialogOpen } = await setup({
      archivedUsage: [['related-to', 1]],
      dialogResult: undefined,
    });

    (
      fixture.nativeElement.querySelector(
        '[data-type-id="related-to"] .relationship-types__edit',
      ) as HTMLElement
    ).click();

    expect(dialogOpen.calls.mostRecent().args[1].data.isDirectionLocked).toBe(true);
  });

  it('confirms before deleting and states that relationships go too', async () => {
    const { fixture, dialogOpen, typeService } = await setup({ confirmResult: true });

    (
      fixture.nativeElement.querySelector(
        '[data-type-id="blocks"] .relationship-types__delete',
      ) as HTMLElement
    ).click();

    const [component, config] = dialogOpen.calls.mostRecent().args;
    expect(component).toBe(DialogConfirmComponent);
    expect(config.data.title).toBe(T.F.TASK.RELATED_TASKS.DELETE_TITLE);
    expect(config.data.message).toBe(T.F.TASK.RELATED_TASKS.DELETE_MESSAGE);
    expect(config.data.translateParams).toEqual({ label: 'blocks' });
    expect(typeService.deleteType).toHaveBeenCalledOnceWith('blocks', []);
  });

  it('deletes the whole merged group behind the row the user sees', async () => {
    // Both records share a label, so only the newer one is listed. Deleting it
    // must remove the older record too, or it would reappear immediately.
    const { fixture, typeService } = await setup({
      types: [
        { id: 'older', forwardLabel: 'blocks', modified: 1, createdAt: 1 },
        {
          id: 'newer',
          forwardLabel: 'BLOCKS',
          inverseLabel: 'blocked by',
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
        '[data-type-id="blocks"] .relationship-types__delete',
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
