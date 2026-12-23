import { Injector } from '@angular/core';
import { of } from 'rxjs';
import { ArchiveDbAdapter } from '../../../core/persistence/archive-db-adapter.service';
import { OperationCaptureService } from '../../capture/operation-capture.service';
import { TestBed } from '@angular/core/testing';
import { Store } from '@ngrx/store';
import { BackupService } from '../backup.service';
import { StateSnapshotService } from '../state-snapshot.service';
import { AppDataComplete } from '../../model/model-config';
import { createValidAppData } from '../../validation/state-validity-test-utils';
import { TaskRelationshipType } from '../../../features/task-relationship-type/task-relationship-type.model';
import { TaskRelationship } from '../../../features/tasks/task.model';
import { createMockTask } from '../../../root-store/meta/task-shared-meta-reducers/test-utils';
export const relationshipFixture = (
  relationship: TaskRelationship,
  type?: TaskRelationshipType,
): AppDataComplete => {
  const base = createValidAppData();
  return {
    ...base,
    task: {
      ids: ['task_a', 'task_b'],
      entities: {
        task_a: createMockTask({
          id: 'task_a',
          title: 'A',
          projectId: 'INBOX',
          tagIds: [],
          relationships: [relationship],
        }),
        task_b: createMockTask({
          id: 'task_b',
          title: 'B',
          projectId: 'INBOX',
          tagIds: [],
        }),
      },
      currentTaskId: null,
      selectedTaskId: null,
      lastCurrentTaskId: null,
      isDataLoaded: true,
    },
    project: {
      ...base.project,
      entities: {
        INBOX: {
          ...base.project.entities['INBOX']!,
          taskIds: ['task_a', 'task_b'],
        },
      },
    },
    taskRelationshipType: type
      ? { ids: [type.id], entities: { [type.id]: type } }
      : { ids: [], entities: {} },
  };
};

export const exportFixture = async (
  state: AppDataComplete,
): ReturnType<BackupService['loadCompleteBackup']> => {
  const root = structuredClone({ ...state, tasks: state.task, projects: state.project });
  const injector = Injector.create({
    parent: TestBed.inject(Injector),
    providers: [
      BackupService,
      StateSnapshotService,
      {
        provide: Store,
        useValue: { select: (selector: (root: object) => unknown) => of(selector(root)) },
      },
      {
        provide: ArchiveDbAdapter,
        useValue: {
          loadArchiveYoung: () => state.archiveYoung,
          loadArchiveOld: () => state.archiveOld,
        },
      },
      { provide: OperationCaptureService, useValue: {} },
    ],
  });
  try {
    return await injector.get(BackupService).loadCompleteBackup(true);
  } finally {
    injector.destroy();
  }
};
