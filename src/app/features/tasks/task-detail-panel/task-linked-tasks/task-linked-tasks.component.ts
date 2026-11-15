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
import { combineLatest, from } from 'rxjs';
import { distinctUntilChanged, map, switchMap } from 'rxjs/operators';
import { T } from '../../../../t.const';
import { NavigateToTaskService } from '../../../../core-ui/navigate-to-task/navigate-to-task.service';
import { selectAllProjects } from '../../../project/store/project.selectors';
import { Project } from '../../../project/project.model';
import { SelectTaskComponent } from '../../select-task/select-task.component';
import { Task, TaskRelationship, TaskRelationshipType } from '../../task.model';
import { TaskService } from '../../task.service';
import { TaskArchiveOrchestratorService } from '../../task-archive-orchestrator.service';
import {
  getInverseTaskRelationshipType,
  getUnlinkableTaskIds,
  isSameRelationship,
  LinkedTask,
  withoutMirroredRelationship,
} from '../../task-relationship.util';
import { selectAllTasks } from '../../store/task.selectors';
import { selectLinkedTasks } from '../../store/task-relationship.selectors';

type LinkableRelationshipType = 'related to' | 'blocks' | 'causes';

const LINKABLE_TYPES: readonly LinkableRelationshipType[] = [
  'related to',
  'blocks',
  'causes',
];

const getTypeLabelKey = (type: TaskRelationshipType): string => {
  switch (type) {
    case 'related to':
      return T.F.TASK.LINKED_TASKS.TYPE_RELATED_TO;
    case 'blocks':
      return T.F.TASK.LINKED_TASKS.TYPE_BLOCKS;
    case 'blocked by':
      return T.F.TASK.LINKED_TASKS.TYPE_BLOCKED_BY;
    case 'causes':
      return T.F.TASK.LINKED_TASKS.TYPE_CAUSES;
    case 'caused by':
      return T.F.TASK.LINKED_TASKS.TYPE_CAUSED_BY;
    default: {
      const unreachable: never = type;
      return unreachable;
    }
  }
};

@Component({
  selector: 'task-linked-tasks',
  templateUrl: './task-linked-tasks.component.html',
  styleUrl: './task-linked-tasks.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe, MatButton, MatIconButton, MatIcon, SelectTaskComponent],
})
export class TaskLinkedTasksComponent {
  private readonly _store = inject(Store);
  private readonly _taskService = inject(TaskService);
  private readonly _archiveOrchestrator = inject(TaskArchiveOrchestratorService);
  private readonly _navigateToTaskService = inject(NavigateToTaskService);

  readonly task = input.required<Task>();

  readonly T = T;
  readonly linkableTypes = LINKABLE_TYPES;
  readonly typeLabelKeyOf = getTypeLabelKey;
  readonly selectedType = signal<LinkableRelationshipType>('related to');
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

  // Archived tasks are not in the active state, but their relationships still
  // count, so they are loaded for the task in view.
  private readonly _archivedTasks = toSignal(
    toObservable(this.task).pipe(
      map((task) => task.id),
      distinctUntilChanged(),
      switchMap(() => from(this._archiveOrchestrator.getArchivedTasks())),
    ),
    { initialValue: [] as Task[] },
  );

  private readonly _linkedTasks = toSignal(
    combineLatest([
      toObservable(this.task).pipe(
        map((task) => task.id),
        distinctUntilChanged(),
      ),
      toObservable(this._archivedTasks),
    ]).pipe(
      switchMap(([taskId, archivedTasks]) =>
        this._store.select(selectLinkedTasks, { taskId, archivedTasks }),
      ),
    ),
    { initialValue: [] as LinkedTask[] },
  );

  readonly rows = computed(() => {
    const task = this.task();
    const archivedIds = new Set(this._archivedTasks().map((t) => t.id));
    const projectsById = new Map(this._projects().map((p) => [p.id, p]));
    return this._linkedTasks().map((link) => {
      const isArchived = archivedIds.has(link.task.id);
      const linkRelationship: TaskRelationship = {
        targetTaskId: link.task.id,
        type: link.type,
      };
      const isStoredHere = (task.relationships ?? []).some((r) =>
        isSameRelationship(r, linkRelationship),
      );
      return {
        key: `${link.task.id}\n${link.type}`,
        link,
        isArchived,
        isStoredHere,
        canRemove: isStoredHere || !isArchived,
        typeLabelKey: getTypeLabelKey(link.type),
        projectTitle: link.task.projectId
          ? projectsById.get(link.task.projectId)?.title
          : undefined,
      };
    });
  });

  onTypeChange(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    const type = LINKABLE_TYPES.find((allowed) => allowed === value);
    if (type) {
      this.selectedType.set(type);
    }
  }

  onPickerChange(value: Task | string): void {
    // A typed title that matches nothing is not a link yet.
    if (typeof value === 'string') return;

    const task = this.task();
    this._taskService.update(task.id, {
      relationships: [
        ...(task.relationships ?? []),
        { targetTaskId: value.id, type: this.selectedType() },
      ],
    });
    this._pickerRemountKey.update((key) => key + 1);
  }

  onPickerCreate(request: { title: string; projectId: string | null }): void {
    const task = this.task();
    // One addTask op: the new task stores the link with the inverse label.
    this._taskService.add(request.title, false, {
      ...(request.projectId ? { projectId: request.projectId } : {}),
      relationships: [
        {
          targetTaskId: task.id,
          type: getInverseTaskRelationshipType(this.selectedType()),
        },
      ],
    });
    this._pickerRemountKey.update((key) => key + 1);
  }

  openLinkedTask(row: { link: LinkedTask; isArchived: boolean }): void {
    this._navigateToTaskService.navigate(row.link.task.id, row.isArchived);
  }

  removeLink(row: { link: LinkedTask; isStoredHere: boolean }): void {
    const task = this.task();
    const { link } = row;
    if (row.isStoredHere) {
      this._taskService.update(task.id, {
        relationships: (task.relationships ?? []).filter(
          (r) =>
            !isSameRelationship(r, {
              targetTaskId: link.task.id,
              type: link.type,
            }),
        ),
      });
      return;
    }
    // Stored on the other task: remove it there, read with the inverse label.
    this._taskService.update(link.task.id, {
      relationships: withoutMirroredRelationship(
        link.task.relationships,
        task.id,
        link.type,
      ),
    });
  }
}
