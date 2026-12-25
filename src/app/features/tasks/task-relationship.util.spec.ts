import { createMockTask } from '../../root-store/meta/task-shared-meta-reducers/test-utils';
import { nanoid } from 'nanoid';
import { SUPER_SYNC_MAX_ENTITY_ID_LENGTH } from '@sp/shared-schema';
import { stateOf } from './task.test-helper';
import {
  MAX_RELATED_TASK_ID_LENGTH,
  createRelatedTaskId,
  getCanonicalTaskRelationship,
  getRelatedTasksByTaskId,
} from './task-relationship.util';
import {
  MAX_TASK_ID_LENGTH,
  buildOpenTaskUrl,
  isOpenTaskUrl,
  normalizeOpenTaskId,
} from '../../../../electron/shared-with-frontend/open-task-url';
import {
  TASK_DEPENDENCIES_ENTITY_ID_PREFIX,
  DEPS_STORE_KEY_PREFIX,
} from '../../plugins/util/task-dependencies-data.util';
import { MAX_PLUGIN_PERSISTENCE_KEY_LENGTH } from '../../plugins/util/plugin-persistence-key.util';

/** The lowest possible Nano ID: every character is the alphabet's first one. */
const LOWEST_NANO_ID = '-'.repeat(21);

/**
 * The task id the copied link ACTUALLY opens on the desktop, decoded and
 * normalized exactly as the protocol handler and the renderer's IPC payload
 * check do (`new URL(...).searchParams.get('id')` percent-decodes, then
 * `normalizeOpenTaskId` trims). `isOpenTaskUrl` alone accepts ids the guard
 * then normalizes into a DIFFERENT task, so the round-trip assertion must
 * compare this target with the generated id itself.
 */
const openTaskTargetFor = (id: string): string | null =>
  normalizeOpenTaskId(new URL(buildOpenTaskUrl(id)).searchParams.get('id'));

describe('getCanonicalTaskRelationship', () => {
  it('stores the source reading when the source ID sorts first', () => {
    expect(getCanonicalTaskRelationship('a', 'z', 'causes')).toEqual({
      holderTaskId: 'a',
      relationship: { targetTaskId: 'z', type: 'causes' },
    });
  });

  it('stores the inverse reading on the lower-ID task when created from the other end', () => {
    expect(getCanonicalTaskRelationship('z', 'a', 'causes')).toEqual({
      holderTaskId: 'a',
      relationship: { targetTaskId: 'z', type: 'caused by' },
    });
  });

  it('compares IDs by deterministic JavaScript code-unit order', () => {
    expect(getCanonicalTaskRelationship('Z', 'a', 'causes')).toEqual({
      holderTaskId: 'Z',
      relationship: { targetTaskId: 'a', type: 'causes' },
    });
  });

  describe('getRelatedTasksByTaskId', () => {
    it('groups every label for each task from both endpoint perspectives', () => {
      const state = stateOf([
        createMockTask({
          id: 'a',
          relationships: [
            { targetTaskId: 'b', type: 'causes' },
            { targetTaskId: 'b', type: 'related to' },
          ],
        }),
        createMockTask({
          id: 'b',
          relationships: [{ targetTaskId: 'a', type: 'related to' }],
        }),
      ]);

      const linksByTaskId = getRelatedTasksByTaskId(state);

      expect(linksByTaskId.get('a')?.map(({ task, type }) => [task.id, type])).toEqual([
        ['b', 'causes'],
        ['b', 'related to'],
      ]);
      expect(linksByTaskId.get('b')?.map(({ task, type }) => [task.id, type])).toEqual([
        ['a', 'related to'],
        ['a', 'caused by'],
      ]);
    });
  });
});

