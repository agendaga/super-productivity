import { Observable, of } from 'rxjs';
import { catchError, map } from 'rxjs/operators';
import { from } from 'rxjs';
import { SENTINEL, decodeFromPersist } from './plugin-data-codec';

/**
 * The record format the bundled Task Dependencies plugin writes per blocked
 * task (packages/plugin-dev/task-dependencies): the plugin calls
 * `persistDataSynced(json, 'deps:<taskId>')`, the host stores that under the
 * entity id `<pluginId>:deps:<taskId>` (see `plugin-persistence-key.util.ts`),
 * and the payload is the versioned JSON string below, transparently
 * gzip-compressed by the plugin-data codec once it passes the threshold.
 *
 * Core reads these records but never writes them: blocking is owned by the
 * plugin (see ARCHITECTURE-DECISIONS.md), so every change goes through the
 * plugin's own UI. The parse mirrors the plugin's `parseBlockers`: anything
 * unreadable is an empty list, because the records are advisory data a corrupt
 * entry must never turn into an app error.
 */

/** Manifest id of the bundled plugin (see `bundled-plugins.const.ts`). */
export const TASK_DEPENDENCIES_PLUGIN_ID = 'task-dependencies';

/** The plugin's store key prefix per blocked task, followed by the task id. */
export const DEPS_STORE_KEY_PREFIX = 'deps:';

/** Entity ids of the plugin's per-task records in plugin user-data state. */
export const TASK_DEPENDENCIES_ENTITY_ID_PREFIX = `${TASK_DEPENDENCIES_PLUGIN_ID}:${DEPS_STORE_KEY_PREFIX}`;

export const taskIdFromDependencyEntityId = (entityId: string): string | null =>
  entityId.startsWith(TASK_DEPENDENCIES_ENTITY_ID_PREFIX) &&
  entityId.length > TASK_DEPENDENCIES_ENTITY_ID_PREFIX.length
    ? entityId.slice(TASK_DEPENDENCIES_ENTITY_ID_PREFIX.length)
    : null;

/** The blocker ids of one record. Duplicates are dropped, order preserved. */
export const parseBlockersRecord = (
  raw: string | null | undefined,
): readonly string[] => {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return [];
    const list = (parsed as { blockedBy?: unknown }).blockedBy;
    if (!Array.isArray(list)) return [];
    return [
      ...new Set(list.filter((id): id is string => typeof id === 'string' && !!id)),
    ];
  } catch {
    return [];
  }
};

/**
 * Decodes one stored entry back to its blocker ids. Entries below the
 * compression threshold are stored plain, so the common case stays synchronous
 * (`of`); a compressed entry decodes asynchronously, and an undecodable blob is
 * treated as "no blockers" exactly like the plugin's own load does.
 */
export const decodeBlockersRecord = (
  storedData: string,
): Observable<readonly string[]> => {
  const decode = (): Observable<readonly string[]> =>
    from(decodeFromPersist(storedData)).pipe(
      map(parseBlockersRecord),
      catchError(() => of([] as readonly string[])),
    );
  return storedData.startsWith(SENTINEL) ? decode() : of(parseBlockersRecord(storedData));
};
