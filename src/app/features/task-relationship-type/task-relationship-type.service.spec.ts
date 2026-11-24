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
        createdAt: jasmine.any(Number),
      }),
    );
    expect(action.taskRelationshipType.createdAt).toBe(
      action.taskRelationshipType.modified,
    );
    expect('inverseLabel' in action.taskRelationshipType).toBe(false);
  });

  it('adds a directed type with both labels', () => {
    service.addType({ forwardLabel: ' enables ', inverseLabel: ' enabled  by ' });

    const entity = dispatch.calls.mostRecent().args[0].taskRelationshipType;
    expect(entity.forwardLabel).toBe('enables');
    expect(entity.inverseLabel).toBe('enabled by');
  });

  it('renames without touching the id or creation stamp, and sends the complete definition', () => {
    service.updateType(
      {
        id: 'blocks',
        forwardLabel: 'blocks',
        inverseLabel: 'blocked by',
        modified: 1,
        createdAt: 42,
      },
      { forwardLabel: ' requires ', inverseLabel: ' required by ' },
    );

    expect(dispatch).toHaveBeenCalledTimes(1);
    const action = dispatch.calls.mostRecent().args[0];
    expect(action.type).toBe(updateTaskRelationshipType.type);
    expect(action.taskRelationshipType).toEqual({
      id: 'blocks',
      forwardLabel: 'requires',
      inverseLabel: 'required by',
      createdAt: 42,
      modified: jasmine.any(Number),
    });
  });

  it('omits a creation stamp the stored record does not have', () => {
    service.updateType(
      { id: 'blocks', forwardLabel: 'blocks', modified: 1 },
      { forwardLabel: 'blocks' },
    );

    const entity = dispatch.calls.mostRecent().args[0].taskRelationshipType;
    expect('createdAt' in entity).toBe(false);
  });

  it('turns a directed type symmetric by omitting the inverse label', () => {
    service.updateType(
      { id: 'blocks', forwardLabel: 'blocks', inverseLabel: 'blocked by', modified: 1 },
      { forwardLabel: 'blocks' },
    );

    const entity = dispatch.calls.mostRecent().args[0].taskRelationshipType;
    expect('inverseLabel' in entity).toBe(false);
    expect(entity.forwardLabel).toBe('blocks');
  });

  it('deletes by id', () => {
    service.deleteType('blocks');

    expect(dispatch).toHaveBeenCalledOnceWith(
      deleteTaskRelationshipType({ id: 'blocks' }),
    );
  });

  it('deletes the rest of a merged label group with the winner', () => {
    service.deleteType('blocks', ['merged-a', 'merged-b']);

    expect(dispatch).toHaveBeenCalledOnceWith(
      deleteTaskRelationshipType({
        id: 'blocks',
        additionalIds: ['merged-a', 'merged-b'],
      }),
    );
  });
});
