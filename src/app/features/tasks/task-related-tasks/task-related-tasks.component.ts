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
import { Task, TaskRelationshipType } from '../task.model';
import { getTaskRelationshipTypeLabelKey, RelatedTask } from '../task-relationship.util';

interface RelatedTaskRow {
  task: RelatedTask['task'];
  types: TaskRelationshipType[];
  project?: Project;
}

interface RelatedTaskRowView extends RelatedTaskRow {
  typeLabelKeys: string[];
}

const EMPTY_ROWS: RelatedTaskRowView[] = [];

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

  readonly task = input.required<Task>();

  readonly rows = computed((): readonly RelatedTaskRowView[] => {
    const task = this.task();
    const relatedTasks = this._relationshipDisplay.relatedTasksForTask(task.id)();
    // Rows without relationships are the common case in long lists: stop
    // before any grouping or project lookup work.
    if (relatedTasks.length === 0) return EMPTY_ROWS;

    const projectsById = this._relationshipDisplay.projectsById();
    const grouped = new Map<string, RelatedTaskRow>();

    for (const related of relatedTasks) {
      let row = grouped.get(related.task.id);
      if (!row) {
        const project =
          related.task.projectId !== task.projectId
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
    this._relatedTasksSection.openFor(this.task());
  }
}
