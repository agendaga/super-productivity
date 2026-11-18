import { TestBed } from '@angular/core/testing';
import { createMockTask } from '../../root-store/meta/task-shared-meta-reducers/test-utils';
import { TaskService } from './task.service';
import { RelatedTasksSectionService } from './related-tasks-section.service';

describe('RelatedTasksSectionService', () => {
  let service: RelatedTasksSectionService;
  let selectedTaskId: string | null;
  let setSelectedId: jasmine.Spy;

  beforeEach(() => {
    selectedTaskId = 'another-task';
    setSelectedId = jasmine.createSpy('setSelectedId');
    TestBed.configureTestingModule({
      providers: [
        {
          provide: TaskService,
          useValue: { selectedTaskId: () => selectedTaskId, setSelectedId },
        },
      ],
    });
    service = TestBed.inject(RelatedTasksSectionService);
  });

  it('requests the section and selects a task that is not selected yet', () => {
    service.openFor(createMockTask({ id: 'a' }));

    expect(service.request()?.taskId).toBe('a');
    expect(setSelectedId).toHaveBeenCalledOnceWith('a');
  });

  it('does not re-select an already selected task, as that closes the panel', () => {
    selectedTaskId = 'a';

    service.openFor(createMockTask({ id: 'a' }));

    expect(service.request()?.taskId).toBe('a');
    expect(setSelectedId).not.toHaveBeenCalled();
  });

  it('does nothing for a subtask, where relationship UI is hidden', () => {
    service.openFor(createMockTask({ id: 'a', parentId: 'parent' }));

    expect(service.request()).toBeNull();
    expect(setSelectedId).not.toHaveBeenCalled();
  });

  it('consumes the request it issued for that task only', () => {
    service.openFor(createMockTask({ id: 'a' }));

    expect(service.consume('other')).toBeFalse();
    expect(service.consume('a')).toBeTrue();
    expect(service.request()).toBeNull();
  });
});
