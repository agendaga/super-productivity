import { inject, Injectable } from '@angular/core';
import { Store } from '@ngrx/store';
import { nanoid } from 'nanoid';
import { TaskRelationshipType } from './task-relationship-type.model';
import {
  cleanTaskRelationshipTypeLabel,
  TaskRelationshipTypeDraft,
} from './task-relationship-type.util';
import {
  addTaskRelationshipType,
  deleteTaskRelationshipType,
  updateTaskRelationshipType,
} from './store/task-relationship-type.actions';

/**
 * Writes the relationship type vocabulary. Labels are cleaned here so every
 * path stores the same shape; validation happens in the dialog that collects
 * them (`validateTaskRelationshipTypeDraft`).
 *
 * Ids are stable for the life of a type: renaming only updates labels, so task
 * relationships keep pointing at the same type.
 */
@Injectable({ providedIn: 'root' })
export class TaskRelationshipTypeService {
  private readonly _store = inject(Store);

  addType(draft: TaskRelationshipTypeDraft): string {
    const id = nanoid();
    const taskRelationshipType: TaskRelationshipType = {
      id,
      forwardLabel: cleanTaskRelationshipTypeLabel(draft.forwardLabel),
      modified: Date.now(),
      ...(draft.inverseLabel !== undefined
        ? { inverseLabel: cleanTaskRelationshipTypeLabel(draft.inverseLabel) }
        : {}),
    };
    this._store.dispatch(addTaskRelationshipType({ taskRelationshipType }));
    return id;
  }

  updateType(id: string, draft: TaskRelationshipTypeDraft): void {
    this._store.dispatch(
      updateTaskRelationshipType({
        taskRelationshipType: {
          id,
          changes: {
            forwardLabel: cleanTaskRelationshipTypeLabel(draft.forwardLabel),
            // Explicit `undefined` turns a directed type into a symmetric one
            // when the user is allowed to change direction (type unused).
            inverseLabel:
              draft.inverseLabel !== undefined
                ? cleanTaskRelationshipTypeLabel(draft.inverseLabel)
                : undefined,
            modified: Date.now(),
          },
        },
      }),
    );
  }

  deleteType(id: string): void {
    this._store.dispatch(deleteTaskRelationshipType({ id }));
  }
}
