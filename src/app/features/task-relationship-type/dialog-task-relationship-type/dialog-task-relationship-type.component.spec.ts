import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { DialogTaskRelationshipTypeComponent } from './dialog-task-relationship-type.component';
import { TaskRelationshipType } from '../task-relationship-type.model';
import { T } from '../../../t.const';

const BLOCKS: TaskRelationshipType = {
  id: 'blocks',
  forwardLabel: 'blocks',
  inverseLabel: 'blocked by',
  modified: 0,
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
          types: [BLOCKS],
          isDirectionLocked: false,
          ...data,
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
    component.forwardLabel.set('depends on');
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

    expect(close).toHaveBeenCalledOnceWith({ forwardLabel: 'depends on' });
  });

  it('adds a directed type with both labels', async () => {
    const { fixture, close } = await setup();
    const component = fixture.componentInstance;
    component.onDirectedChange(true);
    component.forwardLabel.set('enables');
    component.inverseLabel.set('enabled by');
    component.onLabelChange();
    fixture.detectChanges();

    fixture.nativeElement.querySelector('.relationship-type-dialog__save').click();

    expect(close).toHaveBeenCalledOnceWith({
      forwardLabel: 'enables',
      inverseLabel: 'enabled by',
    });
  });

  it('blocks a duplicate label before dispatch and shows the error', async () => {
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
    const { fixture } = await setup({ type: BLOCKS, isDirectionLocked: true });
    const component = fixture.componentInstance;

    expect(component.forwardLabel()).toBe('blocks');
    expect(component.inverseLabel()).toBe('blocked by');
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
    component.forwardLabel.set('enables');
    fixture.detectChanges();

    expect(component.errorKey()).toBe(T.F.TASK.RELATED_TASKS.INVERSE_LABEL_REQUIRED);
  });
});
