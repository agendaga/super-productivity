import { inject, Injectable, Injector } from '@angular/core';
import { Store } from '@ngrx/store';
import { firstValueFrom } from 'rxjs';
import { TaskCopy } from '../../tasks/task.model';
import { TaskMatchChanges } from '../../tasks/task-criteria/task-criteria.model';
import {
  selectTaskById,
  selectTaskByIdWithSubTaskData,
} from '../../tasks/store/task.selectors';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import {
  moveProjectTaskToBacklogListAuto,
  moveProjectTaskToRegularListAuto,
} from '../../project/store/project.actions';
import { unique } from '../../../util/unique';
import { TaskBulkActionService } from '../../tasks/task-bulk-action.service';
import { TaskBlockingService } from '../../tasks/task-blocking.service';
import { getCalendarDateForDueDay } from '../boards.util';
import { dateStrToUtcDate } from '../../../util/date-str-to-utc-date';
import { getDeadlineAutoPlanFields } from '../../tasks/util/get-deadline-auto-plan-fields';
import { DateService } from '../../../core/date/date.service';

/** Options for `applyTaskChanges`. */
export interface ApplyTaskChangesOptions {
  /**
   * Skips the blocked-task confirmation: the caller asked once for the
   * whole batch up front (`confirmCompleteMany`), so applying must not
   * ask again per task.
   */
  skipCompletionGate?: boolean;
}

/**
 * Writes what a task needs to match a board panel (`TaskMatchChanges`) with
 * the regular task actions, so their effects and ops are the usual ones.
 */
@Injectable({ providedIn: 'root' })
export class PanelTaskChangesService {
  private readonly _store = inject(Store);
  private readonly _injector = inject(Injector);
  private readonly _dateService = inject(DateService);

  /**
   * Applies the per-task part, in the order the changes depend on: project
   * (moves the parent with its subtasks) → backlog (on the parent) → one
   * `updateTask` for tags, done and priority → unschedule. Dates follow in
   * `applyDateChanges`.
   *
   * Resolves `false` without applying anything when the changes would complete
   * the task and the blocked-task gate is declined: the drop must leave both
   * the task and the board untouched for it.
   */
  async applyTaskChanges(
    task: TaskCopy,
    changes: TaskMatchChanges,
    { skipCompletionGate = false }: ApplyTaskChangesOptions = {},
  ): Promise<boolean> {
    if (changes.isDone && !task.isDone && !skipCompletionGate) {
      const isConfirmed = await firstValueFrom(
        this._injector.get(TaskBlockingService).confirmCompleteMany([task.id]),
      );
      if (!isConfirmed) return false;
    }
    if (changes.projectId) {
      const taskWithSubTasks = await firstValueFrom(
        this._store.select(selectTaskByIdWithSubTaskData, {
          id: task.parentId || task.id,
        }),
      );
      if (taskWithSubTasks) {
        this._store.dispatch(
          TaskSharedActions.moveToOtherProject({
            task: taskWithSubTasks,
            targetProjectId: changes.projectId,
          }),
        );
      }
    }
    const projectId = changes.projectId ?? task.projectId;
    if (changes.backlog && projectId) {
      const taskId = task.parentId || task.id;
      this._store.dispatch(
        changes.backlog === 'moveIn'
          ? moveProjectTaskToBacklogListAuto({ taskId, projectId })
          : moveProjectTaskToRegularListAuto({ taskId, projectId, isMoveToTop: false }),
      );
    }
    const updates: Partial<TaskCopy> = {
      // Not TaskService.updateTags: a column is the state of this copy (e.g.
      // "In Progress"), so the move makes no offer to the repeat series.
      ...(changes.tagIds ? { tagIds: unique(changes.tagIds) } : {}),
      ...(changes.isDone !== undefined ? { isDone: changes.isDone } : {}),
      // `null` clears it; `undefined` would be dropped from the synced op (#9776).
      ...(changes.priority !== undefined ? { priority: changes.priority } : {}),
    };
    if (Object.keys(updates).length > 0) {
      this._store.dispatch(
        TaskSharedActions.updateTask({ task: { id: task.id, changes: updates } }),
      );
    }
    if (changes.isUnschedule) {
      this._store.dispatch(
        TaskSharedActions.unscheduleTask({
          id: task.id,
          isSkipToast: true,
          isIndirectDateChange: true,
        }),
      );
    }
    return true;
  }

  /**
   * The completion gate for a whole multi-task move: one confirmation naming
   * every blocker across `taskIds`, asked before anything is applied so a
   * decline leaves the whole batch untouched. `applyTaskChanges` then runs
   * with `skipCompletionGate`, so the move cannot ask again per card.
   */
  async confirmCompleteMany(taskIds: readonly string[]): Promise<boolean> {
    return firstValueFrom(
      this._injector.get(TaskBlockingService).confirmCompleteMany(taskIds),
    );
  }

  /**
   * Plans tasks for the day and sets the deadline the panel's rules ask for.
   * Re-reads each task first (`changesFor` on the fresh task): earlier changes
   * may have moved it. A planned day is the logical day; `scheduleFor` finds
   * the calendar date for a timed task, so don't shift the day here (#12616).
   * The deadline goes last: its auto-plan into Today then sees the planned date.
   */
  async applyDateChanges(
    taskIds: readonly string[],
    changesFor: (task: TaskCopy) => TaskMatchChanges | null,
  ): Promise<void> {
    const tasksByDay = new Map<string, TaskCopy[]>();
    const deadlineChanges: [TaskCopy, TaskMatchChanges][] = [];
    for (const id of taskIds) {
      const task = await firstValueFrom(this._store.select(selectTaskById, { id }));
      const changes = task && changesFor(task);
      if (!task || !changes) continue;
      if (changes.scheduleDay) {
        const day = changes.scheduleDay;
        tasksByDay.set(day, [...(tasksByDay.get(day) ?? []), task]);
      }
      if (changes.deadlineDay || changes.isRemoveDeadline) {
        deadlineChanges.push([task, changes]);
      }
    }
    for (const [day, tasks] of tasksByDay) {
      // Looked up on use, not injected eagerly.
      await this._injector
        .get(TaskBulkActionService)
        .scheduleFor(
          { date: dateStrToUtcDate(day), time: null, remindOption: null },
          tasks,
          true,
        );
    }
    for (const [task, changes] of deadlineChanges) {
      this._store.dispatch(
        changes.deadlineDay
          ? TaskSharedActions.setDeadline({
              taskId: task.id,
              deadlineDay: changes.deadlineDay,
              isSkipSnack: true,
              isIndirectDateChange: true,
              ...getDeadlineAutoPlanFields(this._dateService, changes.deadlineDay),
            })
          : TaskSharedActions.removeDeadline({
              taskId: task.id,
              isSkipSnack: true,
              isIndirectDateChange: true,
            }),
      );
    }
  }
}
