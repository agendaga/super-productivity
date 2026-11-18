import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { Project } from '../../project/project.model';
import { RelatedTasksSectionService } from '../related-tasks-section.service';
import { TaskRelationshipDisplayService } from '../task-relationship-display.service';
import { TaskRelationshipProjectIconComponent } from '../task-relationship-project-icon/task-relationship-project-icon.component';
import { TaskService } from '../task.service';
import { TaskRelationshipType } from '../task.model';
import { getTaskRelationshipTypeLabelKey, RelatedTask } from '../task-relationship.util';

interface RelatedTaskRow {
  task: RelatedTask['task'];
  types: TaskRelationshipType[];
  project?: Project;
}

@Component({
  selector: 'task-related-tasks',
  templateUrl: './task-related-tasks.component.html',
  styleUrl: './task-related-tasks.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TaskRelationshipProjectIconComponent, TranslatePipe],
})
export class TaskRelatedTasksComponent {
  private readonly _relationshipDisplay = inject(TaskRelationshipDisplayService);
  private readonly _relatedTasksSection = inject(RelatedTasksSectionService);
  private readonly _taskService = inject(TaskService);

  readonly taskId = input.required<string>();
  readonly projectId = input.required<string>();

  readonly rows = computed(() => {
    const relatedTasks = this._relationshipDisplay.relatedTasksForTask(this.taskId())();
    const projectsById = new Map(
      this._relationshipDisplay.projects().map((project) => [project.id, project]),
    );
    const grouped = new Map<string, RelatedTaskRow>();

    for (const related of relatedTasks) {
      let row = grouped.get(related.task.id);
      if (!row) {
        const project =
          related.task.projectId !== this.projectId()
            ? projectsById.get(related.task.projectId)
            : undefined;
        row = {
          task: related.task,
          types: [],
          project,
        };
        grouped.set(related.task.id, row);
      }
      if (!row.types.includes(related.type)) {
        row.types.push(related.type);
      }
    }

    return Array.from(grouped.values()).map((row) => ({
      ...row,
      typeLabelKeys: row.types.map(getTaskRelationshipTypeLabelKey),
    }));
  });

  /**
   * Opens this task's detail panel with its "Related tasks" section expanded,
   * rather than navigating to the related task — the panel's rows are the way
   * to reach it. Re-selecting an already-selected task would toggle the panel
   * closed, so only select when the task is not selected yet.
   */
  openRelatedTasksSection(ev: MouseEvent): void {
    ev.stopPropagation();
    this._relatedTasksSection.requestOpen(this.taskId());
    if (this._taskService.selectedTaskId() !== this.taskId()) {
      this._taskService.setSelectedId(this.taskId());
    }
  }
}
