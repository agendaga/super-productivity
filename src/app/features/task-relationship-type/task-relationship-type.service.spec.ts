import { TestBed } from '@angular/core/testing';
import { Store } from '@ngrx/store';
import { TaskRelationshipTypeService } from './task-relationship-type.service';
import {
  addTaskRelationshipType,
  deleteTaskRelationshipType,
  updateTaskRelationshipType,
} from './store/task-relationship-type.actions';

describe('TaskRelationshipTypeService', () => {
  let service: TaskRelationshipTypeService;
  let dispatch: jasmine.Spy;

  beforeEach(() => {
    dispatch = jasmine.createSpy('dispatch');
    TestBed.configureTestingModule({
      providers: [{ provide: Store, useValue: { dispatch } }],
    });
    service = TestBed.inject(TaskRelationshipTypeService);
  });

  it('adds a symmetric type with a stable id and cleaned label', () => {
    const id = service.addType({ forwardLabel: '  depends   on ' });

    expect(id).toBeTruthy();
    expect(dispatch).toHaveBeenCalledTimes(1);
    const action = dispatch.calls.mostRecent().args[0];
    expect(action.type).toBe(addTaskRelationshipType.type);
    expect(action.taskRelationshipType).toEqual(
      jasmine.objectContaining({
        id,
        forwardLabel: 'depends on',
        modified: jasmine.any(Number),
      }),
    );
    expect('inverseLabel' in action.taskRelationshipType).toBe(false);
  });

  it('adds a directed type with both labels', () => {
    service.addType({ forwardLabel: ' enables ', inverseLabel: ' enabled  by ' });

    const entity = dispatch.calls.mostRecent().args[0].taskRelationshipType;
    expect(entity.forwardLabel).toBe('enables');
    expect(entity.inverseLabel).toBe('enabled by');
  });

  it('renames without touching the id', () => {
    service.updateType('blocks', {
      forwardLabel: ' requires ',
      inverseLabel: ' required by ',
    });

    expect(dispatch).toHaveBeenCalledTimes(1);
    const action = dispatch.calls.mostRecent().args[0];
    expect(action.type).toBe(updateTaskRelationshipType.type);
    expect(action.taskRelationshipType).toEqual(
      jasmine.objectContaining({
        id: 'blocks',
        changes: jasmine.objectContaining({
          forwardLabel: 'requires',
          inverseLabel: 'required by',
        }),
      }),
    );
  });

  it('turns a directed type symmetric by clearing the inverse label', () => {
    service.updateType('blocks', { forwardLabel: 'blocks' });

    const changes = dispatch.calls.mostRecent().args[0].taskRelationshipType.changes;
    expect('inverseLabel' in changes).toBe(true);
    expect(changes.inverseLabel).toBeUndefined();
  });

  it('deletes by id', () => {
    service.deleteType('blocks');

    expect(dispatch).toHaveBeenCalledOnceWith(
      deleteTaskRelationshipType({ id: 'blocks' }),
    );
  });
});
