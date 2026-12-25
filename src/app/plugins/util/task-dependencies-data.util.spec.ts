import { firstValueFrom } from 'rxjs';
import {
  TASK_DEPENDENCIES_ENTITY_ID_PREFIX,
  decodeBlockersRecord,
  parseBlockersRecord,
  taskIdFromDependencyEntityId,
} from './task-dependencies-data.util';
import { encodeForPersist } from './plugin-data-codec';

describe('taskIdFromDependencyEntityId', () => {
  it('extracts the task id from `<pluginId>:deps:<taskId>`', () => {
    expect(taskIdFromDependencyEntityId('task-dependencies:deps:abc_123')).toBe(
      'abc_123',
    );
  });

  it('rejects unrelated entity ids and the bare prefix', () => {
    expect(taskIdFromDependencyEntityId('task-dependencies:deps:')).toBeNull();
    expect(taskIdFromDependencyEntityId('task-dependencies:other:abc')).toBeNull();
    expect(taskIdFromDependencyEntityId('other-plugin:deps:abc')).toBeNull();
    expect(taskIdFromDependencyEntityId('task-dependencies')).toBeNull();
  });

  it('exposes the prefix the store keys are grouped under', () => {
    expect(TASK_DEPENDENCIES_ENTITY_ID_PREFIX).toBe('task-dependencies:deps:');
  });
});

describe('parseBlockersRecord', () => {
  it('parses the v1 record and dedupes its blocker ids', () => {
    expect(
      parseBlockersRecord(JSON.stringify({ v: 1, blockedBy: ['a', 'b', 'a', ''] })),
    ).toEqual(['a', 'b']);
  });

  it('treats unreadable records as an empty list, like the plugin does', () => {
    expect(parseBlockersRecord('not json')).toEqual([]);
    expect(parseBlockersRecord(JSON.stringify({ v: 1 }))).toEqual([]);
    expect(parseBlockersRecord(JSON.stringify({ v: 1, blockedBy: 'a' }))).toEqual([]);
    expect(parseBlockersRecord(JSON.stringify([1, 2]))).toEqual([]);
    expect(parseBlockersRecord('')).toEqual([]);
    expect(parseBlockersRecord(undefined)).toEqual([]);
  });
});

describe('decodeBlockersRecord', () => {
  it('decodes a plain stored entry synchronously', async () => {
    const raw = JSON.stringify({ v: 1, blockedBy: ['a'] });
    expect(await firstValueFrom(decodeBlockersRecord(raw))).toEqual(['a']);
  });

  it('decodes a compressed stored entry back to the same ids', async () => {
    // Past the codec's compression threshold the payload is stored gzipped.
    const raw = JSON.stringify({ v: 1, blockedBy: ['x'.repeat(1100), 'blocker-a'] });
    const stored = await encodeForPersist(raw);
    expect(stored.startsWith('GZ1:')).toBeTrue();
    expect(await firstValueFrom(decodeBlockersRecord(stored))).toEqual([
      'x'.repeat(1100),
      'blocker-a',
    ]);
  });

  it('resolves an undecodable compressed blob to no blockers', async () => {
    expect(await firstValueFrom(decodeBlockersRecord('GZ1:not-base64!'))).toEqual([]);
  });
});
