import { GlobalConfigService } from '../../../config/global-config.service';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  linkedSignal,
  Signal,
  signal,
} from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { MatButton, MatIconButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { Store } from '@ngrx/store';
import { TranslatePipe } from '@ngx-translate/core';
import { distinctUntilChanged, map, switchMap } from 'rxjs';
import { T } from '../../../../t.const';
import { NavigateToTaskService } from '../../../../core-ui/navigate-to-task/navigate-to-task.service';
import { selectAllProjects } from '../../../project/store/project.selectors';
import { Project } from '../../../project/project.model';
import { TaskRelationshipProjectIconComponent } from '../../task-relationship-project-icon/task-relationship-project-icon.component';
import { SelectTaskComponent } from '../../select-task/select-task.component';
import { Task, TaskRelationshipType, TASK_RELATIONSHIP_TYPES } from '../../task.model';
import { TaskRelationshipType as TaskRelationshipTypeEntity } from '../../../task-relationship-type/task-relationship-type.model';
import { TaskRelationshipTypeVocabulary } from '../../../task-relationship-type/task-relationship-type.vocabulary';
import { TaskService } from '../../task.service';
import {
  createRelatedTaskId,
  getCanonicalTaskRelationship,
  getTaskRelationshipTypeLabelKey,
  getUnlinkableTaskIds,
  getUnlinkableTaskIdsForEntityType,
  holdsFact,
  isSameRelationship,
  isStoredFact,
  RelatedTask,
  taskRelationshipDedupeKey,
  TaskRelationshipLabel,
} from '../../task-relationship.util';
import { selectAllTasks } from '../../store/task.selectors';
import { selectRelatedTasks } from '../../store/task-relationship.selectors';
import { selectTaskRelationshipTypeVocabulary } from '../../../task-relationship-type/store/task-relationship-type.reducer';

/** One pickable reading: a built-in literal or a user-managed type reading. */
type PickerSelection =
  | { type: TaskRelationshipType }
  | { type: TaskRelationshipTypeEntity; isReversed: boolean };

interface PickerOption {
  key: string;
  label: TaskRelationshipLabel;
  selection: PickerSelection;
}

@Component({
  selector: 'task-related-tasks-panel',
  templateUrl: './task-related-tasks-panel.component.html',
  styleUrl: './task-related-tasks-panel.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    TranslatePipe,
    MatButton,
    MatIconButton,
    MatIcon,
    SelectTaskComponent,
    TaskRelationshipProjectIconComponent,
  ],
})
export class TaskRelatedTasksPanelComponent {
  private readonly _store = inject(Store);
  private readonly _taskService = inject(TaskService);
  private readonly _navigateToTaskService = inject(NavigateToTaskService);

  readonly task = input.required<Task>();

  readonly T = T;
  private readonly _features = inject(GlobalConfigService).appFeatures;
  private readonly _linkableTypes = computed(() =>
    TASK_RELATIONSHIP_TYPES.filter(
      (type) =>
        this._features()?.isBlockedByRelationshipsEnabled === true ||
        (type !== 'blocks' && type !== 'blocked by'),
    ),
  );

  // Selected lazily, like the completion gate selects its state: the panel is
  // instantiated by views that mock a narrow Store, and reading a selector is
  // only needed once something actually renders or resolves a user type.
  private _vocabularySignal?: Signal<TaskRelationshipTypeVocabulary>;
  private get vocabulary(): TaskRelationshipTypeVocabulary {
    this._vocabularySignal ??= this._store.selectSignal(
      selectTaskRelationshipTypeVocabulary,
    );
    return this._vocabularySignal();
  }

  /**
   * The built-in kinds keep their merged picker order and gating; user-managed
   * types follow, in creation order.
   */
  readonly options = computed<PickerOption[]>(() => [
    ...this._linkableTypes().map((type) => ({
      key: type,
      label: { key: getTaskRelationshipTypeLabelKey(type) } as TaskRelationshipLabel,
      selection: { type } as PickerSelection,
    })),
    ...buildUserTypeOptions(this.vocabulary.types),
  ]);

  // No default pick persisted: the first option (the "related to" literal)
  // stays selected until the user chooses another, and a selection that
  // disappears with its feature falls back to it.
  readonly selectedTypeKey = linkedSignal<readonly PickerOption[], string>({
    source: this.options,
    computation: (options, previous) =>
      previous && options.some((option) => option.key === previous.value)
        ? previous.value
        : (options[0]?.key ?? ''),
  });

