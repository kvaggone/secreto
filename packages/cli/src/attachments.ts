import { Buffer } from 'node:buffer';
import { closeSync, constants, mkdirSync, openSync, realpathSync, statSync, writeSync } from 'node:fs';
import { basename, dirname, extname, resolve } from 'node:path';

export {
  attachmentFileName,
  attachmentSize,
  decodeUtf8Strict,
  formatBytes,
  guessFileType,
  isDirectory,
  isFileAsset,
  resolveAttachmentNames,
  safeAttachmentName,
  writeAttachment,
};
export type { NoteAsset };

// Structurally the `NoteAsset` of @secreto/lib, restated here because the
// package exports the helpers but not the type. `attachments.test.ts` feeds a
// real `fileToNoteAsset` result through these functions, so a change to the
// shape upstream fails the tests rather than drifting silently.
type NoteAsset = {
  metadata: { type: string; [key: string]: unknown };
  // Narrowed like the library's own: WebCrypto and Blob take a view onto an
  // `ArrayBuffer`, not onto any `ArrayBufferLike`. Keeping this wider made the
  // two types stop matching the moment the library named its backing store.
  content: Uint8Array<ArrayBuffer>;
};

// The web app stores every attachment with metadata.type === 'file'. Anything
// else is a kind this version does not understand, and is left alone instead
// of being written to disk under a guessed name.
function isFileAsset(asset: NoteAsset): boolean {
  return asset?.metadata?.type === 'file';
}

function attachmentFileName(asset: NoteAsset): string {
  const name = asset.metadata.name;

  return typeof name === 'string' ? name : '';
}

function attachmentSize(asset: NoteAsset): number {
  return asset.content.byteLength;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }

  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;

  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }

  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

// Only the extensions worth distinguishing: the type travels in the note and
// decides how the web app previews the attachment. Anything unrecognised is
// declared binary, which is always safe to download.
const FILE_TYPE_BY_EXTENSION: Record<string, string> = {
  '.csv': 'text/csv',
  '.env': 'text/plain',
  '.json': 'application/json',
  '.key': 'text/plain',
  '.md': 'text/markdown',
  '.pem': 'text/plain',
  '.p8': 'text/plain',
  '.txt': 'text/plain',
  '.xml': 'application/xml',
  '.yaml': 'text/yaml',
  '.yml': 'text/yaml',
};

function guessFileType({ fileName }: { fileName: string }): string {
  return FILE_TYPE_BY_EXTENSION[extname(fileName).toLowerCase()] ?? 'application/octet-stream';
}

// Matching control characters is the point: they are what a crafted name
// hides a path separator behind.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F]/g;
// Windows forbids these in a name, and a stray one is a sign of a crafted
// name rather than a real file.
const RESERVED_CHARACTERS = /[<>:"|?*]/g;
const MAX_NAME_LENGTH = 200;

/**
 * Reduce a sender-controlled attachment name to a bare file name.
 *
 * The name arrives inside the note, so it is written by whoever created it and
 * is never to be trusted: it may carry a path, traverse upwards, or hide a
 * separator inside control characters. Everything but the last segment is
 * dropped — against both separators, since the sender may have been on
 * Windows — and what remains can no longer address a directory.
 *
 * A name that survives as empty, `.` or `..` is replaced by a positional one,
 * so an attachment is never skipped for being badly named.
 */
function safeAttachmentName({ name, index }: { name: string; index: number }): string {
  const fallback = `attachment-${index + 1}`;

  const lastSegment = name
    .replace(CONTROL_CHARACTERS, '')
    .split(/[/\\]/)
    .filter(Boolean)
    .pop() ?? '';

  // `basename` is belt and braces: the split above has already removed every
  // separator this platform knows.
  let cleaned = basename(lastSegment)
    .replace(RESERVED_CHARACTERS, '')
    // A trailing dot or space is dropped by Windows when creating the file,
    // which would make two different names collide.
    .replace(/[\s.]+$/, '')
    .trim();

  if (cleaned === '' || cleaned === '.' || cleaned === '..') {
    return fallback;
  }

  if (cleaned.length > MAX_NAME_LENGTH) {
    const extension = extname(cleaned).slice(0, 16);
    cleaned = cleaned.slice(0, MAX_NAME_LENGTH - extension.length) + extension;
  }

  return cleaned;
}

/**
 * Name every attachment of a note, safely and without collisions.
 *
 * Two attachments may legitimately carry the same name — the web app allows
 * it, and a sender may also have chosen names that only differ in characters
 * this module strips. Writing them in turn would make the second one fail, or
 * with `--force` overwrite the first, so a counter is inserted before the
 * extension instead. Returned in the order of the assets, one name each.
 */
function resolveAttachmentNames({ assets }: { assets: NoteAsset[] }): string[] {
  const taken = new Set<string>();

  return assets.map((asset, index) => {
    const base = safeAttachmentName({ name: attachmentFileName(asset), index });

    if (!taken.has(base)) {
      taken.add(base);
      return base;
    }

    const extension = extname(base);
    const stem = base.slice(0, base.length - extension.length);

    for (let counter = 2; ; counter++) {
      const candidate = `${stem}-${counter}${extension}`;

      if (!taken.has(candidate)) {
        taken.add(candidate);
        return candidate;
      }
    }
  });
}

/**
 * Decode bytes as UTF-8, or report that they are not UTF-8 at all.
 *
 * `Buffer.toString('utf-8')` never fails: it swaps every byte it cannot decode
 * for U+FFFD and hands back a string that looks fine. Encoding the result and
 * comparing it with the original is what actually detects the damage, so a
 * binary file is refused instead of being sent corrupted.
 */
function decodeUtf8Strict({ buffer }: { buffer: Buffer }): { text: string } | { text: undefined } {
  const text = buffer.toString('utf-8');

  if (!Buffer.from(text, 'utf-8').equals(buffer)) {
    return { text: undefined };
  }

  return { text };
}

/**
 * Write one attachment inside `directory`, and nowhere else.
 *
 * `wx` is `O_CREAT | O_EXCL | O_WRONLY`, and `O_EXCL` refuses to follow a
 * symlink: a planted link named like the attachment makes the call fail rather
 * than write through it. With `force` the file may be replaced, so `O_NOFOLLOW`
 * takes over that duty, since `O_EXCL` is gone. The mode is applied by `open`
 * itself, so the bytes are never briefly readable by others.
 */
function writeAttachment({
  directory,
  fileName,
  content,
  force = false,
}: {
  directory: string;
  fileName: string;
  content: Uint8Array;
  force?: boolean;
}): { path: string } {
  mkdirSync(directory, { recursive: true, mode: 0o700 });

  // Resolve the directory before joining, so a symlinked directory is
  // compared as its real location rather than its name.
  const realDirectory = realpathSync(directory);
  const path = resolve(realDirectory, fileName);

  if (dirname(path) !== realDirectory) {
    throw new Error(`Refusing to write "${fileName}": it would land outside ${realDirectory}`);
  }

  const flags = force
    ? constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW
    : constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL;

  let fd: number;
  try {
    fd = openSync(path, flags, 0o600);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;

    if (code === 'EEXIST') {
      throw new Error(`${path} already exists — pass --force to overwrite it`);
    }

    if (code === 'ELOOP') {
      throw new Error(`${path} is a symbolic link — refusing to write through it`);
    }

    throw error;
  }

  try {
    writeSync(fd, content);
  } finally {
    closeSync(fd);
  }

  return { path };
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
