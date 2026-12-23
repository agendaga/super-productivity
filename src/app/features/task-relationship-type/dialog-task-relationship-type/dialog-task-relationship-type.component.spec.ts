import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { DialogTaskRelationshipTypeComponent } from './dialog-task-relationship-type.component';
import { TaskRelationshipType } from '../task-relationship-type.model';
import { T } from '../../../t.const';

const USER_TYPE: TaskRelationshipType = {
  id: 'depends-on',
  forwardLabel: 'depends on',
  inverseLabel: 'depended on',
  modified: 1,
};

const setup = async (
  data: Partial<{
    type: TaskRelationshipType;
    types: readonly TaskRelationshipType[];
    isDirectionLocked: boolean;
  }> = {},
): Promise<{
  fixture: ComponentFixture<DialogTaskRelationshipTypeComponent>;
  close: jasmine.Spy;
}> => {
  const close = jasmine.createSpy('close');
  await TestBed.configureTestingModule({
    imports: [
      DialogTaskRelationshipTypeComponent,
      NoopAnimationsModule,
      TranslateModule.forRoot(),
    ],
    providers: [
      {
        provide: MAT_DIALOG_DATA,
        useValue: {
          types: [USER_TYPE],
          isDirectionLocked: signal(false),
          ...data,
          ...(data.isDirectionLocked !== undefined
            ? { isDirectionLocked: signal(data.isDirectionLocked) }
            : {}),
        },
      },
      { provide: MatDialogRef, useValue: { close } },
    ],
  }).compileComponents();
  const fixture = TestBed.createComponent(DialogTaskRelationshipTypeComponent);
  fixture.detectChanges();
  return { fixture, close };
};

describe('DialogTaskRelationshipTypeComponent', () => {
  it('adds a symmetric type by default', async () => {
    const { fixture, close } = await setup();
    const component = fixture.componentInstance;
    component.forwardLabel.set('enables');
    component.onLabelChange();
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector('.relationship-type-dialog__inverse'),
    ).toBeNull();
    const save = fixture.nativeElement.querySelector(
      '.relationship-type-dialog__save',
    ) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    save.click();

    expect(close).toHaveBeenCalledOnceWith({ forwardLabel: 'enables' });
  });

  it('adds a directed type with both labels', async () => {
    const { fixture, close } = await setup();
    const component = fixture.componentInstance;
    component.onDirectedChange(true);
    component.forwardLabel.set('requires');
    component.inverseLabel.set('required by');
    component.onLabelChange();
    fixture.detectChanges();

    fixture.nativeElement.querySelector('.relationship-type-dialog__save').click();

    expect(close).toHaveBeenCalledOnceWith({
      forwardLabel: 'requires',
      inverseLabel: 'required by',
    });
  });

  it('rejects the reserved built-in blocking labels', async () => {
    // The blocking kind is not a vocabulary row, so its labels are reserved by
    // the draft rule itself; a type named like it would look gated.
    const { fixture, close } = await setup();
    const component = fixture.componentInstance;
    component.forwardLabel.set('BLOCKED  BY');
    component.onLabelChange();
    fixture.detectChanges();

    const error = fixture.nativeElement.querySelector(
      '.relationship-type-dialog__error',
    ) as HTMLElement;
    expect(error.textContent).toContain('DUPLICATE_LABEL');
    const save = fixture.nativeElement.querySelector(
      '.relationship-type-dialog__save',
    ) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    component.close(true);
    expect(close).not.toHaveBeenCalled();
  });

  it('hides the error until the user edits a label', async () => {
    const { fixture } = await setup();
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector('.relationship-type-dialog__error'),
    ).toBeNull();
  });

  it('starts with the edited type and keeps its direction when it is used', async () => {
    const { fixture } = await setup({ type: USER_TYPE, isDirectionLocked: true });
    const component = fixture.componentInstance;

    expect(component.forwardLabel()).toBe('depends on');
    expect(component.inverseLabel()).toBe('depended on');
    expect(component.isDirected()).toBe(true);
    const directed = fixture.nativeElement.querySelector(
      '.relationship-type-dialog__directed input',
    ) as HTMLInputElement;
    expect(directed.disabled).toBe(true);
    expect(
      fixture.nativeElement.querySelector('.relationship-type-dialog__hint').textContent,
    ).toContain('DIRECTION_LOCKED');
  });

  it('reports a missing inverse label once the type is directed', async () => {
    const { fixture } = await setup();
    const component = fixture.componentInstance;
    component.onDirectedChange(true);
    component.forwardLabel.set('requires');
    fixture.detectChanges();

    expect(component.errorKey()).toBe(T.F.TASK.RELATED_TASKS.INVERSE_LABEL_REQUIRED);
  });

  it('clamps a symmetric draft back when the lock arrives after the toggle', async () => {
    // The lock only disables the checkbox reactively; a direction toggled
    // before usage arrives still sits in the draft. Saving must not change the
    // directionality of a type that became in use meanwhile.
    const { fixture, close } = await setup({ type: USER_TYPE, isDirectionLocked: true });
    const component = fixture.componentInstance;
    component.onDirectedChange(false);
    fixture.detectChanges();

    component.close(true);

    // Renamed forward label saves; the inverse label is kept: still directed.
    expect(close).toHaveBeenCalledOnceWith({
      forwardLabel: 'depends on',
      inverseLabel: 'depended on',
    });
  });

  it('clamps a directed draft back when a symmetric type became in use', async () => {
    const symmetricType: TaskRelationshipType = {
      id: 'related',
      forwardLabel: 'related to',
      modified: 1,
    };
    const { fixture, close } = await setup({
      type: symmetricType,
      isDirectionLocked: true,
    });
    const component = fixture.componentInstance;
    component.onDirectedChange(true);
    component.inverseLabel.set('related from');
    fixture.detectChanges();

    component.close(true);

    expect(close).toHaveBeenCalledOnceWith({ forwardLabel: 'related to' });
  });

  it('still saves an inverse-label rename of a locked directed type', async () => {
    const { fixture, close } = await setup({ type: USER_TYPE, isDirectionLocked: true });
    const component = fixture.componentInstance;
    component.inverseLabel.set('depended upon');
    fixture.detectChanges();

    component.close(true);

    expect(close).toHaveBeenCalledOnceWith({
      forwardLabel: 'depends on',
      inverseLabel: 'depended upon',
    });
  });
});
