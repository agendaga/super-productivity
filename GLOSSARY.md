# Glossary

Domain terms for Super Productivity. Definitions describe what a term means in the product, not how it is built.

**Task relationship**:
A link from one task to another task, expressing how the two relate. It is separate from the subtask relation, which means "part of".
_Avoid_: dependency (too narrow; not every relationship is a dependency), subtask link

**Relationship type**:
The user-managed meaning of a task relationship, expressed by one label for a symmetric relationship or a pair of labels for a directed relationship.
_Avoid_: link kind, category

**Relationship label**:
The wording used to describe a relationship from one task's perspective. A directed relationship has an inverse label when read from the other task. Custom labels are user-defined and appear as written; default labels may be translated.

**Source task**:
For a directed relationship, the task from which the relationship is expressed using its forward label.

**Target task**:
For a directed relationship, the task whose perspective uses the inverse label.

**Inverse label**:
The relationship label from the other task's perspective, for example `blocks` read from the target is `blocked by`. Either label can be chosen when creating the relationship; both describe the same fact, which is never counted twice.

**Blocked by**:
The inverse label of `blocks`: the task's work waits on another task. Completing a blocked task asks first, and the user may still complete it.

**Related task**:
A task that has a task relationship with the task currently in view.
_Avoid_: linked tasks (older UI wording; labels are unified on "related")
