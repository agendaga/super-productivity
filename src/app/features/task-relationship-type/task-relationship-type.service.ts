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
 * relationships keep pointing at the same type. An edit replaces the complete
 * definition, which keeps a concurrent-edit winner complete instead of a mix of
 * both sides' fields.
 */
@Injectable({ providedIn: 'root' })
export class TaskRelationshipTypeService {
  private readonly _store = inject(Store);

  addType(draft: TaskRelationshipTypeDraft): string {
    const id = nanoid();
    const now = Date.now();
    const taskRelationshipType: TaskRelationshipType = {
      id,
      forwardLabel: cleanTaskRelationshipTypeLabel(draft.forwardLabel),
      modified: now,
      // The collision-winner key. Stored once and carried through every edit;
      // `modified` cannot serve here because the LWW path re-stamps it locally.
      createdAt: now,
      ...(draft.inverseLabel !== undefined
        ? { inverseLabel: cleanTaskRelationshipTypeLabel(draft.inverseLabel) }
        : {}),
    };
    this._store.dispatch(addTaskRelationshipType({ taskRelationshipType }));
    return id;
  }

  updateType(type: TaskRelationshipType, draft: TaskRelationshipTypeDraft): void {
    this._store.dispatch(
      updateTaskRelationshipType({
        taskRelationshipType: {
          id: type.id,
          forwardLabel: cleanTaskRelationshipTypeLabel(draft.forwardLabel),
          // An absent inverse label is the definition of a symmetric type. It
          // must be absent from the full record so `setOne` clears the old one.
          ...(draft.inverseLabel !== undefined
            ? { inverseLabel: cleanTaskRelationshipTypeLabel(draft.inverseLabel) }
            : {}),
          // Carried over unchanged: renaming must not change the identity a
          // label collision is resolved by.
          ...(type.createdAt !== undefined ? { createdAt: type.createdAt } : {}),
          modified: Date.now(),
        },
      }),
    );
  }

  /**
   * `additionalIds` are the rest of the type's label-collision group. The
   * settings list shows only the group winner, so the delete must take the
   * merged records too; otherwise one would reappear when the winner is gone.
   */
  deleteType(id: string, additionalIds: readonly string[] = []): void {
    this._store.dispatch(
      deleteTaskRelationshipType({
        id,
        ...(additionalIds.length > 0 ? { additionalIds } : {}),
      }),
    );
  }
}
