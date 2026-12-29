import { Buffer } from 'node:buffer';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileToNoteAsset } from '@secreto/lib';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  attachmentFileName,
  decodeUtf8Strict,
  formatBytes,
  guessFileType,
  isFileAsset,
  resolveAttachmentNames,
  safeAttachmentName,
  writeAttachment,
} from './attachments';

function asset({ name, size = 0 }: { name: string; size?: number }) {
  return {
    metadata: { type: 'file', name, fileType: 'application/octet-stream', size },
    content: new Uint8Array(size),
  };
}

describe('safeAttachmentName', () => {
  test('keeps an ordinary name as it is, spaces and non-latin letters included', () => {
    expect(safeAttachmentName({ name: 'AuthKey_ABC123.p8', index: 0 })).toBe('AuthKey_ABC123.p8');
    expect(safeAttachmentName({ name: 'my service account.json', index: 0 })).toBe('my service account.json');
    expect(safeAttachmentName({ name: 'ключ от сервера.pem', index: 0 })).toBe('ключ от сервера.pem');
  });

  test('keeps only the last segment of a sender-supplied path', () => {
    // The name travels inside the note and is written by the sender, so a path
    // in it is an attempt to choose where the file lands, not a file name.
    expect(safeAttachmentName({ name: '../../etc/passwd', index: 0 })).toBe('passwd');
    expect(safeAttachmentName({ name: '/etc/shadow', index: 0 })).toBe('shadow');
    expect(safeAttachmentName({ name: 'a/b/c/key.pem', index: 0 })).toBe('key.pem');
  });

  test('also drops Windows path separators, whatever platform we run on', () => {
    expect(safeAttachmentName({ name: 'C:\\Windows\\System32\\drivers\\etc\\hosts', index: 0 })).toBe('hosts');
    expect(safeAttachmentName({ name: '..\\..\\secret.txt', index: 0 })).toBe('secret.txt');
  });

  test('strips control characters, which can hide a separator from a careless check', () => {
    expect(safeAttachmentName({ name: 'in\u0000nocent.txt', index: 0 })).toBe('innocent.txt');
    expect(safeAttachmentName({ name: 'a\nb.txt', index: 0 })).toBe('ab.txt');
    expect(safeAttachmentName({ name: '..\u0000/../x', index: 0 })).toBe('x');
  });

  test('falls back to a positional name when nothing usable is left', () => {
    expect(safeAttachmentName({ name: '..', index: 0 })).toBe('attachment-1');
    expect(safeAttachmentName({ name: '.', index: 1 })).toBe('attachment-2');
    expect(safeAttachmentName({ name: '', index: 2 })).toBe('attachment-3');
    expect(safeAttachmentName({ name: '/', index: 3 })).toBe('attachment-4');
    expect(safeAttachmentName({ name: '///', index: 0 })).toBe('attachment-1');
  });

  test('shortens an over-long name but keeps its extension', () => {
    const name = `${'a'.repeat(500)}.pem`;
    const result = safeAttachmentName({ name, index: 0 });

    expect(result.length).toBeLessThanOrEqual(200);
    expect(result.endsWith('.pem')).toBe(true);
  });

  test('never returns something that still addresses a directory', () => {
    const hostile = ['../x', '..\\x', 'a/../../b', './../../c', '\u0000/..', 'x/..', '....//....//etc/passwd'];

    for (const name of hostile) {
      const result = safeAttachmentName({ name, index: 0 });

      expect(result).not.toContain('/');
      expect(result).not.toContain('\\');
      expect(result).not.toBe('..');
      expect(result).not.toBe('.');
    }
  });
});

