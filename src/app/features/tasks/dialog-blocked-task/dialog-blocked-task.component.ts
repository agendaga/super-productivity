import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import {
  MAT_DIALOG_DATA,
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
} from '@angular/material/dialog';
import { MatButton } from '@angular/material/button';
import { TranslatePipe } from '@ngx-translate/core';
import { T } from '../../../t.const';

export interface DialogBlockedTaskData {
  /** Titles of the unfinished tasks that block the completion. */
  blockers: readonly string[];
}

/**
 * Confirmation shown before completing a task another task blocks. The blocker
 * titles are interpolated as text, never as HTML: they are user content.
 */
@Component({
  selector: 'dialog-blocked-task',
  templateUrl: './dialog-blocked-task.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatDialogTitle,
    MatDialogContent,
    MatDialogActions,
    MatButton,
    TranslatePipe,
  ],
})
export class DialogBlockedTaskComponent {
  private readonly _matDialogRef =
    inject<MatDialogRef<DialogBlockedTaskComponent, boolean>>(MatDialogRef);

  readonly data = inject<DialogBlockedTaskData>(MAT_DIALOG_DATA);
  readonly T = T;

  close(isConfirmed: boolean): void {
    this._matDialogRef.close(isConfirmed);
  }
}
