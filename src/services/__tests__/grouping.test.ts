import type { MediaInfo } from '../../models/MediaInfo';
import { groupDuplicates, DuplicateGroup, DUPLICATE_HAMMING_THRESHOLD } from '../grouping';

function image(id: string, opts: Partial<MediaInfo> & { dHash: bigint }): MediaInfo {
  return {
    id,
    filePath: `/fake/${id}.jpg`,
    type: 'image',
    fileSizeBytes: 1000,
    modified: new Date(),
    width: 800,
    height: 600,
    durationSeconds: 0,
    blurScore: 200,
    meanLuminance: 128,
    ...opts,
  };
}

function video(id: string, opts: Partial<MediaInfo>): MediaInfo {
  return {
    id,
    filePath: `/fake/${id}.mp4`,
    type: 'video',
    fileSizeBytes: 1_000_000,
    modified: new Date(),
    width: 640,
    height: 480,
    durationSeconds: 10,
    dHash: null,
    blurScore: null,
    meanLuminance: null,
    ...opts,
  };
}

describe('groupDuplicates - images', () => {
  it('clusters near-duplicates (distance <= 8) and leaves unrelated images ungrouped', async () => {
    // scene A: 3 near-duplicates (hashes 0n, 1n, 7n -> pairwise distances 1, 3, 2, all <= 8)
    const a1 = image('a1', { dHash: 0n, width: 800, height: 600, fileSizeBytes: 30000 });
    const a2 = image('a2', { dHash: 1n, width: 800, height: 600, fileSizeBytes: 20000 });
    const a3 = image('a3', { dHash: 7n, width: 800, height: 600, fileSizeBytes: 25000 });

    // scene B: 2 near-duplicates, hashes far from scene A
    const bBase = 0xffff000000000000n;
    const b1 = image('b1', { dHash: bBase, fileSizeBytes: 15000 });
    const b2 = image('b2', { dHash: bBase ^ 0b11n, fileSizeBytes: 18000 });

    // unrelated singletons, hashes far from both clusters and each other
    const unique1 = image('unique1', { dHash: 0x0f0f0f0f0f0f0f0fn });
    const unique2 = image('unique2', { dHash: 0x00ff00ff00ff00ffn });

    const groups = await groupDuplicates([a1, a2, a3, b1, b2, unique1, unique2]);

    expect(groups.length).toBe(2);
    const groupIds = groups.map((g) => g.photos.map((p) => p.id).sort());
    expect(groupIds).toContainEqual(['a1', 'a2', 'a3']);
    expect(groupIds).toContainEqual(['b1', 'b2']);
  });

  it('picks the highest-resolution photo as keeper, tie-broken by sharpness', async () => {
    const lowRes = image('low', { dHash: 0n, width: 400, height: 300, blurScore: 500 });
    const highRes = image('high', { dHash: 1n, width: 1600, height: 1200, blurScore: 50 });
    const groups = await groupDuplicates([lowRes, highRes]);

    expect(groups.length).toBe(1);
    expect(groups[0].suggestedKeeper.id).toBe('high');
  });

  it('breaks a resolution tie by preferring the sharper (higher blurScore) photo', async () => {
    const blurry = image('blurry', { dHash: 0n, width: 800, height: 600, blurScore: 10 });
    const sharp = image('sharp', { dHash: 1n, width: 800, height: 600, blurScore: 300 });
    const groups = await groupDuplicates([blurry, sharp]);

    expect(groups[0].suggestedKeeper.id).toBe('sharp');
  });

  it('keeps the first candidate when resolution AND sharpness both tie', async () => {
    // suggestedKeeper picks the max in a single linear pass instead of
    // sorting a copy. A stable sort taking [0] keeps the earliest of equal
    // elements, so the linear scan must use a strict > and do the same —
    // otherwise the chosen keeper could flip between runs.
    const first = image('first', { dHash: 0n, width: 800, height: 600, blurScore: 100 });
    const second = image('second', { dHash: 1n, width: 800, height: 600, blurScore: 100 });
    const groups = await groupDuplicates([first, second]);

    expect(groups[0].suggestedKeeper.id).toBe('first');
  });

  it('returns a stable keeper/reclaimable across repeated reads (memoised)', async () => {
    const a = image('a', { dHash: 0n, width: 1600, height: 1200, fileSizeBytes: 4_000_000 });
    const b = image('b', { dHash: 1n, width: 800, height: 600, fileSizeBytes: 1_500_000 });
    const groups = await groupDuplicates([a, b]);
    const g = groups[0];

    expect(g.suggestedKeeper.id).toBe(g.suggestedKeeper.id);
    expect(g.reclaimableBytes).toBe(1_500_000);
    expect(g.reclaimableBytes).toBe(1_500_000);
  });

  it('computes reclaimableBytes as the sum of every non-keeper file size', async () => {
    const keeper = image('keeper', { dHash: 0n, width: 1600, height: 1200, fileSizeBytes: 5_000_000 });
    const dup1 = image('dup1', { dHash: 1n, width: 800, height: 600, fileSizeBytes: 1_000_000 });
    const dup2 = image('dup2', { dHash: 2n, width: 800, height: 600, fileSizeBytes: 2_000_000 });

    const groups = await groupDuplicates([keeper, dup1, dup2]);
    expect(groups[0].suggestedKeeper.id).toBe('keeper');
    expect(groups[0].reclaimableBytes).toBe(3_000_000);
  });
});