describe('resolveAttachmentNames', () => {
  test('gives every attachment its own name when the sender repeated one', () => {
    const names = resolveAttachmentNames({ assets: [asset({ name: 'key.pem' }), asset({ name: 'key.pem' }), asset({ name: 'key.pem' })] });

    expect(names).toEqual(['key.pem', 'key-2.pem', 'key-3.pem']);
    expect(new Set(names).size).toBe(3);
  });

  test('separates names that only differ in what sanitising removes', () => {
    const names = resolveAttachmentNames({ assets: [asset({ name: 'a/key.pem' }), asset({ name: 'b/key.pem' })] });

    expect(names).toEqual(['key.pem', 'key-2.pem']);
  });

  test('numbers extension-less names without inventing one', () => {
    expect(resolveAttachmentNames({ assets: [asset({ name: 'id_rsa' }), asset({ name: 'id_rsa' })] })).toEqual(['id_rsa', 'id_rsa-2']);
  });
});

describe('decodeUtf8Strict', () => {
  test('accepts text, including non-latin letters and emoji', () => {
    for (const text of ['hello', 'ключ', '🙂 mixed', '']) {
      expect(decodeUtf8Strict({ buffer: Buffer.from(text, 'utf-8') }).text).toBe(text);
    }
  });

  test('rejects bytes that are not UTF-8 instead of replacing them', () => {
    // These are the bytes that `toString` would quietly turn into U+FFFD,
    // which is exactly how a binary file used to be sent corrupted.
    const binary = Buffer.from([0x50, 0x4B, 0x03, 0x04, 0xFF, 0xFE, 0x00, 0x80, 0x81]);

    expect(decodeUtf8Strict({ buffer: binary }).text).toBeUndefined();
  });

  test('rejects a lone surrogate half and a truncated multi-byte sequence', () => {
    expect(decodeUtf8Strict({ buffer: Buffer.from([0xED, 0xA0, 0x80]) }).text).toBeUndefined();
    expect(decodeUtf8Strict({ buffer: Buffer.from([0xE2, 0x82]) }).text).toBeUndefined();
  });

  test('accepts a NUL byte, which is valid UTF-8 even if unusual in text', () => {
    expect(decodeUtf8Strict({ buffer: Buffer.from('a\u0000b', 'utf-8') }).text).toBe('a\u0000b');
  });
});

describe('guessFileType', () => {
  test('declares anything unrecognised binary, which is always safe to download', () => {
    expect(guessFileType({ fileName: 'keystore.p12' })).toBe('application/octet-stream');
    expect(guessFileType({ fileName: 'noextension' })).toBe('application/octet-stream');
  });

  test('recognises the text formats worth previewing', () => {
    expect(guessFileType({ fileName: 'sa.json' })).toBe('application/json');
    expect(guessFileType({ fileName: 'AuthKey.p8' })).toBe('text/plain');
    expect(guessFileType({ fileName: 'UPPER.JSON' })).toBe('application/json');
  });
});

describe('formatBytes', () => {
  test('reads naturally at every scale', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(1024 * 1024 * 37)).toBe('37 MB');
  });
});

describe('isFileAsset', () => {
  test('passes a file and refuses a kind this version does not know', () => {
    expect(isFileAsset(asset({ name: 'x' }))).toBe(true);
    expect(isFileAsset({ metadata: { type: 'something-else' }, content: new Uint8Array() })).toBe(false);
  });
});

describe('the shape the library actually produces', () => {
  test('an asset built by the library is one these helpers understand', async () => {
    // Ties this module to @secreto/lib: if the asset shape changes upstream,
    // this fails rather than the CLI quietly saving files named "attachment-1".
    const built = await fileToNoteAsset({ file: new File([Buffer.from('hello')], 'ключ от сервера.pem', { type: 'text/plain' }) });

    expect(isFileAsset(built)).toBe(true);
    expect(attachmentFileName(built)).toBe('ключ от сервера.pem');
    expect(resolveAttachmentNames({ assets: [built] })).toEqual(['ключ от сервера.pem']);
    expect(Buffer.from(built.content).toString('utf-8')).toBe('hello');
  });
});

