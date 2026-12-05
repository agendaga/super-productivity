import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  input,
  OnInit,
  output,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatDialog } from '@angular/material/dialog';
import { MatButton, MatIconButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { MatSlideToggle } from '@angular/material/slide-toggle';
import { MatTooltip } from '@angular/material/tooltip';
import { Store } from '@ngrx/store';
import { Log } from '../../../core/log';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { T } from '../../../t.const';
import { CollapsibleComponent } from '../../../ui/collapsible/collapsible.component';
import { DialogConfirmComponent } from '../../../ui/dialog-confirm/dialog-confirm.component';
import { GlobalConfigService } from '../../config/global-config.service';
import { TaskArchiveService } from '../../archive/task-archive.service';
import { selectRelationshipTypeUsageByTypeId } from '../../tasks/store/task-relationship.selectors';
import {
  getTaskRelationshipLabel,
  TaskRelationshipLabel,
} from '../../tasks/task-relationship.util';
import { TaskRelationshipType } from '../task-relationship-type.model';
import {
  BLOCKING_TASK_RELATIONSHIP_TYPE,
  BLOCKING_TASK_RELATIONSHIP_TYPE_ID,
} from '../task-relationship-type.const';
import { TaskRelationshipTypeService } from '../task-relationship-type.service';
import { TaskRelationshipTypeDraft } from '../task-relationship-type.util';
import {
  selectTaskRelationshipTypeEntities,
  selectTaskRelationshipTypeVocabulary,
} from '../store/task-relationship-type.reducer';
import {
  DialogTaskRelationshipTypeComponent,
  TaskRelationshipTypeDialogData,
} from '../dialog-task-relationship-type/dialog-task-relationship-type.component';

/**
 * Settings section listing the relationship vocabulary. Kept in the Tasks tab
 * rather than the day-to-day UI: types are edited rarely, but a rename must
 * keep every relationship that points at the type.
 */
@Component({
  selector: 'relationship-type-settings',
  templateUrl: './relationship-type-settings.component.html',
  styleUrl: './relationship-type-settings.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    TranslatePipe,
    CollapsibleComponent,
    MatButton,
    MatIconButton,
    MatIcon,
    MatSlideToggle,
    MatTooltip,
  ],
})
export class RelationshipTypeSettingsComponent implements OnInit {
  private readonly _store = inject(Store);
  private readonly _matDialog = inject(MatDialog);
  private readonly _typeService = inject(TaskRelationshipTypeService);
  private readonly _taskArchiveService = inject(TaskArchiveService);
  private readonly _globalConfigService = inject(GlobalConfigService);
  private readonly _translate = inject(TranslateService);
  private readonly _destroyRef = inject(DestroyRef);

  readonly isExpanded = input(false);
  readonly isExpandedChange = output<boolean>();

  readonly T = T;

  private readonly _vocabulary = this._store.selectSignal(
    selectTaskRelationshipTypeVocabulary,
  );
  private readonly _storedEntities = this._store.selectSignal(
    selectTaskRelationshipTypeEntities,
  );
  private readonly _liveUsage = this._store.selectSignal(
    selectRelationshipTypeUsageByTypeId,
  );
  private readonly _archivedUsageByStoredTypeId = signal<ReadonlyMap<string, number>>(
    new Map(),
  );
  private _archivedUsageLoad?: Promise<void>;

  /** Whether the built-in `blocked by` kind is offered and enforced. */
  readonly isBlockingEnabled = computed(
    () =>
      this._globalConfigService.appFeatures().isBlockedByRelationshipsEnabled !== false,
  );

  /** User-managed types only: the built-in kind has no editable row. */
  readonly types = computed(() =>
    this._vocabulary().types.filter(
      (type) => type.id !== BLOCKING_TASK_RELATIONSHIP_TYPE_ID,
    ),
  );

  /** Per-row view model so the template reads plain values instead of calling
   * `label()` and `usageCount()` up to five times per row. */
  readonly typeRows = computed(() =>
    this.types().map((type) => ({
      type,
      forward: getTaskRelationshipLabel(type, false),
      inverse: getTaskRelationshipLabel(type, true),
      usage: this.usageByTypeId().get(type.id) ?? 0,
    })),
  );

  /**
   * Validation vocabulary: the built-in kind plus EVERY stored user record,
   * winners and hidden collision losers alike. Validating against the visible
   * winners only would let a new type adopt a hidden loser's label, join that
   * collision group as its newest record and flip the winner — silently
   * relabeling relationships the local uniqueness rule was supposed to
   * protect.
   */
  readonly validationTypes = computed<readonly TaskRelationshipType[]>(() => [
    BLOCKING_TASK_RELATIONSHIP_TYPE,
    ...Object.values(this._storedEntities() ?? {}).filter(
      (type): type is TaskRelationshipType =>
        type !== undefined && type.id !== BLOCKING_TASK_RELATIONSHIP_TYPE_ID,
    ),
  ]);