describe('groupDuplicates - videos', () => {
  it('clusters videos with matching duration/resolution and size within 5%', async () => {
    const v1 = video('v1', { durationSeconds: 10, width: 640, height: 480, fileSizeBytes: 1_000_000 });
    const v2 = video('v2', { durationSeconds: 10, width: 640, height: 480, fileSizeBytes: 1_020_000 }); // 2% diff
    const v3 = video('v3', { durationSeconds: 20, width: 640, height: 480, fileSizeBytes: 1_000_000 }); // different duration

    const groups = await groupDuplicates([v1, v2, v3]);
    expect(groups.length).toBe(1);
    expect(groups[0].photos.map((p) => p.id).sort()).toEqual(['v1', 'v2']);
  });

  it('does not cluster videos whose size differs by more than the 5% tolerance', async () => {
    const v1 = video('v1', { durationSeconds: 10, width: 640, height: 480, fileSizeBytes: 1_000_000 });
    const v2 = video('v2', { durationSeconds: 10, width: 640, height: 480, fileSizeBytes: 1_200_000 }); // 20% diff

    expect((await groupDuplicates([v1, v2])).length).toBe(0);
  });

  it('falls back to exact byte-size matching for unknown-metadata (folder-scanned) videos', async () => {
    const unknown1 = video('unknown1', { durationSeconds: 0, width: 0, height: 0, fileSizeBytes: 500_000 });
    const unknown2 = video('unknown2', { durationSeconds: 0, width: 0, height: 0, fileSizeBytes: 500_000 });
    const unknown3 = video('unknown3', { durationSeconds: 0, width: 0, height: 0, fileSizeBytes: 500_001 });

    const groups = await groupDuplicates([unknown1, unknown2, unknown3]);
    expect(groups.length).toBe(1);
    expect(groups[0].photos.map((p) => p.id).sort()).toEqual(['unknown1', 'unknown2']);
  });

  it('does NOT treat every unknown-metadata video as a match for every other one', async () => {
    // Regression guard: unknown metadata must fall back to exact size
    // match, not "always match" — otherwise every folder-scanned video
    // with unreadable metadata would incorrectly cluster together.
    const unknownA = video('unknownA', { durationSeconds: 0, width: 0, height: 0, fileSizeBytes: 111 });
    const unknownB = video('unknownB', { durationSeconds: 0, width: 0, height: 0, fileSizeBytes: 999 });
    expect((await groupDuplicates([unknownA, unknownB])).length).toBe(0);
  });

  it('clusters videos by keyframe similarity + close duration, even with very different file sizes', async () => {
    // Keyframe hash is the primary signal now — two re-encodes of the same
    // clip can have wildly different file sizes and still be a match.
    const v1 = video('v1', { dHash: 0n, durationSeconds: 30, fileSizeBytes: 5_000_000 });
    const v2 = video('v2', { dHash: 1n, durationSeconds: 31, fileSizeBytes: 800_000 });
    const groups = await groupDuplicates([v1, v2]);
    expect(groups.length).toBe(1);
    expect(groups[0].photos.map((p) => p.id).sort()).toEqual(['v1', 'v2']);
  });

  it('does not cluster similar-keyframe videos whose durations are too far apart', async () => {
    // Regression guard: a shared opening frame (e.g. both start on a
    // similar scene) must not be enough on its own — two unrelated clips
    // shouldn't merge just because they look alike for one frame.
    const v1 = video('v1', { dHash: 0n, durationSeconds: 10, fileSizeBytes: 1_000_000 });
    const v2 = video('v2', { dHash: 1n, durationSeconds: 120, fileSizeBytes: 1_000_000 });
    expect((await groupDuplicates([v1, v2])).length).toBe(0);
  });

  it('does not cluster videos whose keyframes are too different, even with identical duration', async () => {
    const v1 = video('v1', { dHash: 0n, durationSeconds: 10, fileSizeBytes: 1_000_000 });
    const v2 = video('v2', { dHash: 0xffffffffffffffffn, durationSeconds: 10, fileSizeBytes: 1_000_000 });
    expect((await groupDuplicates([v1, v2])).length).toBe(0);
  });

  it('falls back to loose size tolerance for keyframe-matched videos with unknown duration', async () => {
    const v1 = video('v1', { dHash: 0n, durationSeconds: 0, fileSizeBytes: 1_000_000 });
    const v2 = video('v2', { dHash: 1n, durationSeconds: 0, fileSizeBytes: 1_150_000 }); // 15% diff, within 4x the 5% tolerance
    const v3 = video('v3', { dHash: 2n, durationSeconds: 0, fileSizeBytes: 3_000_000 }); // way outside
    const groups = await groupDuplicates([v1, v2, v3]);
    expect(groups.length).toBe(1);
    expect(groups[0].photos.map((p) => p.id).sort()).toEqual(['v1', 'v2']);
  });
});

