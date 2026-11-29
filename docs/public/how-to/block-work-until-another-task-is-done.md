---
title: Block work until another task is done
type: how-to
domain: super-productivity
---

# Block work until another task is done

> **How-to guide**: Shows how to link a task to a blocker, so completing the blocked task asks first.

A task is blocked while a task it links to with **blocked by** is not done. The app asks before completing it, and you decide whether to finish the blocker first.

> [!NOTE]
> Not released yet: relationship types and the blocked-by check ship in the first stable release after v20.1.0.

## When to use this guide

- A task cannot start or count as done until another task is finished.
- You want a reminder at completion time instead of a note in the task description.

## Prerequisites

- The **Related tasks** feature turned on. It starts switched off: enable it under **Settings › App Features › Related tasks**.
- The prompt turned on. **Settings › Tasks › Relationship types** holds **Ask before completing blocked tasks**, which is on by default.

---

## Steps

1. **Link the blocked task to its blocker**

   Open the detail panel of the task that should be blocked. In **Related tasks**, choose **blocked by** in the **Relationship** picker, then pick the task that blocks it.

   From the blocker's side, the same link reads **blocks**. You can create it there instead; both ends describe one link.

2. **Finish the blocker first**

   The blocked task stays blocked while the blocker is open. A blocker that is done, or finished as won't do, no longer blocks.

3. **Complete a blocked task anyway**

   Completing a blocked task opens **Task is blocked**, which names the unfinished blocker or blockers. Choose **Complete anyway** to finish it now, or cancel and finish the blocker first.

   The check covers the checkbox, drag-to-done, the planner row, the daily-summary table, bulk completion, project completion, Focus Mode including the break screen, the schedule, the reminders dialog, and the context menu.

   **If no prompt appears**: the path has no dialog surface, so the task completes without asking. The Android widget and notification actions, the local REST API, app links, and reminder notifications behave this way. They count as explicit overrides, not as a missing check.

4. **Turn the prompt off**

   Switch off **Ask before completing blocked tasks** in **Settings › Tasks › Relationship types**. The prompt stops and **blocked by** disappears from the relationship picker. Links you already made stay visible and readable.

---

## Verification

Complete a task that links to an unfinished blocker. The app shows **Task is blocked** and lists the blocker. Complete the blocker, then complete the blocked task again: it finishes without the prompt.

## Common variations

### Several blockers

Link the task with **blocked by** once per blocker. The prompt lists every blocker that is still open, and one confirmation completes the task.

### A blocker that comes back

Reopening a blocker blocks the linked task again, because being blocked is worked out from the current done state each time, not stored on the task.

### Automatic parent completion

With **Automatically mark parent task as completed when all subtasks are completed** (Settings › Tasks) on, a blocked parent stays open when its last subtask finishes. Complete the parent yourself, and the prompt asks first.

## Related

- [Link related tasks](link-related-tasks.md) — other relationship types, and managing the vocabulary
- [Public documentation](../README.md) — the rest of the documentation set
