import { Buffer } from 'node:buffer';
import { createHash, randomBytes } from 'node:crypto';
import { decryptNote, encryptNote, fileToNoteAsset, noteAssetToFile } from '@secreto/lib';
import { describe, expect, test } from 'vitest';
import { attachmentFileName, isFileAsset, resolveAttachmentNames } from './attachments';

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

// What the CLI does when it reads a `--attach` path, minus the filesystem.
async function attach({ name, bytes, type = 'application/octet-stream' }: { name: string; bytes: Uint8Array; type?: string }) {
  // Copied into a plainly-owned Uint8Array: `Blob` takes a view onto an
  // `ArrayBuffer`, and a Node `Buffer` may be a view onto a shared pool.
  return await fileToNoteAsset({ file: new File([new Uint8Array(bytes)], name, { type }) });
}

async function roundTrip({ content = '', assets = [], password }: { content?: string; assets?: Awaited<ReturnType<typeof attach>>[]; password?: string }) {
  const { encryptedPayload, encryptionKey } = await encryptNote({ content, assets, password });
  const { note } = await decryptNote({ encryptedPayload, encryptionKey, password });

  return note;
}

describe('attachments survive the trip to the server and back', () => {
  test('a binary file comes back byte for byte', async () => {
    // Random bytes are the case that broke before: read as UTF-8 text, every
    // byte that is not valid UTF-8 came back as U+FFFD.
    const bytes = randomBytes(64 * 1024);
    const digest = sha256(bytes);

    const note = await roundTrip({ assets: [await attach({ name: 'keystore.p12', bytes })] });

    expect(note.assets).toHaveLength(1);
    expect(sha256(note.assets[0].content)).toBe(digest);
    expect(note.assets[0].content.byteLength).toBe(bytes.byteLength);
  });

  test('every byte value survives, including the ones UTF-8 cannot represent', async () => {
    const bytes = new Uint8Array(256);
    for (let i = 0; i < 256; i++) {
      bytes[i] = i;
    }

    const note = await roundTrip({ assets: [await attach({ name: 'all-bytes.bin', bytes })] });

    expect(Buffer.from(note.assets[0].content).equals(Buffer.from(bytes))).toBe(true);
  });

  test('several attachments keep their order, names and contents', async () => {
    const files = [
      { name: 'AuthKey_ABC.p8', bytes: Buffer.from('-----BEGIN PRIVATE KEY-----\nnot a real key\n-----END PRIVATE KEY-----\n') },
      { name: 'service-account.json', bytes: Buffer.from('{"type":"service_account"}') },
      { name: 'keystore.p12', bytes: randomBytes(2048) },
    ];

    const note = await roundTrip({ assets: await Promise.all(files.map(file => attach(file))) });

    expect(note.assets).toHaveLength(3);

    files.forEach((file, index) => {
      expect(attachmentFileName(note.assets[index])).toBe(file.name);
      expect(sha256(note.assets[index].content)).toBe(sha256(file.bytes));
    });
  });

  test('text and attachments travel together', async () => {
    const note = await roundTrip({
      content: 'The passphrase is in the other note.',
      assets: [await attach({ name: 'id_ed25519', bytes: Buffer.from('private key body') })],
    });

    expect(note.content).toBe('The passphrase is in the other note.');
    expect(Buffer.from(note.assets[0].content).toString('utf-8')).toBe('private key body');
  });

  test('an attachment can travel with no text at all', async () => {
    const note = await roundTrip({ assets: [await attach({ name: 'only.bin', bytes: Buffer.from([1, 2, 3]) })] });

    expect(note.content).toBe('');
    expect(note.assets).toHaveLength(1);
  });

  test('an empty file arrives as an empty file, not as a missing one', async () => {
    const note = await roundTrip({ assets: [await attach({ name: 'empty.env', bytes: new Uint8Array(0) })] });

    expect(note.assets).toHaveLength(1);
    expect(note.assets[0].content.byteLength).toBe(0);
    expect(attachmentFileName(note.assets[0])).toBe('empty.env');
  });

  test('names with spaces and non-latin letters come back unchanged', async () => {
    const names = ['my service account.json', 'ключ от сервера.pem', 'clé privée.p8', '🔑 key.txt'];

    const note = await roundTrip({ assets: await Promise.all(names.map(name => attach({ name, bytes: Buffer.from('x') }))) });

    expect(note.assets.map(attachmentFileName)).toEqual(names);
    expect(resolveAttachmentNames({ assets: note.assets })).toEqual(names);
  });

  test('a hostile name survives the trip and is defused only on the way to disk', async () => {
    // The name is carried verbatim — the note format is not the place to
    // rewrite it — and is reduced to a bare file name when saving.
    const note = await roundTrip({ assets: [await attach({ name: '../../etc/passwd', bytes: Buffer.from('root:x:0:0') })] });

    expect(attachmentFileName(note.assets[0])).toBe('../../etc/passwd');
    expect(resolveAttachmentNames({ assets: note.assets })).toEqual(['passwd']);
  });

  test('a password protects the attachment as well as the text', async () => {
    const bytes = randomBytes(1024);

    const { encryptedPayload, encryptionKey } = await encryptNote({
      content: 'with a password',
      assets: [await attach({ name: 'secret.bin', bytes })],
      password: 'correct horse battery staple',
    });

    const { note } = await decryptNote({ encryptedPayload, encryptionKey, password: 'correct horse battery staple' });
    expect(sha256(note.assets[0].content)).toBe(sha256(bytes));

    await expect(decryptNote({ encryptedPayload, encryptionKey, password: 'wrong' })).rejects.toThrow();
    await expect(decryptNote({ encryptedPayload, encryptionKey })).rejects.toThrow();
  });

  test('the encrypted payload reveals neither the contents nor the names', async () => {
    const { encryptedPayload } = await encryptNote({
      content: 'nothing to see',
      assets: [await attach({ name: 'production-key.pem', bytes: Buffer.from('BEGIN CANARY private material END CANARY') })],
    });

    expect(encryptedPayload).not.toContain('CANARY');
    expect(encryptedPayload).not.toContain('production-key');
  });
});

describe('what the web app and the CLI agree on', () => {
  test('an attachment keeps the metadata the web app writes and reads', async () => {
    const bytes = Buffer.from('file body');
    const asset = await attach({ name: 'notes.txt', bytes, type: 'text/plain' });

    // The web app builds assets with exactly these fields, and reads them back
    // through noteAssetToFile; a CLI attachment has to be indistinguishable.
    expect(asset.metadata).toEqual({ type: 'file', fileType: 'text/plain', name: 'notes.txt', size: bytes.byteLength });

    const note = await roundTrip({ assets: [asset] });
    const file = await noteAssetToFile({ noteAsset: note.assets[0] });

    expect(file.name).toBe('notes.txt');
    expect(file.type).toBe('text/plain');
    expect(Buffer.from(await file.arrayBuffer()).equals(bytes)).toBe(true);
  });

  test('a note with no attachments still decrypts, as every old note must', async () => {
    const note = await roundTrip({ content: 'plain old note' });

    expect(note.content).toBe('plain old note');
    expect(note.assets).toEqual([]);
    expect(note.assets.filter(isFileAsset)).toEqual([]);
  });
});
