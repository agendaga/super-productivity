---
title: Link related tasks
type: how-to
domain: super-productivity
---

# Link related tasks

> **How-to guide**: Shows how to link two tasks and manage the relationship types you pick from.

Relationship types are a shared vocabulary: you label a link once, and the app shows that type's label at each end — a directed type reads "depends on" on one task and "depended on" on the other.

> [!NOTE]
> Not released yet: relationship types and the blocked-by check ship in the first stable release after v20.1.0.

## When to use this guide

- One task depends on, duplicates, or explains another task.
- You want your own label, such as "depends on", instead of the built-in labels.

## Prerequisites

- The **Related tasks** feature turned on. It starts switched off: enable it under **Settings › App Features › Related tasks**. Without it, no relationship UI appears.
- Two tasks in the same project or in different projects. Relationships work across projects.

---

## Steps

1. **Add a relationship type**

   Open **Settings › Tasks › Relationship types**, a collapsed section at the bottom of the Tasks settings, and choose **Add relationship type**.
   - A symmetric type has one label, read the same from both tasks, such as "related to".
   - A directed type has a forward and an inverse label, such as "depends on" and "depended on". Turn on **Directed (two labels)** to add the inverse.

   Labels must be unique regardless of capitalization and spacing. The built-in **blocks** and **blocked by** labels are reserved.

   **If the label is rejected**: another type already uses it, or the inverse matches the forward label. Edit the existing type instead of creating a second one with the same words.

2. **Link two tasks**

   Open the detail panel of one task, find the **Related tasks** section, and use the **Relationship** picker to choose a type. The built-in kinds (related to, blocks, blocked by, causes, caused by) stay available at the top of the picker; your types follow. Then pick the other task.

   The panel lists the other task under the type's label. From the other task, a directed type reads its inverse label.

3. **Rename or delete a type**

   Edit the type in the same settings section. Renaming keeps every existing link and shows the new label.

   Renaming a type that shares its label with a duplicate (see **Types created on two devices** below) frees that label, so the previously hidden duplicate reappears in the settings list as its own type.

   Deleting a type asks for confirmation, then removes the type and every live relationship that uses it. Archived tasks keep a hidden reference that the app no longer displays.

   **If the direction is locked**: a type's direction cannot change while a relationship uses it, because that would flip the meaning of links you already made. There is no in-place way to change it, and deleting the type also deletes every live relationship that uses it — so only delete and re-create the type if you are prepared to build those links again. The lock sees this device's live and archived tasks only, so a relationship that has not synced here yet does not lock the direction until it arrives.

---

## Verification

The task's **Related tasks** section lists the other task under the chosen label, and the other task lists the same link, with the inverse label for a directed type. The settings row shows "Used by N relationships" once links exist.

## Common variations

### Types created on two devices

Two devices that create types offline can end up with the same label. When they sync, both definitions stay stored, but only one is offered: the one created later, with ties falling to the id order. Links made with either show under the winning labels, and deleting the type you see also removes the hidden duplicates.

### A label that should follow your language

Labels you type are shown as stored — never translated — in every app language. The app trims leading and trailing spaces and collapses repeated spaces when it saves a label. Unedited built-in labels are translated.

## Related

- [Confirm completion of blocked tasks](confirm-blocked-tasks.md) — the built-in blocked-by link can ask before completing
- [Public documentation](../README.md) — the rest of the documentation set
