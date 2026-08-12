import { categoryOf, nameAndExt, looksUnused, markDuplicates, UNUSED_AGE_MS, UNUSED_SIZE_BYTES } from '../junkClassify';
import type { JunkFile } from '../../models/JunkFile';
import { isJunkCandidate } from '../../models/JunkFile';

describe('categoryOf', () => {
  it('classifies known extensions', () => {
    expect(categoryOf('.apk')).toBe('apk');
    expect(categoryOf('.zip')).toBe('archive');
    expect(categoryOf('.pdf')).toBe('document');
    expect(categoryOf('.tmp')).toBe('cache');
  });

  it('returns null for media extensions — not this scanner\'s job', () => {
    expect(categoryOf('.jpg')).toBeNull();
    expect(categoryOf('.mp4')).toBeNull();
    expect(categoryOf('.heic')).toBeNull();
  });

  it('falls back to "other" for unrecognized extensions', () => {
    expect(categoryOf('.xyz')).toBe('other');
    expect(categoryOf('')).toBe('other');
  });
});

describe('nameAndExt', () => {
  it('extracts and lowercases the extension from a SAF uri', () => {
    expect(nameAndExt('content://tree/primary/Download/Report.PDF')).toEqual({
      name: 'Report.PDF',
      ext: '.pdf',
    });
  });

  it('decodes URL-encoded filenames', () => {
    expect(nameAndExt('content://tree/Download/My%20File.apk').name).toBe('My File.apk');
  });

  it('handles files with no extension', () => {
    expect(nameAndExt('content://tree/Download/README')).toEqual({ name: 'README', ext: '' });
  });
});

describe('looksUnused', () => {
  const now = 1_700_000_000_000;

  it('flags large + old files', () => {
    const modified = new Date(now - UNUSED_AGE_MS - 1000);
    expect(looksUnused(UNUSED_SIZE_BYTES + 1, modified, now)).toBe(true);
  });

  it('does not flag large + recent files', () => {
    const modified = new Date(now - 1000);
    expect(looksUnused(UNUSED_SIZE_BYTES + 1, modified, now)).toBe(false);
  });

  it('does not flag small + old files', () => {
    const modified = new Date(now - UNUSED_AGE_MS - 1000);
    expect(looksUnused(1000, modified, now)).toBe(false);
  });
});

function file(id: string, opts: Partial<JunkFile> = {}): JunkFile {
  return {
    id,
    uri: id,
    name: id,
    category: 'document',
    extension: '.pdf',
    sizeBytes: 1000,
    modified: new Date(),
    duplicateGroupId: null,
    looksUnused: false,
    ...opts,
  };
}

describe('markDuplicates', () => {
  it('groups files with matching extension + exact size', () => {
    const a = file('a', { extension: '.pdf', sizeBytes: 500_000 });
    const b = file('b', { extension: '.pdf', sizeBytes: 500_000 });
    const c = file('c', { extension: '.pdf', sizeBytes: 500_001 }); // 1 byte off — no match

    const result = markDuplicates([a, b, c]);
    expect(result.find((f) => f.id === 'a')!.duplicateGroupId).not.toBeNull();
    expect(result.find((f) => f.id === 'a')!.duplicateGroupId).toBe(result.find((f) => f.id === 'b')!.duplicateGroupId);
    expect(result.find((f) => f.id === 'c')!.duplicateGroupId).toBeNull();
  });

  it('does not match same size across different extensions', () => {
    const a = file('a', { extension: '.pdf', sizeBytes: 500_000 });
    const b = file('b', { extension: '.zip', sizeBytes: 500_000 });
    const result = markDuplicates([a, b]);
    expect(result.every((f) => f.duplicateGroupId === null)).toBe(true);
  });

  it('ignores zero-byte files (never treated as duplicates of each other)', () => {
    const a = file('a', { sizeBytes: 0 });
    const b = file('b', { sizeBytes: 0 });
    const result = markDuplicates([a, b]);
    expect(result.every((f) => f.duplicateGroupId === null)).toBe(true);
  });
});

describe('isJunkCandidate', () => {
  it('flags APKs regardless of age/duplicate status', () => {
    expect(isJunkCandidate(file('a', { category: 'apk', looksUnused: false, duplicateGroupId: null }))).toBe(true);
  });

  it('flags duplicates and unused files', () => {
    expect(isJunkCandidate(file('a', { duplicateGroupId: 'x' }))).toBe(true);
    expect(isJunkCandidate(file('a', { looksUnused: true }))).toBe(true);
  });

  it('does not flag an ordinary recent unique document', () => {
    expect(isJunkCandidate(file('a', { category: 'document', looksUnused: false, duplicateGroupId: null }))).toBe(
      false,
    );
  });
});

describe('device-wide scan coverage', () => {
  it('classifies audio files as their own category', () => {
    for (const ext of ['.mp3', '.m4a', '.flac', '.wav', '.ogg', '.opus', '.aac', '.wma']) {
      expect(categoryOf(ext)).toBe('audio');
    }
  });

  it('classifies the wider set of installer and archive extensions', () => {
    for (const ext of ['.apk', '.xapk', '.apks', '.apkm', '.obb']) {
      expect(categoryOf(ext)).toBe('apk');
    }
    for (const ext of ['.zip', '.rar', '.7z', '.tar', '.gz', '.bz2', '.xz', '.iso', '.tgz']) {
      expect(categoryOf(ext)).toBe('archive');
    }
  });

  it('classifies additional document and partial-download extensions', () => {
    for (const ext of ['.epub', '.mobi', '.rtf', '.odt', '.ods']) {
      expect(categoryOf(ext)).toBe('document');
    }
    for (const ext of ['.download', '.partial', '.crdownload', '.part']) {
      expect(categoryOf(ext)).toBe('cache');
    }
  });

  it('still leaves photos and videos to the media scanner', () => {
    for (const ext of ['.jpg', '.png', '.heic', '.mp4', '.mov', '.webm']) {
      expect(categoryOf(ext)).toBeNull();
    }
  });
});

describe('isJunkCandidate — audio safety', () => {
  function file(overrides: Partial<JunkFile>): JunkFile {
    return {
      id: 'x',
      uri: 'file:///x',
      name: 'x',
      category: 'other',
      extension: '.x',
      sizeBytes: 100 * 1024 * 1024,
      modified: new Date(0),
      duplicateGroupId: null,
      looksUnused: true,
      ...overrides,
    };
  }

  it('never pre-selects old, large audio for deletion', () => {
    // A music library is not junk just because it hasn't been touched in
    // months. Pre-ticking someone's music would be an unrecoverable mistake.
    expect(isJunkCandidate(file({ category: 'audio', looksUnused: true }))).toBe(false);
  });

  it('still pre-selects exact-duplicate audio', () => {
    expect(
      isJunkCandidate(file({ category: 'audio', duplicateGroupId: 'dup-1' })),
    ).toBe(true);
  });

  it('still pre-selects APKs and old large non-audio files', () => {
    expect(isJunkCandidate(file({ category: 'apk', looksUnused: false }))).toBe(true);
    expect(isJunkCandidate(file({ category: 'archive', looksUnused: true }))).toBe(true);
  });
});