describe('writeAttachment', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'secreto-cli-test-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  test('writes the bytes unchanged and readable only by their owner', () => {
    const content = new Uint8Array([0x00, 0xFF, 0x10, 0x80]);

    const { path } = writeAttachment({ directory, fileName: 'key.bin', content });

    expect(readFileSync(path).equals(Buffer.from(content))).toBe(true);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  test('creates the directory it is given, reachable only by its owner', () => {
    const nested = join(directory, 'deeper');

    writeAttachment({ directory: nested, fileName: 'a.txt', content: new Uint8Array([1]) });

    expect(statSync(nested).mode & 0o777).toBe(0o700);
  });

  test('refuses to overwrite an existing file, and says how to insist', () => {
    writeFileSync(join(directory, 'taken.txt'), 'original');

    expect(() => writeAttachment({ directory, fileName: 'taken.txt', content: new Uint8Array([1]) }))
      .toThrow(/already exists/);

    expect(readFileSync(join(directory, 'taken.txt'), 'utf-8')).toBe('original');
  });

  test('overwrites only when forced', () => {
    writeFileSync(join(directory, 'taken.txt'), 'original');

    const { path } = writeAttachment({ directory, fileName: 'taken.txt', content: Buffer.from('replaced'), force: true });

    expect(readFileSync(path, 'utf-8')).toBe('replaced');
  });

  test('does not write through a symbolic link planted at the target name', () => {
    // Without O_EXCL/O_NOFOLLOW this would write into the link's target,
    // which is how an attachment escapes the directory it was sent to.
    const outside = join(directory, 'outside.txt');
    const sandbox = join(directory, 'sandbox');

    writeFileSync(outside, 'untouched');
    mkdirSync(sandbox);
    symlinkSync(outside, join(sandbox, 'innocent.txt'));

    expect(() => writeAttachment({ directory: sandbox, fileName: 'innocent.txt', content: Buffer.from('owned') }))
      .toThrow();

    expect(readFileSync(outside, 'utf-8')).toBe('untouched');
  });

  test('does not write through a symbolic link even when forced', () => {
    const outside = join(directory, 'outside.txt');
    const sandbox = join(directory, 'sandbox');

    writeFileSync(outside, 'untouched');
    mkdirSync(sandbox);
    symlinkSync(outside, join(sandbox, 'innocent.txt'));

    expect(() => writeAttachment({ directory: sandbox, fileName: 'innocent.txt', content: Buffer.from('owned'), force: true }))
      .toThrow();

    expect(readFileSync(outside, 'utf-8')).toBe('untouched');
  });

  test('refuses a file name that would land outside the directory', () => {
    // safeAttachmentName removes these first; this is the second line of
    // defence, for a caller that forgets to sanitise.
    expect(() => writeAttachment({ directory, fileName: '../escaped.txt', content: new Uint8Array([1]) }))
      .toThrow(/outside/);
  });

  test('writes an empty attachment rather than skipping it', () => {
    const { path } = writeAttachment({ directory, fileName: 'empty.bin', content: new Uint8Array(0) });

    expect(statSync(path).size).toBe(0);
  });

  test('resolves a symlinked destination directory to where it really is', () => {
    const real = join(directory, 'real');
    const link = join(directory, 'link');

    mkdirSync(real);
    symlinkSync(real, link);

    const { path } = writeAttachment({ directory: link, fileName: 'a.txt', content: Buffer.from('x') });

    // Compared through realpathSync on both sides: on macOS the temporary
    // directory is itself reached through a symlink, so the two spellings of
    // the same directory differ as strings.
    expect(path).toBe(join(realpathSync(real), 'a.txt'));
    expect(readFileSync(join(real, 'a.txt'), 'utf-8')).toBe('x');
  });

  test('reports a directory it cannot write into instead of failing silently', () => {
    const locked = join(directory, 'locked');
    mkdirSync(locked, { mode: 0o500 });

    try {
      expect(() => writeAttachment({ directory: locked, fileName: 'a.txt', content: new Uint8Array([1]) })).toThrow();
    } finally {
      chmodSync(locked, 0o700);
    }
  });
});
