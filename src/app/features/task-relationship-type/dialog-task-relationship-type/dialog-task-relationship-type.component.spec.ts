import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { DialogTaskRelationshipTypeComponent } from './dialog-task-relationship-type.component';
import { TaskRelationshipType } from '../task-relationship-type.model';
import { BLOCKING_TASK_RELATIONSHIP_TYPE } from '../task-relationship-type.const';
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
          types: [BLOCKING_TASK_RELATIONSHIP_TYPE, USER_TYPE],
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

  it('rejects a label the built-in blocking kind already uses', async () => {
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
});
