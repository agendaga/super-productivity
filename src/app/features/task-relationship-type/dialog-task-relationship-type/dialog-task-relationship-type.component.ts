import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
  Signal,
} from '@angular/core';
import {
  MAT_DIALOG_DATA,
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
} from '@angular/material/dialog';
import { MatButton } from '@angular/material/button';
import { MatCheckbox } from '@angular/material/checkbox';
import { MatFormField, MatLabel } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { FormsModule } from '@angular/forms';
import { TranslatePipe } from '@ngx-translate/core';
import { T } from '../../../t.const';
import { TaskRelationshipType } from '../task-relationship-type.model';
import {
  TaskRelationshipTypeDraft,
  validateTaskRelationshipTypeDraft,
} from '../task-relationship-type.util';

export interface TaskRelationshipTypeDialogData {
  /** Absent when adding. */
  type?: TaskRelationshipType;
  /**
   * The validation vocabulary: the built-in kind plus every stored user
   * record, winners and hidden collision losers alike. A hidden loser's label
   * must still reject a draft — adopting it would join that group as its
   * newest record and flip the winner.
   */
  types: readonly TaskRelationshipType[];
  /**
   * Set while a relationship uses the type: symmetry cannot change any more.
   * A signal so a relationship that syncs in while the dialog is open locks
   * the direction live instead of at open time.
   */
  isDirectionLocked: Signal<boolean>;
}

@Component({
  selector: 'dialog-task-relationship-type',
  templateUrl: './dialog-task-relationship-type.component.html',
  styleUrl: './dialog-task-relationship-type.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    TranslatePipe,
    MatDialogTitle,
    MatDialogContent,
    MatDialogActions,
    MatFormField,
    MatLabel,
    MatInput,
    MatCheckbox,
    MatButton,
    FormsModule,
  ],
})
export class DialogTaskRelationshipTypeComponent {
  private readonly _matDialogRef =
    inject<MatDialogRef<DialogTaskRelationshipTypeComponent>>(MatDialogRef);
  readonly data = inject<TaskRelationshipTypeDialogData>(MAT_DIALOG_DATA);

  readonly T = T;

  readonly forwardLabel = signal(this.data.type?.forwardLabel ?? '');
  readonly inverseLabel = signal(this.data.type?.inverseLabel ?? '');
  readonly isDirected = signal(!!this.data.type?.inverseLabel);
  readonly isDirectionLocked = computed(() => this.data.isDirectionLocked());

  private readonly _isTouched = signal(false);

  private readonly _draft = computed<TaskRelationshipTypeDraft>(() => ({
    forwardLabel: this.forwardLabel(),
    ...(this.isDirected() ? { inverseLabel: this.inverseLabel() } : {}),
  }));

  /** Translation key of the first problem, or null when the draft is valid. */
  readonly errorKey = computed(() =>
    validateTaskRelationshipTypeDraft(this._draft(), this.data.types, this.data.type?.id),
  );

  /** The error is only surfaced after the user has edited a field. */
  readonly visibleErrorKey = computed(() => (this._isTouched() ? this.errorKey() : null));

  onLabelChange(): void {
    this._isTouched.set(true);
  }

  onDirectedChange(isDirected: boolean): void {
    this.isDirected.set(isDirected);
    this._isTouched.set(true);
  }

  close(isSave: boolean): void {
    if (!isSave) {
      this._matDialogRef.close(undefined);
      return;
    }
    if (this.errorKey()) return;
    let draft = this._draft();
    // The direction lock is reactive, but a direction toggled just before a
    // relationship syncs in leaves a stale draft behind. A type in use cannot
    // change directionality any more: clamp the saved draft to the stored
    // shape, so a rename still saves while the direction change is refused.
    if (this.data.type && this.isDirectionLocked()) {
      const wasDirected = !!this.data.type.inverseLabel;
      if (wasDirected && draft.inverseLabel === undefined) {
        draft = { ...draft, inverseLabel: this.data.type.inverseLabel };
      } else if (!wasDirected && draft.inverseLabel !== undefined) {
        draft = { forwardLabel: draft.forwardLabel };
      }
    }
    this._matDialogRef.close({
      forwardLabel: draft.forwardLabel,
      ...(draft.inverseLabel !== undefined ? { inverseLabel: draft.inverseLabel } : {}),
    });
  }
}
