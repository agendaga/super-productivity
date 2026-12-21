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
import { Task } from '../../task.model';
import { TaskService } from '../../task.service';
import { TaskBlockingService } from '../../task-blocking.service';
import {
  buildTaskRelationshipPickerOptions,
  createRelatedTaskId,
  getCanonicalTaskRelationship,
  getUnlinkableTaskIds,
  holdsFact,
  isSameRelationship,
  isStoredFact,
  RelatedTask,
  taskRelationshipDedupeKey,
} from '../../task-relationship.util';
import { selectAllTasks } from '../../store/task.selectors';
import { selectRelatedTasks } from '../../store/task-relationship.selectors';
import { selectTaskRelationshipTypeVocabulary } from '../../../task-relationship-type/store/task-relationship-type.reducer';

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

  private readonly _selection = computed(() => {
    const option = this.selectedOption();
    const type = option && this._typesById()[option.typeId];
    return type && { type, isReversed: option.isReversed };
  });

  readonly excludedTaskIds = computed(() => {
    const selection = this._selection();
    if (!selection) return [];
    return getUnlinkableTaskIds({
      source: this.task(),
      ...selection,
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
      // Whether this task stores a copy of the displayed fact, read from this
      // end's perspective (`holdsFact`). Matching on the reading from this end
      // (rather than rebuilding the holder's form) also finds a copy a
      // pre-canonicalization build left on the higher-ID end. Stored ids
      // resolve through the vocabulary, so a copy created before its type was
      // merged into a collision winner still counts as this fact.
      const isStoredHere = holdsFact(
        task.relationships,
        related.task.id,
        related,
        this._typesById(),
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

    const selection = this._selection();
    if (!selection) return;

    const canonical = getCanonicalTaskRelationship(
      this.task().id,
      value.id,
      selection.type,
      selection.isReversed,
    );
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
    // is the canonical holder, and the relationship rides on the add op.
    const newTaskId = createRelatedTaskId(task.id);
    const canonical = getCanonicalTaskRelationship(
      task.id,
      newTaskId,
      selection.type,
      selection.isReversed,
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

  /** The one throw-on-missing-holder edge, shared by both write paths. */
  private _getHolderOrThrow(id: string): Task {
    const holder = this._allTasks().find((candidate) => candidate.id === id);
    if (!holder) {
      throw new Error(`Task relationship holder not found: ${id}`);
    }
    return holder;
  }

  removeRelationship(row: {
    related: RelatedTask;
    isStoredHere: boolean;
    typeId: string;
    isReversed: boolean;
  }): void {
    // Prefer a local copy, including legacy links on the higher-id end.
    // Otherwise check the canonical holder, reading its copy in reverse.
    const task = this.task();
    const types = this._typesById();
    if (!types[row.typeId]) return;
    const otherId = row.related.task.id;
    const holder = row.isStoredHere
      ? task
      : this._getHolderOrThrow(task.id < otherId ? task.id : otherId);
    const targetId = row.isStoredHere ? otherId : task.id;
    const previous = holder.relationships ?? [];
    const relationships = previous.filter(
      (relationship) =>
        !isStoredFact(relationship, targetId, row, types, row.isStoredHere),
    );
    if (relationships.length !== previous.length) {
      this._taskService.update(holder.id, { relationships });
    }
  }
}
