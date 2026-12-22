import { DestroyRef } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { DateService } from '../../../core/date/date.service';
import { createMockTask } from '../../../root-store/meta/task-shared-meta-reducers/test-utils';
import { TaskArchiveOrchestratorService } from '../task-archive-orchestrator.service';
import { TaskBlockingService } from '../task-blocking.service';
import { TaskSummaryTableComponent } from './task-summary-table.component';

describe('TaskSummaryTableComponent completion', () => {
  const setup = (): {
    fixture: ComponentFixture<TaskSummaryTableComponent>;
    update: jasmine.Spy;
    confirm: jasmine.Spy;
    updated: jasmine.Spy;
  } => {
    const update = jasmine.createSpy('updateEverywhere');
    const confirm = jasmine.createSpy('confirmCompleteAnd');
    TestBed.configureTestingModule({
      providers: [
        { provide: DateService, useValue: { todayStr: () => '2026-12-21' } },
        { provide: MatDialog, useValue: {} },
        {
          provide: TaskArchiveOrchestratorService,
          useValue: { updateEverywhere: update },
        },
        { provide: TaskBlockingService, useValue: { confirmCompleteAnd: confirm } },
      ],
    }).overrideComponent(TaskSummaryTableComponent, {
      set: { template: '', imports: [] },
    });
    const fixture = TestBed.createComponent(TaskSummaryTableComponent);
    const updated = jasmine.createSpy('updated');
    fixture.componentInstance.updated.subscribe(updated);
    return { fixture, update, confirm, updated };
  };

  it('waits for confirmation and scopes the request to the component lifetime', () => {
    const { fixture, update, confirm, updated } = setup();
    fixture.componentInstance.toggleTaskDone(createMockTask({ id: 'a' }));
    expect(update).not.toHaveBeenCalled();
    expect(updated).not.toHaveBeenCalled();
    expect(confirm).toHaveBeenCalledOnceWith(
      'a',
      jasmine.any(Function),
      jasmine.anything(),
    );
    const [, proceed, lifetime] = confirm.calls.mostRecent().args as [
      string,
      () => void,
      DestroyRef,
    ];
    proceed();
    expect(update).toHaveBeenCalledOnceWith('a', { isDone: true });
    expect(updated).toHaveBeenCalledTimes(1);
    fixture.destroy();
    expect(lifetime.destroyed).toBeTrue();
  });

  it('reopens a completed task immediately', () => {
    const { fixture, update, confirm, updated } = setup();
    fixture.componentInstance.toggleTaskDone(createMockTask({ id: 'a', isDone: true }));
    expect(confirm).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledOnceWith('a', { isDone: false });
    expect(updated).toHaveBeenCalledTimes(1);
  });
});
