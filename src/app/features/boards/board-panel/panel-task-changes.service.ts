import { DestroyRef, inject, Injectable, Injector } from '@angular/core';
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

/**
 * Writes what a task needs to match a board panel (`TaskMatchChanges`) with
 * the regular task actions, so their effects and ops are the usual ones.
 */
@Injectable({ providedIn: 'root' })
export class PanelTaskChangesService {
  private readonly _store = inject(Store);
  private readonly _injector = inject(Injector);
  private readonly _dateService = inject(DateService);

  /** A dialog authorizes only the exact set of open cards it was asked about.
   * Cancel the entire move if a concurrent edit changes that set. */
  async applyTaskChanges(
    ids: readonly string[],
    changesFor: (task: TaskCopy) => TaskMatchChanges | null,
    destroyRef: DestroyRef,
  ): Promise<string[]> {
    type Entry = { task: TaskCopy; changes: TaskMatchChanges } | null;
    const read = async (id: string): Promise<Entry> => {
      const task = await firstValueFrom(this._store.select(selectTaskById, { id }));
      const changes = task && changesFor(task);
      return task && changes ? { task, changes } : null;
    };
    const completing = (entry: Entry): boolean =>
      !!entry && !!entry.changes.isDone && !entry.task.isDone;
    const plan = await Promise.all(ids.map(read));
    if (destroyRef.destroyed || plan.some((entry) => !entry)) return [];
    const authorized = new Set(ids.filter((_, i) => completing(plan[i])));
    if (authorized.size) {
      const confirmed = await firstValueFrom(
        this._injector.get(TaskBlockingService).confirmCompleteMany([...authorized]),
      );
      if (!confirmed || destroyRef.destroyed) return [];
      const current = await Promise.all(ids.map(read));
      if (
        current.some((entry, i) => !entry || completing(entry) !== authorized.has(ids[i]))
      )
        return [];
    }
    const moved: string[] = [];
    for (const id of ids) {
      // Moving a parent can change the next card's project and backlog.
      const entry = await read(id);
      if (destroyRef.destroyed) return [];
      if (!entry || completing(entry) !== authorized.has(id)) continue;
      await this._apply(entry.task, entry.changes);
      moved.push(id);
    }
    return moved;
  }

  private async _apply(task: TaskCopy, changes: TaskMatchChanges): Promise<void> {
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