describe('multi-index hashing produces identical results to exhaustive comparison', () => {
  /** Brute-force reference: every pair, full Hamming distance, union-find.
   * This is what the indexed path must agree with exactly — the blocks are
   * only allowed to narrow the candidate set, never to change an answer. */
  function referenceGroups(items: MediaInfo[], threshold: number): string[][] {
    const n = items.length;
    const parent = Array.from({ length: n }, (_, i) => i);
    const find = (i: number): number => {
      while (parent[i] !== i) {
        parent[i] = parent[parent[i]];
        i = parent[i];
      }
      return i;
    };
    const popcount = (a: bigint, b: bigint) => {
      let x = a ^ b;
      let c = 0;
      while (x !== 0n) {
        c += Number(x & 1n);
        x >>= 1n;
      }
      return c;
    };

    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const a = items[i].dHash;
        const b = items[j].dHash;
        if (a == null || b == null) continue;
        if (popcount(a, b) <= threshold) {
          const ra = find(i);
          const rb = find(j);
          if (ra !== rb) parent[ra] = rb;
        }
      }
    }

    const clusters = new Map<number, string[]>();
    for (let i = 0; i < n; i++) {
      const r = find(i);
      if (!clusters.has(r)) clusters.set(r, []);
      clusters.get(r)!.push(items[i].id);
    }
    return [...clusters.values()]
      .filter((g) => g.length > 1)
      .map((g) => g.sort())
      .sort((a, b) => a[0].localeCompare(b[0]));
  }

  function actualGroups(groups: DuplicateGroup[]): string[][] {
    return groups
      .map((g) => g.photos.map((p) => p.id).sort())
      .sort((a, b) => a[0].localeCompare(b[0]));
  }

  it('agrees with brute force across many randomised libraries', async () => {
    // Deterministic PRNG so any failure is reproducible.
    let seed = 1337;
    const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);
    const rnd64 = () => (BigInt(next()) << 33n) | BigInt(next());

    for (let trial = 0; trial < 25; trial++) {
      const items: MediaInfo[] = [];
      const count = 40 + (next() % 60);

      for (let i = 0; i < count; i++) {
        // Mix of unrelated hashes and deliberate near-duplicates of an
        // earlier item, so clusters of size > 2 actually form.
        let h: bigint;
        if (i > 5 && next() % 3 === 0) {
          const src = items[next() % i].dHash!;
          // Flip 0..10 bits: straddles the threshold in both directions.
          const flips = next() % 11;
          let mask = 0n;
          for (let f = 0; f < flips; f++) mask |= 1n << BigInt(next() % 64);
          h = src ^ mask;
        } else {
          h = rnd64();
        }
        items.push(image(`i${i}`, { dHash: h }));
      }

      const expected = referenceGroups(items, DUPLICATE_HAMMING_THRESHOLD);
      const got = actualGroups(await groupDuplicates(items));
      expect(got).toEqual(expected);
    }
    // Property test, not a unit test: 25 randomised libraries, each checked
    // against a brute-force O(n^2) reference, and groupDuplicates yields to
    // the event loop as it goes. Comfortably under this on an idle machine,
    // but the default 5s is too tight when the suite runs in parallel.
  }, 30_000);

  it('finds exact-duplicate and maximally-distant pairs correctly', async () => {
    const base = 0xa5a5_5a5a_f0f0_0f0fn;
    const identical = image('identical', { dHash: base });
    const same = image('same', { dHash: base });
    // Exactly at the threshold (8 bits flipped) -> must match.
    const atThreshold = image('atThreshold', { dHash: base ^ 0xffn });
    // 9 bits flipped, in a *different* bit region. The region matters:
    // flipping the low 9 bits would put it within 1 bit of `atThreshold`,
    // and union-find would then transitively pull it into the group — which
    // is correct clustering behaviour, but would not test what this asserts.
    const beyond = image('beyond', { dHash: base ^ 0x1ff0000000000n });

    const groups = await groupDuplicates([identical, same, atThreshold, beyond]);
    const ids = groups.map((g) => g.photos.map((p) => p.id).sort());
    expect(ids).toEqual([['atThreshold', 'identical', 'same']]);
  });

  it('ignores items with no hash', async () => {
    const a = image('a', { dHash: 0n });
    const b = image('b', { dHash: 1n });
    const noHash = { ...image('noHash', { dHash: 0n }), dHash: null } as MediaInfo;
    const groups = await groupDuplicates([a, b, noHash]);
    expect(groups.length).toBe(1);
    expect(groups[0].photos.map((p) => p.id).sort()).toEqual(['a', 'b']);
  });
});
