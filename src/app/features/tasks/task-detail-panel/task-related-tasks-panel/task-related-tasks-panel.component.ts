import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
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
import { Task, TaskRelationship } from '../../task.model';
import { TaskService } from '../../task.service';
import { TaskBlockingService } from '../../task-blocking.service';
import {
  buildTaskRelationshipPickerOptions,
  createRelatedTaskId,
  getCanonicalTaskRelationship,
  getHolderRelationshipReading,
  getOtherEndpointReading,
  getUnlinkableTaskIds,
  isSameRelationship,
  RelatedTask,
  taskRelationshipDedupeKey,
} from '../../task-relationship.util';
import { selectAllTasks } from '../../store/task.selectors';
import { selectRelatedTasks } from '../../store/task-relationship.selectors';
import { selectTaskRelationshipTypeVocabulary } from '../../../task-relationship-type/store/task-relationship-type.reducer';

/** The reading of a copy this task holds, i.e. stored relative to this task. */
const readsInverse = (relationship: TaskRelationship, isDirected: boolean): boolean =>
  getHolderRelationshipReading(relationship, isDirected);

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
  private readonly _taskBlockingService = inject(TaskBlockingService);
  private readonly _navigateToTaskService = inject(NavigateToTaskService);

  readonly task = input.required<Task>();

  readonly T = T;
  // No default pick: the vocabulary no longer seeds a "related to" type, so the
  // first available option (the built-in blocking kind while it is enabled)
  // is selected until the user chooses another.
  readonly selectedTypeKey = signal('');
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

  private readonly _vocabulary = this._store.selectSignal(
    selectTaskRelationshipTypeVocabulary,
  );

  private readonly _typesById = computed(() => this._vocabulary().typeByTypeId);

  readonly options = computed(() =>
    buildTaskRelationshipPickerOptions(this._vocabulary().types, {
      isIncludeBlocking: this._taskBlockingService.isEnabled(),
    }),
  );

  readonly selectedOption = computed(
    () =>
      this.options().find((option) => option.key === this.selectedTypeKey()) ??
      this.options()[0],
  );

  readonly excludedTaskIds = computed(() => {
    const option = this.selectedOption();
    if (!option) return [];
    const type = this._typesById()[option.typeId];
    if (!type) return [];
    return getUnlinkableTaskIds({
      source: this.task(),
      type,
      isReversed: option.isReversed,
      candidates: this._allTasks(),
      types: this._typesById(),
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
      // Whether this task stores a copy of the displayed fact. Matching on the
      // reading from this end (rather than rebuilding the holder's form) also
      // finds a copy a pre-canonicalization build left on the higher-ID end.
      // Stored ids resolve through the vocabulary, so a copy created before its
      // type was merged into a collision winner still counts as this fact.
      const isStoredHere = (task.relationships ?? []).some((relationship) => {
        if (relationship.targetTaskId !== related.task.id) return false;
        const storedType = this._typesById()[relationship.typeId];
        return (
          storedType?.id === related.typeId &&
          readsInverse(relationship, !!storedType.inverseLabel) === related.isReversed
        );
      });
      // The icon marks a different project, like the related rows in task
      // lists: a same-project relation reads plain, no marker by its title.
      const project =
        related.task.projectId && related.task.projectId !== task.projectId
          ? projectsById.get(related.task.projectId)
          : undefined;
      return {
        key: taskRelationshipDedupeKey(
          related.task.id,
          related.typeId,
          related.isReversed,
        ),
        related,
        isStoredHere,
        label: related.label,
        typeId: related.typeId,
        isReversed: related.isReversed,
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

    const option = this.selectedOption();
    if (!option) return;
    const type = this._typesById()[option.typeId];
    if (!type) return;

    const canonical = getCanonicalTaskRelationship(
      this.task().id,
      value.id,
      type,
      option.isReversed,
    );
    const holder = this._allTasks().find(
      (candidate) => candidate.id === canonical.holderTaskId,
    );
    if (!holder) {
      throw new Error(`Task relationship holder not found: ${canonical.holderTaskId}`);
    }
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
    const option = this.selectedOption();
    if (!option) return;
    const type = this._typesById()[option.typeId];
    if (!type) return;
    // Create-and-link is one op on one entity: the created task's ID is
    // generated up front, biased to sort below this task's so the created task
    // is the canonical holder, and the relationship rides on the add op.
    const newTaskId = createRelatedTaskId(task.id);
    const canonical = getCanonicalTaskRelationship(
      task.id,
      newTaskId,
      type,
      option.isReversed,
    );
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

  removeRelationship(row: {
    related: RelatedTask;
    isStoredHere: boolean;
    typeId: string;
    isReversed: boolean;
  }): void {
    // Facts live on the canonical (lower-ID) holder, and the row knows whether
    // this task's list holds the stored copy, so removal is a single op on the
    // end that stores the fact: this task when its list holds the copy, the
    // holder otherwise. Data from before this canonicalization may hold a copy
    // only on the non-holder end — remove it by clicking the row from that
    // end; a click from the holder finds nothing stored and dispatches
    // nothing, rather than mirroring a cleanup write onto the other list.
    const task = this.task();
    const type = this._typesById()[row.typeId];
    if (!type) return;
    const isDirected = !!type.inverseLabel;
    const otherTaskId = row.related.task.id;

    if (row.isStoredHere) {
      const relationships = (task.relationships ?? []).filter((relationship) => {
        if (relationship.targetTaskId !== otherTaskId) return true;
        const storedType = this._typesById()[relationship.typeId];
        if (!storedType) return true;
        return !(
          storedType.id === row.typeId &&
          getHolderRelationshipReading(relationship, isDirected) === row.isReversed
        );
      });
      if (relationships.length !== (task.relationships ?? []).length) {
        this._taskService.update(task.id, { relationships });
      }
      return;
    }

    const holderTaskId = task.id < otherTaskId ? task.id : otherTaskId;
    const holder = this._allTasks().find((candidate) => candidate.id === holderTaskId);
    if (!holder) {
      throw new Error(`Task relationship holder not found: ${holderTaskId}`);
    }
    // The holder's copy points back at this task and reads the fact the other
    // way round.
    const holderIsReversed = getOtherEndpointReading(isDirected, row.isReversed);
    const relationships = (holder.relationships ?? []).filter((relationship) => {
      if (relationship.targetTaskId !== task.id) return true;
      const storedType = this._typesById()[relationship.typeId];
      if (!storedType) return true;
      return !(
        storedType.id === row.typeId &&
        getHolderRelationshipReading(relationship, isDirected) === holderIsReversed
      );
    });
    if (relationships.length !== (holder.relationships ?? []).length) {
      this._taskService.update(holder.id, { relationships });
    }
  }
}