  /**
   * Validation vocabulary for editing `type`: the full list minus the edited
   * type's own collision group. Every hidden loser of that group reads back as
   * the edited type (see `winnerIdByTypeId`), so its labels are the edited
   * type's own — a rename keeping its label must not fail on them. Labels of
   * other groups still collide, and adding keeps the full list: a new label
   * used only by a hidden loser is a real collision unless the winner has it.
   */
  validationTypesForEdit(type: TaskRelationshipType): readonly TaskRelationshipType[] {
    const ownGroupIds = new Set(
      this._vocabulary().idsByGroupId.get(type.id) ?? [type.id],
    );
    return this.validationTypes().filter((candidate) => !ownGroupIds.has(candidate.id));
  }

  readonly usageByTypeId = computed<ReadonlyMap<string, number>>(() => {
    const merged = new Map(this._liveUsage());
    const winnerIdByTypeId = this._vocabulary().winnerIdByTypeId;
    this._archivedUsageByStoredTypeId().forEach((count, typeId) => {
      const winnerId = winnerIdByTypeId.get(typeId);
      if (!winnerId) return;
      merged.set(winnerId, (merged.get(winnerId) ?? 0) + count);
    });
    return merged;
  });

  ngOnInit(): void {
    // Archived tasks keep their relationship after a type is deleted, and a
    // restored task reads through the current type definition, so archived use
    // must freeze directionality like a live task does. Archives live outside
    // the store, so read them once per visit.
    this._archivedUsageLoad = this._taskArchiveService
      .load()
      .then((archive) => {
        const usage = new Map<string, number>();
        for (const task of Object.values(archive.entities)) {
          for (const relationship of task?.relationships ?? []) {
            usage.set(relationship.typeId, (usage.get(relationship.typeId) ?? 0) + 1);
          }
        }
        this._archivedUsageByStoredTypeId.set(usage);
      })
      .catch(() => {
        // A missing archive must not break settings; live usage still gates.
        Log.warn(
          'RelationshipTypeSettingsComponent: archive read failed; archived ' +
            'usage is not counted for the direction lock.',
        );
      });
  }

  usageCount(typeId: string): number {
    return this.usageByTypeId().get(typeId) ?? 0;
  }

  setBlockingEnabled(isEnabled: boolean): void {
    this._globalConfigService.updateSection('appFeatures', {
      isBlockedByRelationshipsEnabled: isEnabled,
    });
  }

  label(type: TaskRelationshipType, isInverse: boolean): TaskRelationshipLabel {
    return getTaskRelationshipLabel(type, isInverse);
  }

  addType(): void {
    this._openDialog({
      types: this.validationTypes(),
      isDirectionLocked: signal(false),
    });
  }

  editType(type: TaskRelationshipType): void {
    // Archived usage loads once per visit and the lock is snapshotted at open,
    // so wait for the read (or its failure) before opening: otherwise an editor
    // opened during the load could change a direction archived relationships
    // already froze. The lock itself is reactive, so a relationship that syncs
    // in while the dialog is open locks the direction live.
    void (this._archivedUsageLoad ?? Promise.resolve()).then(() => {
      this._openDialog({
        type,
        types: this.validationTypesForEdit(type),
        isDirectionLocked: computed(() => this.usageCount(type.id) > 0),
      });
    });
  }

  deleteType(type: TaskRelationshipType): void {
    const label = this.label(type, false);
    this._matDialog
      .open(DialogConfirmComponent, {
        data: {
          title: T.F.TASK.RELATED_TASKS.DELETE_TITLE,
          message: T.F.TASK.RELATED_TASKS.DELETE_MESSAGE,
          translateParams: {
            label: label.key ? this._translate.instant(label.key) : (label.text ?? ''),
          },
          okTxt: T.G.DELETE,
        },
      })
      .afterClosed()
      .pipe(takeUntilDestroyed(this._destroyRef))
      .subscribe((isConfirmed) => {
        if (isConfirmed === true) {
          const additionalIds = (
            this._vocabulary().idsByGroupId.get(type.id) ?? []
          ).filter((id) => id !== type.id);
          this._typeService.deleteType(type.id, additionalIds);
        }
      });
  }

  private _openDialog(data: TaskRelationshipTypeDialogData): void {
    this._matDialog
      .open<
        DialogTaskRelationshipTypeComponent,
        TaskRelationshipTypeDialogData,
        TaskRelationshipTypeDraft
      >(DialogTaskRelationshipTypeComponent, { data })
      .afterClosed()
      .pipe(takeUntilDestroyed(this._destroyRef))
      .subscribe((draft) => {
        if (!draft) return;
        if (data.type) {
          this._typeService.updateType(data.type, draft);
        } else {
          this._typeService.addType(draft);
        }
      });
  }
}