  private readonly _selection = computed((): PickerSelection | undefined => {
    const option = this.options().find(
      (candidate) => candidate.key === this.selectedTypeKey(),
    );
    return option?.selection;
  });

  // Bumping the key re-creates the picker after a pick, which clears its typed text.
  private readonly _pickerRemountKey = signal(0);
  readonly pickerRemountKeys = computed(() => [this._pickerRemountKey()]);
  readonly sourceProjectId = computed(() => this.task().projectId || null);

  private readonly _projects = toSignal(this._store.select(selectAllProjects), {
    initialValue: [] as Project[],
  });

  private readonly _allTasks = toSignal(this._store.select(selectAllTasks), {
    initialValue: [] as Task[],
  });

  readonly excludedTaskIds = computed(() => {
    const selection = this._selection();
    if (!selection) return [];
    const source = this.task();
    if (!isUserTypeSelection(selection)) {
      return getUnlinkableTaskIds({
        source,
        type: selection.type,
        candidates: this._allTasks(),
      });
    }
    return getUnlinkableTaskIdsForEntityType({
      source,
      type: selection.type,
      isReversed: selection.isReversed,
      candidates: this._allTasks(),
      types: this.vocabulary.typeByTypeId,
    });
  });

  private readonly _relatedTasks = toSignal(
    toObservable(this.task).pipe(
      map((task) => task.id),
      distinctUntilChanged(),
      switchMap((taskId) => this._store.select(selectRelatedTasks, { taskId })),
    ),
    { initialValue: [] as RelatedTask[] },
  );

  readonly rows = computed(() => {
    const task = this.task();
    const projectsById = new Map(this._projects().map((p) => [p.id, p]));
    return this._relatedTasks().map((related) => {
      // Whether this task stores the displayed fact: a built-in row compares
      // its literal on this task's list (or the canonical holder form); a
      // user-type row matches its reading through the vocabulary, which also
      // finds a copy a pre-canonicalization build left on the higher-ID end.
      const isStoredHere =
        related.type !== undefined
          ? (task.relationships ?? []).some((r) =>
              isSameRelationship(r, {
                targetTaskId: related.task.id,
                type: related.type,
              }),
            )
          : holdsFact(
              task.relationships,
              related.task.id,
              { typeId: related.typeId ?? '', isReversed: !!related.isReversed },
              this.vocabulary.typeByTypeId,
              true,
            );
      // The icon marks a different project, like the related rows in task
      // lists: a same-project relation reads plain, no marker by its title.
      const project =
        related.task.projectId && related.task.projectId !== task.projectId
          ? projectsById.get(related.task.projectId)
          : undefined;
      return {
        key: taskRelationshipDedupeKey(
          related.task.id,
          related.type ?? related.typeId ?? '',
          related.isReversed,
        ),
        related,
        isStoredHere,
        project,
      };
    });
  });

  onTypeChange(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    if (this.options().some((option) => option.key === value)) {
      this.selectedTypeKey.set(value);
    }
  }

  onPickerChange(value: Task | string): void {
    // A typed title that matches nothing is not a relationship yet.
    if (typeof value === 'string') return;

    const selection = this._selection();
    if (!selection) return;

    const canonical = isUserTypeSelection(selection)
      ? getCanonicalTaskRelationship(
          this.task().id,
          value.id,
          selection.type,
          selection.isReversed,
        )
      : getCanonicalTaskRelationship(this.task().id, value.id, selection.type);
    const holder = this._getHolderOrThrow(canonical.holderTaskId);
    if (
      !(holder.relationships ?? []).some((relationship) =>
        isSameRelationship(relationship, canonical.relationship),
      )
    ) {
      this._taskService.update(holder.id, {
        relationships: [...(holder.relationships ?? []), canonical.relationship],
      });
    }
    this._pickerRemountKey.update((key) => key + 1);
  }