describe('createRelatedTaskId', () => {
  it('generates an ID that sorts below the source, making the created task the holder', () => {
    const sourceId = 'a-large-source-id';
    for (let i = 0; i < 20; i++) {
      const id = createRelatedTaskId(sourceId, []);
      expect(id < sourceId).toBeTrue();
      expect(getCanonicalTaskRelationship(sourceId, id, 'causes').holderTaskId).toBe(id);
    }
  });

  it('mints fresh, distinct IDs for identical inputs, as independent sessions would', () => {
    // The old deterministic fallback derived the same ID for the same source
    // in every session and on every device, so one of two create-and-links
    // was silently swallowed by `addOne`. Generation is stateless and freshly
    // random: two independent call sequences with identical arguments (fresh
    // module graph, same source, same existing ids) must still get different,
    // usable IDs.
    const sourceId = 'a-large-source-id';
    const firstSession = Array.from({ length: 20 }, () =>
      createRelatedTaskId(sourceId, []),
    );
    const secondSession = Array.from({ length: 20 }, () =>
      createRelatedTaskId(sourceId, []),
    );
    const all = [...firstSession, ...secondSession];

    expect(new Set(all).size).toBe(all.length);
    for (const id of all) {
      expect(id < sourceId).toBeTrue();
      expect(getCanonicalTaskRelationship(sourceId, id, 'causes').holderTaskId).toBe(id);
    }
  });

  it('succeeds via the last position when every earlier position is at the alphabet bottom', () => {
    // Only the last character can move down, so the constructed ID keeps the
    // all-lowest prefix and decrements the final position. The suffix is
    // topped up (see MIN_SUFFIX_CHARS), so repeated calls still mint distinct
    // IDs instead of handing every session the same single lower character.
    const sourceId = '-'.repeat(20) + 'z';
    const ids = Array.from({ length: 10 }, () => createRelatedTaskId(sourceId, []));
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(id < sourceId).toBeTrue();
      expect(id.startsWith('-'.repeat(20))).toBeTrue();
      expect(getCanonicalTaskRelationship(sourceId, id, 'causes').holderTaskId).toBe(id);
    }
  });

  it('sustains 50 successive creations, each using the previous result as its source', () => {
    // Rejection sampling failed here 97% of the time for chains of ten: once
    // the source sits low in the Nano alphabet, almost no random draw sorts
    // below it. Constructing one decrementable position per call keeps every
    // step admissible — and within the ID length limit, so a long chain can
    // never mint an ID the sync server rejects.
    let sourceId = nanoid();
    const taken = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const id = createRelatedTaskId(sourceId, taken);
      expect(id < sourceId).toBeTrue();
      expect(id.length).toBeLessThanOrEqual(MAX_RELATED_TASK_ID_LENGTH);
      taken.add(id);
      sourceId = id;
    }
  });

  it('produces admissible, unique IDs across 200 random sources', () => {
    const sources = Array.from({ length: 200 }, () => nanoid());
    const ids = sources.map((sourceId) => createRelatedTaskId(sourceId, []));

    expect(new Set(ids).size).toBe(ids.length);
    sources.forEach((sourceId, i) => {
      expect(ids[i] < sourceId).toBeTrue();
      expect(getCanonicalTaskRelationship(sourceId, ids[i], 'causes').holderTaskId).toBe(
        ids[i],
      );
    });
  });

  it('regenerates when a constructed ID collides with an existing task instead of losing it', () => {
    // The `random` seam makes the collision deterministic: the same scripted
    // stream mints the same candidate both times, so the second call's first
    // construction collides with the existing task and must regenerate (fresh
    // position, character and suffix) instead of returning an ID whose add
    // would be silently swallowed by `addOne`.
    const sourceId = '-'.repeat(19) + 'zz';
    const makeScriptedRandom = () => {
      let next = 0;
      return (maxExclusive: number) => next++ % maxExclusive;
    };

    const first = createRelatedTaskId(sourceId, [], makeScriptedRandom());
    const existing = new Set([first]);
    const id = createRelatedTaskId(sourceId, existing, makeScriptedRandom());

    expect(id).not.toBe(first);
    expect(id < sourceId).toBeTrue();
    expect(existing.has(id)).toBeFalse();
  });

  it('sustains 30+ successive creations from one source without a hang or throw', () => {
    const sourceId = 'a-source';
    const taken = new Set<string>();
    const ids = Array.from({ length: 40 }, () => {
      const id = createRelatedTaskId(sourceId, taken);
      taken.add(id);
      return id;
    });

    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id < sourceId).toBeTrue();
  });

  it('throws a loud, actionable error when no lower ID exists at all', () => {
    // The lowest possible Nano ID: every position already holds the alphabet's
    // lowest character in code-unit order, so nothing can be constructed below
    // it. The failure is loud and no task is lost.
    expect(() => createRelatedTaskId(LOWEST_NANO_ID, [])).toThrowError(
      /no lower task ID within/,
    );
  });

  it('caps every constructed ID within the overall task-ID limit', () => {
    // A 255-char ID is a valid task ID on the wire, but a related task minted
    // from it used to inherit the source's length and then grow: the old
    // construction sized the suffix from the source, so 21/500 draws from a
    // valid 255-char source produced oversized IDs. The cap (now the smallest
    // of the desktop task-link, sync wire and plugin persistence-key budgets)
    // keeps every constructed ID usable everywhere a task ID is used.
    const sourceId = nanoid(255);
    expect(sourceId.length).toBe(255);
    expect(sourceId.length).toBeLessThanOrEqual(SUPER_SYNC_MAX_ENTITY_ID_LENGTH);

    const ids = Array.from({ length: 500 }, () => createRelatedTaskId(sourceId, []));

    for (const id of ids) {
      expect(id.length).toBeLessThanOrEqual(MAX_RELATED_TASK_ID_LENGTH);
      expect(id < sourceId).toBeTrue();
    }
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('mirrors all three budgets: desktop task link, sync wire and plugin persistence key', () => {
    // The mirror of packages/super-sync-server …/validation.service.ts: an
    // entity id longer than SUPER_SYNC_MAX_ENTITY_ID_LENGTH is rejected with
    // INVALID_ENTITY_ID; a related task's ID must also fit inside the Task
    // Dependencies plugin's per-task record entity id
    // (`task-dependencies:deps:<taskId>`) and its persistence key
    // (`deps:<taskId>`), and inside the desktop "Copy task link" guard
    // (MAX_TASK_ID_LENGTH in electron/shared-with-frontend/open-task-url.ts,
    // enforced by the protocol handler and the renderer's IPC parser). The
    // cap must be the smallest of those budgets, never the raw wire limit.
    expect(MAX_RELATED_TASK_ID_LENGTH).toBeLessThanOrEqual(MAX_TASK_ID_LENGTH);
    expect(MAX_RELATED_TASK_ID_LENGTH).toBeLessThanOrEqual(
      SUPER_SYNC_MAX_ENTITY_ID_LENGTH,
    );
    expect(
      MAX_RELATED_TASK_ID_LENGTH + TASK_DEPENDENCIES_ENTITY_ID_PREFIX.length,
    ).toBeLessThanOrEqual(SUPER_SYNC_MAX_ENTITY_ID_LENGTH);
    expect(MAX_RELATED_TASK_ID_LENGTH + DEPS_STORE_KEY_PREFIX.length).toBeLessThanOrEqual(
      MAX_PLUGIN_PERSISTENCE_KEY_LENGTH,
    );
  });

  it('stays within the limit across a 24-step chain that always decrements the last eligible position', () => {
    // The old construction grew unboundedly here: choosing the LAST
    // decrementable position for 24 successive creations produced 261 chars.
    // The cap makes every position that would overshoot the limit ineligible,
    // and the suffix stops at what remains of the budget.
    const pickLast = (maxExclusive: number): number => maxExclusive - 1;
    let sourceId = nanoid();
    for (let i = 0; i < 24; i++) {
      const id = createRelatedTaskId(sourceId, [], pickLast);
      expect(id.length).toBeLessThanOrEqual(MAX_RELATED_TASK_ID_LENGTH);
      expect(id < sourceId).toBeTrue();
      sourceId = id;
    }
  });

  it('keeps a 50-step random chain within the limit, below source and unique', () => {
    let sourceId = nanoid();
    const taken = new Set<string>();
    const ids: string[] = [];
    for (let i = 0; i < 50; i++) {
      const id = createRelatedTaskId(sourceId, taken);
      expect(id.length).toBeLessThanOrEqual(MAX_RELATED_TASK_ID_LENGTH);
      expect(id < sourceId).toBeTrue();
      expect(taken.has(id)).toBeFalse();
      taken.add(id);
      ids.push(id);
      sourceId = id;
    }
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('throws a loud, actionable error when the only decrementable positions exceed the limit', () => {
    // The source is minimal up to the limit: its first 190 positions hold the
    // alphabet's lowest character (that is cap(200) − MIN_SUFFIX_CHARS(10)),
    // so every position eligible for the minimum suffix is already at the
    // alphabet's bottom, and every later decrementable position would push
    // the constructed ID past the length cap (its minimum suffix no longer
    // fits). No lower ID within the limit exists, so the failure is loud
    // instead of minting an ID the sync server would reject.
    const sourceId = '-'.repeat(222) + 'z'.repeat(33);
    expect(sourceId.length).toBe(255);
    expect(() => createRelatedTaskId(sourceId, [])).toThrowError(
      /no lower task ID within/,
    );
    // The message names the binding budget so the limit's origin is actionable.
    expect(() => createRelatedTaskId(sourceId, [])).toThrowError(/desktop task-link/);
  });

  it('round-trips generated IDs through the desktop "Copy task link" URL path', () => {
    // The desktop open-task guard (MAX_TASK_ID_LENGTH, enforced by
    // normalizeOpenTaskId in the protocol handler and the renderer's IPC
    // parser) silently drops ids longer than 200 chars: the copied link
    // reports success but opening does nothing. Every generated ID must
    // therefore survive buildOpenTaskUrl → isOpenTaskUrl — and the guard's
    // actual normalization must return the generated id itself, not a
    // trimmed variant of it.
    const assertOpens = (id: string): void => {
      expect(id.length).toBeLessThanOrEqual(MAX_TASK_ID_LENGTH);
      expect(isOpenTaskUrl(buildOpenTaskUrl(id))).toBeTrue();
      expect(openTaskTargetFor(id)).toBe(id);
    };

    // 200 random sources, as ordinary create-and-link usage produces.
    const randomIds = Array.from({ length: 200 }, () =>
      createRelatedTaskId(nanoid(), []),
    );
    randomIds.forEach(assertOpens);

    // A 50-step successive chain, each child the next source.
    let sourceId = nanoid();
    const chainIds: string[] = [];
    for (let i = 0; i < 50; i++) {
      const id = createRelatedTaskId(sourceId, chainIds);
      chainIds.push(id);
      sourceId = id;
    }
    chainIds.forEach(assertOpens);
    expect(new Set(chainIds).size).toBe(chainIds.length);
  });

  it('throws loudly for a source at the previous cap that no longer admits a lower desktop-usable ID', () => {
    // A 232-char source — the cap before the desktop budget joined — whose
    // first 190 positions hold the alphabet's lowest character: with the
    // tighter 200-char cap every position that could move down while keeping
    // the minimum suffix either is already at the alphabet's bottom or would
    // overshoot the desktop limit. No lower ID exists within the limit, so
    // the failure is loud (create-and-link is refused) instead of producing a
    // copied link that silently fails to open.
    const sourceId = '-'.repeat(190) + 'z'.repeat(42);
    expect(sourceId.length).toBe(232);
    expect(() => createRelatedTaskId(sourceId, [])).toThrowError(
      /no lower task ID within/,
    );
    expect(() => createRelatedTaskId(sourceId, [])).toThrowError(/desktop task-link/);
  });

  it('keeps emoji sources well-formed: every ID encodes, opens, sorts below and is unique', () => {
    // A cut between the halves of a surrogate pair used to leave the kept
    // prefix ending on an unpaired high surrogate: `encodeURIComponent` in
    // buildOpenTaskUrl then threw URIError and the copied task link was dead.
    // Only code-point-boundary cuts are eligible (wellFormedCutPositions), so
    // every ID for a source containing an emoji — mid-string, at the very
    // end, or two consecutive — stays well-formed UTF-16.
    const sources = ['ticket-📌-blocked', 'ticket-📌', '📌📌'];
    for (const sourceId of sources) {
      const ids = Array.from({ length: 30 }, () => createRelatedTaskId(sourceId, []));
      expect(new Set(ids).size).toBe(ids.length);
      for (const id of ids) {
        expect(decodeURIComponent(encodeURIComponent(id))).toBe(id);
        expect(id.length).toBeLessThanOrEqual(MAX_TASK_ID_LENGTH);
        expect(isOpenTaskUrl(buildOpenTaskUrl(id))).toBeTrue();
        expect(openTaskTargetFor(id)).toBe(id);
        expect(id < sourceId).toBeTrue();
        expect(getCanonicalTaskRelationship(sourceId, id, 'causes').holderTaskId).toBe(
          id,
        );
      }
    }
  });

  it('constructs the exact, well-formed ID the external reproduction expects on the deterministic seam', () => {
    // Mirrors the externally verified reproduction: the seam's first draw
    // selects the LAST eligible position. Before the fix the low half of the
    // '📌' pair was still "eligible", the kept prefix ended on an unpaired
    // high surrogate and buildOpenTaskUrl threw URIError on the constructed
    // ID. Now the pair's low half is not a cut boundary: the last eligible
    // position is the pair's start, whose cut is well-formed and opens.
    let first = true;
    const random = (maxExclusive: number): number => {
      if (first) {
        first = false;
        return maxExclusive - 1;
      }
      return 0;
    };

    const id = createRelatedTaskId('ticket-📌', [], random);

    // 'ticket-' is kept, the pair's start moves down to the alphabet's lowest
    // character ('-', the first of the 64 alphabet chars below the surrogate)
    // and the minimum suffix of that same character follows (the seam draws 0
    // everywhere, so the suffix length lands on MIN_SUFFIX_CHARS).
    expect(id).toBe('ticket' + '-'.repeat(12));
    expect(decodeURIComponent(encodeURIComponent(id))).toBe(id);
    expect(isOpenTaskUrl(buildOpenTaskUrl(id))).toBeTrue();
    expect(openTaskTargetFor(id)).toBe(id);
    expect(id < 'ticket-📌').toBeTrue();
  });

  it('drops a lone surrogate instead of copying it into a malformed ID', () => {
    // A source that is itself malformed UTF-16 (e.g. via the plugin host,
    // which preserves any PluginCreateTaskData.id) must not spread the
    // malformation: cutting after the lone low surrogate would strand it in
    // the kept prefix, so only cuts up to its position are eligible and the
    // generated ID stays well-formed.
    const malformedSource = 'a' + String.fromCharCode(0xdc00) + 'b';
    const ids = Array.from({ length: 20 }, () =>
      createRelatedTaskId(malformedSource, []),
    );
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(decodeURIComponent(encodeURIComponent(id))).toBe(id);
      expect(isOpenTaskUrl(buildOpenTaskUrl(id))).toBeTrue();
      // The copied link must open THIS task: the IPC target after
      // normalization has to equal the generated ID exactly, not merely be
      // accepted (a trimmed or otherwise transformed id could open a
      // different, unrelated task).
      expect(openTaskTargetFor(id)).toBe(id);
      expect(id < malformedSource).toBeTrue();
    }
  });

  it('throws precisely when the emoji pair starts past the cap budget and nothing below is decrementable', () => {
    // '📌' occupies positions 190–191 of this 199-char source: its pair start
    // would be the first decrementable position, but the minimum suffix no
    // longer fits there (190 + 1 + 10 > 200); its low half is additionally
    // not a code-point boundary; everything before it already holds the
    // alphabet's lowest character and every later position is over the cap.
    // No lower desktop-usable ID exists → loud throw.
    const sourceId = '-'.repeat(190) + '📌' + 'z'.repeat(7);
    expect(sourceId.length).toBe(199);
    expect(() => createRelatedTaskId(sourceId, [])).toThrowError(
      /no lower task ID within/,
    );
    expect(() => createRelatedTaskId(sourceId, [])).toThrowError(/desktop task-link/);
  });

  it('decrements the pair start when it is the last position within the cap budget', () => {
    // '📌' starts at position 189, the last position whose minimum suffix
    // still fits (189 + 1 + 10 = 200). The cut before the pair keeps the
    // well-formed all-dash prefix; the pair's halves are replaced by the
    // moved-down alphabet character and the suffix, so the ID stays
    // well-formed, opens and is exactly at the cap.
    const sourceId = '-'.repeat(189) + '📌' + 'z'.repeat(8);
    expect(sourceId.length).toBe(199);
    const ids = Array.from({ length: 20 }, () => createRelatedTaskId(sourceId, []));
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(id.startsWith('-'.repeat(189))).toBeTrue();
      expect(id.length).toBe(MAX_RELATED_TASK_ID_LENGTH);
      expect(decodeURIComponent(encodeURIComponent(id))).toBe(id);
      expect(isOpenTaskUrl(buildOpenTaskUrl(id))).toBeTrue();
      expect(openTaskTargetFor(id)).toBe(id);
      expect(id < sourceId).toBeTrue();
    }
  });

  describe('open-safety under the actual IPC normalization (normalizeOpenTaskId)', () => {
    const assertOpensToItself = (id: string): void => {
      expect(openTaskTargetFor(id)).toBe(id);
    };

    it('forces the cut to position 0 for a leading NBSP so the ID opens to itself', () => {
      // The reproduced defect: a cut past position 0 keeps `source[0]`, so a
      // source beginning with '\u00A0' (reachable via the plugin host's
      // PluginCreateTaskData.id) produced an ID that still began with it —
      // normalizeOpenTaskId then trimmed it away and the copied link opened a
      // DIFFERENT task (the trimmed target) or nothing, although
      // isOpenTaskUrl accepted the URL. Only the position-0 cut — which
      // replaces the whitespace with a Nano-alphabet character, every one of
      // which sorts below '\u00A0' — is open-safe.
      const sourceId = '\u00A0z';
      const ids = Array.from({ length: 30 }, () => createRelatedTaskId(sourceId, []));
      expect(new Set(ids).size).toBe(ids.length);
      for (const id of ids) {
        expect(id.startsWith('\u00A0')).toBeFalse();
        expect(id < sourceId).toBeTrue();
        expect(getCanonicalTaskRelationship(sourceId, id, 'causes').holderTaskId).toBe(
          id,
        );
        assertOpensToItself(id);
      }
    });

    it('forces the cut to position 0 for leading U+FEFF and U+3000 too', () => {
      // Both are trimmed by normalizeOpenTaskId (BOM and U+3000 are in the
      // trim's WhiteSpace set) and both sit above the whole Nano alphabet in
      // code-unit order, so as with '\u00A0' the position-0 cut is the only
      // open-safe one — and it always has an alphabet character below.
      for (const lead of ['\uFEFF', '\u3000']) {
        const sourceId = `${lead}z`;
        const ids = Array.from({ length: 30 }, () => createRelatedTaskId(sourceId, []));
        expect(new Set(ids).size).toBe(ids.length);
        for (const id of ids) {
          expect(id.startsWith(lead)).toBeFalse();
          expect(id < sourceId).toBeTrue();
          assertOpensToItself(id);
        }
      }
    });

    it('throws, naming the open-safety reason, for a leading ASCII space', () => {
      // No Nano-alphabet character sorts below 0x20 (the alphabet's minimum
      // is '-' at 0x2D), so the one open-safe cut (position 0) has nothing
      // lower to replace the space with, while every prefix-keeping cut
      // produces an ID the desktop guard trims into a different task: the id
      // cannot be beaten below while staying open-safe.
      expect(() => createRelatedTaskId(' z-source', [])).toThrowError(
        /cannot be beaten below while staying open-safe/,
      );
    });

    it('throws, naming the open-safety reason, for a leading tab', () => {
      expect(() => createRelatedTaskId('\tz', [])).toThrowError(
        /cannot be beaten below while staying open-safe/,
      );
    });

    it('names the open-safety reason when a whitespace-leading source is also otherwise minimal', () => {
      // Every other position holds the alphabet's lowest character, which on
      // its own would read as the generic "no lower task ID within the limit"
      // case; the whitespace lead is the more specific cause and must name
      // itself instead of being shadowed by the length-limited message.
      const sourceId = ` ${'-'.repeat(20)}`;
      expect(() => createRelatedTaskId(sourceId, [])).toThrowError(
        /cannot be beaten below while staying open-safe/,
      );
      expect(() => createRelatedTaskId(sourceId, [])).not.toThrowError(
        /no lower task ID within/,
      );
    });
  });
});
