import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { MatIcon } from '@angular/material/icon';
import { MatTooltip } from '@angular/material/tooltip';
import { DEFAULT_PROJECT_ICON } from '../../project/project.const';
import { Project } from '../../project/project.model';
import { isSingleEmoji } from '../../../util/extract-first-emoji';

/**
 * The small project marker shown after a related task's title when that task
 * belongs to a different project: the project's icon (or the default one),
 * tinted with the project theme — or the glyph itself for emoji icons. Hover
 * shows the project name. Renders nothing for a same-project relation.
 */
@Component({
  selector: 'task-relationship-project-icon',
  templateUrl: './task-relationship-project-icon.component.html',
  styleUrl: './task-relationship-project-icon.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIcon, MatTooltip],
})
export class TaskRelationshipProjectIconComponent {
  readonly project = input<Project | null | undefined>(undefined);

  readonly defaultProjectIcon = DEFAULT_PROJECT_ICON;
  readonly isEmoji = computed(() => {
    const icon = this.project()?.icon;
    return !!icon && isSingleEmoji(icon);
  });
}