  onPickerCreate(request: { title: string; projectId: string | null }): void {
    const task = this.task();
    const selection = this._selection();
    if (!selection) return;
    // Create-and-link is one op on one entity: the created task's ID is
    // generated up front, biased to sort below this task's so the created task
    // is the canonical holder, and the relationship rides on the created
    // task's add op ("source blocks new" stores as new "blocked by" source).
    const newTaskId = createRelatedTaskId(task.id);
    const canonical = isUserTypeSelection(selection)
      ? getCanonicalTaskRelationship(
          task.id,
          newTaskId,
          selection.type,
          selection.isReversed,
        )
      : getCanonicalTaskRelationship(task.id, newTaskId, selection.type);
    this._taskService.add(request.title, false, {
      id: newTaskId,
      ...(request.projectId ? { projectId: request.projectId } : {}),
      relationships: [canonical.relationship],
    });
    this._pickerRemountKey.update((key) => key + 1);
  }

  openRelatedTask(related: RelatedTask): void {
    this._navigateToTaskService.navigate(related.task.id, false);
  }

  removeRelationship(row: { related: RelatedTask; isStoredHere: boolean }): void {
    // Facts live on the canonical (lower-ID) holder, and the row knows whether
    // this task's list holds the stored copy, so removal is a single op on the
    // end that stores the fact: this task when its list holds the copy, the
    // holder otherwise. Data from before this canonicalization may hold a copy
    // only on the non-holder end — remove it by clicking the row from that
    // end; a click from the holder finds nothing stored and dispatches
    // nothing, rather than mirroring a cleanup write onto the other list.
    if (row.related.typeId !== undefined) {
      this._removeUserTypeRelationship(row);
      return;
    }

    const canonical = getCanonicalTaskRelationship(
      this.task().id,
      row.related.task.id,
      row.related.type as TaskRelationshipType,
    );
    const end = row.isStoredHere
      ? this.task()
      : this._allTasks().find((candidate) => candidate.id === canonical.holderTaskId);
    if (!end) {
      throw new Error(`Task relationship holder not found: ${canonical.holderTaskId}`);
    }
    const storedForm = row.isStoredHere
      ? { targetTaskId: row.related.task.id, type: row.related.type }
      : canonical.relationship;
    const relationships = (end.relationships ?? []).filter(
      (relationship) => !isSameRelationship(relationship, storedForm),
    );
    if (relationships.length !== (end.relationships ?? []).length) {
      this._taskService.update(end.id, { relationships });
    }
  }

  /**
   * A user-managed fact may exist as a copy on either endpoint (a
   * pre-canonicalization build), so both ends' lists are read the way their
   * endpoint sees the fact rather than rebuilt into the holder's form.
   */
  private _removeUserTypeRelationship(row: {
    related: RelatedTask;
    isStoredHere: boolean;
  }): void {
    const task = this.task();
    const types = this.vocabulary.typeByTypeId;
    const typeId = row.related.typeId;
    if (typeId === undefined || !types[typeId]) return;
    const otherId = row.related.task.id;
    const end = row.isStoredHere
      ? task
      : this._getHolderOrThrow(task.id < otherId ? task.id : otherId);
    const targetId = row.isStoredHere ? otherId : task.id;
    const fact = { typeId, isReversed: !!row.related.isReversed };
    const previous = end.relationships ?? [];
    const relationships = previous.filter(
      (relationship) =>
        !isStoredFact(relationship, targetId, fact, types, row.isStoredHere),
    );
    if (relationships.length !== previous.length) {
      this._taskService.update(end.id, { relationships });
    }
  }

  /** The one throw-on-missing-holder edge, shared by both write paths. */
  private _getHolderOrThrow(id: string): Task {
    const holder = this._allTasks().find((candidate) => candidate.id === id);
    if (!holder) {
      throw new Error(`Task relationship holder not found: ${id}`);
    }
    return holder;
  }
}

const isUserTypeSelection = (
  selection: PickerSelection,
): selection is { type: TaskRelationshipTypeEntity; isReversed: boolean } =>
  'isReversed' in selection;

/** User-managed picker options: one per reading of a directed type. */
const buildUserTypeOptions = (
  types: readonly TaskRelationshipTypeEntity[],
): PickerOption[] =>
  types.flatMap((type) =>
    (type.inverseLabel ? [false, true] : [false]).map((isReversed) => ({
      key: `${type.id}:${isReversed ? 'r' : 'f'}`,
      label: {
        text:
          (isReversed && type.inverseLabel ? type.inverseLabel : type.forwardLabel) ?? '',
      } as TaskRelationshipLabel,
      selection: { type, isReversed } as PickerSelection,
    })),
  );
