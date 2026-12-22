import { GlobalConfigService } from '../../../config/global-config.service';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  linkedSignal,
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
import {
  Task,
  TaskRelationship,
  TaskRelationshipType,
  TASK_RELATIONSHIP_TYPES,
} from '../../task.model';
import { TaskService } from '../../task.service';
import {
  createRelatedTaskId,
  getCanonicalTaskRelationship,
  getTaskRelationshipTypeLabelKey,
  getUnlinkableTaskIds,
  isSameRelationship,
  RelatedTask,
  taskRelationshipDedupeKey,
} from '../../task-relationship.util';
import { selectAllTasks } from '../../store/task.selectors';
import { selectRelatedTasks } from '../../store/task-relationship.selectors';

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
  readonly linkableTypes = computed(() =>
    TASK_RELATIONSHIP_TYPES.filter(
      (type) =>
        this._features()?.isBlockedByRelationshipsEnabled !== false ||
        (type !== 'blocks' && type !== 'blocked by'),
    ),
  );
  readonly typeLabelKeyOf = getTaskRelationshipTypeLabelKey;
  readonly selectedType = linkedSignal<
    readonly TaskRelationshipType[],
    TaskRelationshipType
  >({
    source: this.linkableTypes,
    computation: (types, previous) =>
      previous && types.includes(previous.value) ? previous.value : 'related to',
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

  readonly excludedTaskIds = computed(() =>
    getUnlinkableTaskIds({
      source: this.task(),
      type: this.selectedType(),
      candidates: this._allTasks(),
    }),
  );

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
      const relationship: TaskRelationship = {
        targetTaskId: related.task.id,
        type: related.type,
      };
      const isStoredHere = (task.relationships ?? []).some((r) =>
        isSameRelationship(r, relationship),
      );
      // The icon marks a different project, like the related rows in task
      // lists: a same-project relation reads plain, no marker by its title.
      const project =
        related.task.projectId && related.task.projectId !== task.projectId
          ? projectsById.get(related.task.projectId)
          : undefined;
      return {
        key: taskRelationshipDedupeKey(related.task.id, related.type),
        related,
        isStoredHere,
        typeLabelKey: getTaskRelationshipTypeLabelKey(related.type),
        project,
      };
    });
  });

  onTypeChange(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    const type = this.linkableTypes().find((allowed) => allowed === value);
    if (type) {
      this.selectedType.set(type);
    }
  }

  onPickerChange(value: Task | string): void {
    // A typed title that matches nothing is not a relationship yet.
    if (typeof value === 'string') return;

    const canonical = getCanonicalTaskRelationship(
      this.task().id,
      value.id,
      this.selectedType(),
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
    // Create-and-link is one op on one entity: the created task's ID is
    // generated up front, biased to sort below this task's so the created task
    // is the canonical holder, and the relationship rides on the add op
    // ("source blocks new" stores as new "blocked by" source).
    const newTaskId = createRelatedTaskId(task.id);
    const canonical = getCanonicalTaskRelationship(
      task.id,
      newTaskId,
      this.selectedType(),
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

  removeRelationship(row: { related: RelatedTask; isStoredHere: boolean }): void {
    // Facts live on the canonical (lower-ID) holder, and the row knows whether
    // this task's list holds the stored copy, so removal is a single op on the
    // end that stores the fact: this task when its list holds the copy, the
    // holder otherwise. Data from before this canonicalization may hold a copy
    // only on the non-holder end — remove it by clicking the row from that
    // end; a click from the holder finds nothing stored and dispatches
    // nothing, rather than mirroring a cleanup write onto the other list.
    const canonical = getCanonicalTaskRelationship(
      this.task().id,
      row.related.task.id,
      row.related.type,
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
}
