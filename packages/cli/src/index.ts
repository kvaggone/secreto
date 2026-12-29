#!/usr/bin/env node
import type { NoteAsset } from './attachments';
import { Buffer, File } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createNoteUrlHashFragment, decryptNote, encryptNote, fileToNoteAsset, parseNoteUrl } from '@secreto/lib';
import chalk from 'chalk';
import { Command } from 'commander';
import {
  attachmentFileName,
  attachmentSize,
  decodeUtf8Strict,
  formatBytes,
  guessFileType,
  isDirectory,
  isFileAsset,
  resolveAttachmentNames,
  writeAttachment,
} from './attachments';

const __dirname = dirname(fileURLToPath(import.meta.url));

// Read version from package.json — walk up from dist/ or src/
function getVersion(): string {
  try {
    const pkgPath = join(__dirname, '..', 'package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as { version: string };
    return pkg.version;
  } catch {
    return '0.1.0';
  }
}

const DEFAULT_INSTANCE_URL = 'https://secreto.info';

// Instance can be overridden for self-hosted deployments, by flag or environment.
function resolveInstanceUrl(instance?: string): string {
  const raw = instance ?? process.env.SECRETO_INSTANCE_URL ?? DEFAULT_INSTANCE_URL;
  let url: URL;

  try {
    url = new URL(raw);
  } catch {
    console.error(chalk.red(`Invalid instance URL: ${raw}`));
    process.exit(1);
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    console.error(chalk.red(`Invalid instance URL: ${raw} (expected http:// or https://)`));
    process.exit(1);
  }

  return url.origin;
}

// `fetch` reports every transport problem as an opaque "fetch failed", so the
// underlying cause is turned into something actionable here.
function describeNetworkError(err: unknown, instanceUrl: string): string {
  const cause = (err as { cause?: { code?: string; message?: string } } | undefined)?.cause;
  const code = cause?.code;
  const hints: string[] = [];

  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    hints.push(`could not resolve ${new URL(instanceUrl).host} — check DNS and the instance URL`);
  } else if (code === 'ECONNREFUSED') {
    hints.push(`connection refused by ${instanceUrl} — is the instance running?`);
  } else if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') {
    hints.push(`connection to ${instanceUrl} timed out — check network access and firewall rules`);
  } else if (code?.startsWith('CERT_') || code === 'DEPTH_ZERO_SELF_SIGNED_CERT') {
    hints.push(`TLS certificate of ${instanceUrl} was rejected (${code})`);
  } else {
    hints.push(`could not reach ${instanceUrl}`);
  }

  if (process.env.HTTPS_PROXY ?? process.env.https_proxy ?? process.env.HTTP_PROXY ?? process.env.http_proxy) {
    hints.push('a proxy is configured in the environment, but Node.js ignores it unless NODE_USE_ENV_PROXY=1 is set (Node 24+)');
  }

  const detail = cause?.message ?? (err instanceof Error ? err.message : String(err));

  return `${hints.join('; ')} (${detail})`;
}

function isNetworkError(err: unknown): boolean {
  return err instanceof TypeError || Boolean((err as { cause?: unknown } | undefined)?.cause);
}

const TTL_MAP: Record<string, number> = {
  '1h': 3600,
  '1d': 86400,
  '1w': 604800,
  '1m': 2592000,
};

async function promptPassword(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    process.stderr.write(prompt);
    rl.question('', (answer) => {
      rl.close();
      process.stderr.write('\n');
      resolve(answer);
    });
  });
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];

  for await (const chunk of process.stdin) {
    chunks.push(Buffer.from(chunk));
  }

  return Buffer.concat(chunks).toString('utf-8');
}

// Built through the library's own `fileToNoteAsset`, so an attachment sent from
// here is byte-for-byte the shape the web app writes and reads.
async function readAttachment({ path }: { path: string }): Promise<NoteAsset> {
  const buffer = readFileSync(path);
  const fileName = basename(path);

  const file = new File([buffer], fileName, { type: guessFileType({ fileName }) });

  // The library is built for the browser, so it is typed against the DOM's
  // `File`, which carries one extra field: `webkitRelativePath`. Node's `File`
  // has everything the function actually touches — `arrayBuffer`, `name`,
  // `type`, `size` — so the difference is cosmetic, and `node:buffer` is used
  // rather than the global to keep working on Node 18.
  return await fileToNoteAsset({ file: file as unknown as globalThis.File }) as NoteAsset;
}

async function sendNote(text: string, opts: {
  file?: string;
  attach: string[];
  stdin?: boolean;
  ttl: string;
  burn: boolean;
  password?: string;
  instance?: string;
}): Promise<void> {
  const instanceUrl = resolveInstanceUrl(opts.instance);
  let content = text;

  // Piped input keeps the secret out of the shell history and the process list.
  if (opts.stdin || (!content && !opts.file && opts.attach.length === 0 && !process.stdin.isTTY)) {
    content = (await readStdin()).replace(/\n$/, '');
  }

  if (opts.file) {
    try {
      const { text: fileText } = decodeUtf8Strict({ buffer: readFileSync(opts.file) });

      if (fileText === undefined) {
        console.error(chalk.red(`${opts.file} is not valid UTF-8 text.`));
        console.error(chalk.dim('--file puts the file into the note\'s text, which only carries text.'));
        console.error(chalk.dim(`Send it as an attachment instead: secreto send --attach ${opts.file}`));
        process.exit(1);
      }

      content = fileText;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(chalk.red(`Error reading file: ${message}`));
      process.exit(1);
    }
  }

  const assets: NoteAsset[] = [];
  for (const path of opts.attach) {
    try {
      assets.push(await readAttachment({ path }));
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(chalk.red(`Error reading attachment: ${message}`));
      process.exit(1);
    }
  }

  if (!content && assets.length === 0) {
    console.error(chalk.red('No content provided. Pass text as an argument, use --file or --attach, or pipe it to --stdin.'));
    process.exit(1);
  }

  const ttlInSeconds = TTL_MAP[opts.ttl];
  if (ttlInSeconds === undefined) {
    console.error(chalk.red(`Invalid TTL "${opts.ttl}". Valid values: 1h, 1d, 1w, 1m`));
    process.exit(1);
  }

  let encryptionPassword: string | undefined;
  if (opts.password !== undefined) {
    encryptionPassword = opts.password || await promptPassword('Password: ');
  }

  let encryptedPayload: string;
  let encryptionKey: string;

  try {
    ({ encryptedPayload, encryptionKey } = await encryptNote({
      content,
      assets,
      password: encryptionPassword,
    }));
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(chalk.red(`Encryption failed: ${message}`));
    process.exit(1);
  }

  const body = {
    payload: encryptedPayload,
    isPublic: true,
    deleteAfterReading: opts.burn,
    encryptionAlgorithm: 'aes-256-gcm',
    serializationFormat: 'cbor-array',
    ttlInSeconds,
  };

  let noteId: string;
  try {
    const response = await fetch(`${instanceUrl}/api/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      // The instance caps the encrypted payload, so an attachment that is too
      // large fails here rather than locally: only the server knows its limit.
      if (response.status === 413) {
        const total = assets.reduce((sum, asset) => sum + attachmentSize(asset), 0);

        console.error(chalk.red(`The instance refused the note as too large (encrypted payload ${formatBytes(encryptedPayload.length)}${total > 0 ? `, from ${formatBytes(total)} of attachments` : ''}).`));
        console.error(chalk.dim('Encryption and base64 add about a third, so the default 50 MB ceiling is reached by roughly 37 MB of files.'));
        process.exit(1);
      }

      const errorText = await response.text().catch(() => response.statusText);
      throw new Error(`HTTP ${response.status}: ${errorText}`);
    }

    const data = await response.json() as { noteId: string };
    noteId = data.noteId;
  } catch (err: unknown) {
    const message = isNetworkError(err)
      ? describeNetworkError(err, instanceUrl)
      : (err instanceof Error ? err.message : String(err));
    console.error(chalk.red(`Failed to create note: ${message}`));
    process.exit(1);
  }

  const hashFragment = createNoteUrlHashFragment({
    encryptionKey,
    isPasswordProtected: encryptionPassword !== undefined,
    isDeletedAfterReading: opts.burn,
  });

  const noteUrl = `${instanceUrl}/${noteId}#${hashFragment}`;

  const attachmentSummary = assets.length > 0
    ? ` · ${assets.length} attachment${assets.length > 1 ? 's' : ''} (${formatBytes(assets.reduce((sum, asset) => sum + attachmentSize(asset), 0))})`
    : '';

  console.log(chalk.green('Note created successfully!'));
  console.log(chalk.dim(`TTL: ${opts.ttl}${opts.burn ? ' · deletes after reading' : ''}${encryptionPassword !== undefined ? ' · password protected' : ''}${attachmentSummary}`));
  console.log('');
  console.log(noteUrl);
}

function instanceUrlFromNoteUrl(noteUrl: string): string | undefined {
  try {
    return new URL(noteUrl).origin;
  } catch {
    return undefined;
  }
}

function describeAttachments({ assets, names }: { assets: NoteAsset[]; names: string[] }): string {
  return assets
    .map((asset, index) => `  ${names[index]}  (${formatBytes(attachmentSize(asset))})`)
    .join('\n');
}

/**
 * Pick the attachment `--attachment` names.
 *
 * Matched against the name as the sender wrote it and against the name this
 * CLI would save it under, because those differ whenever the original had to
 * be sanitised — and the saved name is the one the user has seen.
 */
function selectAttachment({ assets, names, wanted }: { assets: NoteAsset[]; names: string[]; wanted: string }): NoteAsset | undefined {
  const index = names.findIndex((name, i) => name === wanted || attachmentFileName(assets[i]) === wanted);

  return index === -1 ? undefined : assets[index];
}

type GetOptions = {
  password?: string;
  instance?: string;
  output?: string;
  attachment?: string;
  stdout?: boolean;
  force?: boolean;
};

async function getNote(noteUrl: string, opts: GetOptions): Promise<void> {
  // The note URL already points at an instance, so it wins unless one is given explicitly.
  const instanceUrl = resolveInstanceUrl(opts.instance ?? instanceUrlFromNoteUrl(noteUrl));

  // Checked before the note is fetched: a note that deletes after reading is
  // spent by the request, so a contradictory command must not cost the note.
  if (opts.output && opts.stdout) {
    console.error(chalk.red('--output and --stdout both say where an attachment should go; pass one.'));
    process.exit(1);
  }

  if (opts.attachment && !opts.output && !opts.stdout) {
    console.error(chalk.red('--attachment selects an attachment but does not say where to put it; add --output <path> or --stdout.'));
    process.exit(1);
  }

  let noteId: string;
  let encryptionKey: string;
  let isPasswordProtected: boolean;
  let isDeletedAfterReading: boolean;

  try {
    ({ noteId, encryptionKey, isPasswordProtected, isDeletedAfterReading } = parseNoteUrl({ noteUrl }));
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(chalk.red(`Invalid URL: ${message}`));
    process.exit(1);
  }

  let password: string | undefined = opts.password;
  if (isPasswordProtected && password === undefined) {
    password = await promptPassword('Password: ');
  }

  let notePayload: string;
  let encryptionAlgorithm: string;
  let serializationFormat: string;

  try {
    const response = await fetch(`${instanceUrl}/api/notes/${noteId}`);

    if (!response.ok) {
      if (response.status === 404) {
        console.error(chalk.red('Note not found. It may have expired or already been read.'));
      } else {
        console.error(chalk.red(`HTTP ${response.status}: ${response.statusText}`));
      }
      process.exit(1);
    }

    const data = await response.json() as {
      note: { payload: string; encryptionAlgorithm: string; serializationFormat: string };
    };
    notePayload = data.note.payload;
    encryptionAlgorithm = data.note.encryptionAlgorithm;
    serializationFormat = data.note.serializationFormat;
  } catch (err: unknown) {
    const message = isNetworkError(err)
      ? describeNetworkError(err, instanceUrl)
      : (err instanceof Error ? err.message : String(err));
    console.error(chalk.red(`Failed to fetch note: ${message}`));
    process.exit(1);
  }

  let content: string;
  let allAssets: NoteAsset[];

  try {
    const { note } = await decryptNote({
      encryptedPayload: notePayload,
      encryptionKey,
      password,
      encryptionAlgorithm: encryptionAlgorithm as Parameters<typeof decryptNote>[0]['encryptionAlgorithm'],
      serializationFormat: serializationFormat as Parameters<typeof decryptNote>[0]['serializationFormat'],
    });
    content = note.content;
    allAssets = (note.assets ?? []) as NoteAsset[];
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    if (isPasswordProtected) {
      console.error(chalk.red(`Decryption failed — wrong password? (${message})`));
    } else {
      console.error(chalk.red(`Decryption failed: ${message}`));
    }
    process.exit(1);
  }

  const assets = allAssets.filter(isFileAsset);
  const names = resolveAttachmentNames({ assets });
  const unknownAssetCount = allAssets.length - assets.length;

  // A note that deletes after reading was spent by the request above, so from
  // here on its attachments exist only in this process. Whatever else happens,
  // they are put on disk rather than lost — the one case where writing a
  // secret somewhere nobody asked for beats the alternative.
  const saveWhileWeStillCan = (): string[] => {
    const directory = resolve(process.cwd(), `secreto-${noteId}`);
    const written: string[] = [];

    for (const [index, asset] of assets.entries()) {
      try {
        const { path } = writeAttachment({ directory, fileName: names[index], content: asset.content });
        written.push(path);
      } catch (err: unknown) {
        console.error(chalk.red(`Could not save ${names[index]}: ${err instanceof Error ? err.message : String(err)}`));
      }
    }

    console.error(chalk.yellow(`This note deletes after reading, so the server has already dropped it and it cannot be fetched again. Its ${assets.length === 1 ? 'attachment was' : 'attachments were'} saved rather than lost:`));
    written.forEach(path => console.error(`  ${path}`));

    return written;
  };

  // Used where the command cannot be carried out but the note is already gone.
  const rescue = (reason: string): never => {
    console.error(chalk.red(reason));
    saveWhileWeStillCan();
    process.exit(1);
  };

  if (unknownAssetCount > 0) {
    console.error(chalk.yellow(`Note: ${unknownAssetCount} attachment${unknownAssetCount > 1 ? 's are' : ' is'} of a kind this version does not understand and ${unknownAssetCount > 1 ? 'were' : 'was'} skipped.`));
  }

  if (opts.stdout) {
    if (assets.length === 0) {
      console.error(chalk.red('This note has no attachments, so there is nothing to write to stdout.'));
      process.exit(1);
    }

    let selected: NoteAsset | undefined;

    if (opts.attachment) {
      selected = selectAttachment({ assets, names, wanted: opts.attachment });

      if (!selected) {
        const reason = `No attachment named "${opts.attachment}". This note carries:\n${describeAttachments({ assets, names })}`;

        if (isDeletedAfterReading) {
          rescue(reason);
        }

        console.error(chalk.red(reason));
        process.exit(1);
      }
    } else if (assets.length === 1) {
      selected = assets[0];
    } else {
      const reason = `This note carries ${assets.length} attachments, so --stdout needs --attachment <name> to say which one:\n${describeAttachments({ assets, names })}`;

      if (isDeletedAfterReading) {
        rescue(reason);
      }

      console.error(chalk.red(reason));
      process.exit(1);
    }

    // The note's text goes to stderr so that stdout carries the attachment and
    // nothing else, byte for byte, ready to be piped into another command.
    if (content) {
      console.error(chalk.dim('Note text (not written to stdout):'));
      console.error(content);
    }

    process.stdout.write(selected.content);
    return;
  }

  if (opts.output) {
    if (assets.length === 0) {
      console.log(content);
      console.error(chalk.yellow('This note has no attachments, so --output wrote nothing.'));
      return;
    }

    const selectedIndexes = opts.attachment
      ? names
          .map((name, index) => (name === opts.attachment || attachmentFileName(assets[index]) === opts.attachment ? index : -1))
          .filter(index => index !== -1)
      : assets.map((_, index) => index);

    if (selectedIndexes.length === 0) {
      const reason = `No attachment named "${opts.attachment}". This note carries:\n${describeAttachments({ assets, names })}`;

      if (isDeletedAfterReading) {
        rescue(reason);
      }

      console.error(chalk.red(reason));
      process.exit(1);
    }

    // A single attachment may be given an exact destination file; several of
    // them can only go into a directory.
    const asFile = selectedIndexes.length === 1 && !isDirectory(opts.output);

    const written: string[] = [];
    const failures: string[] = [];

    for (const index of selectedIndexes) {
      const directory = asFile ? dirname(resolve(opts.output)) : resolve(opts.output);
      const fileName = asFile ? basename(resolve(opts.output)) : names[index];

      try {
        const { path } = writeAttachment({ directory, fileName, content: assets[index].content, force: opts.force });
        written.push(path);
      } catch (err: unknown) {
        failures.push(`${names[index]}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (content) {
      console.log(content);
    }

    written.forEach(path => console.error(chalk.green(`Saved ${path}`)));

    if (failures.length > 0) {
      failures.forEach(failure => console.error(chalk.red(failure)));

      if (isDeletedAfterReading && written.length < selectedIndexes.length) {
        console.error(chalk.yellow('This note deletes after reading and cannot be fetched again — rerun with a different --output, or with --force, is no longer possible for what was not saved.'));
      }

      process.exit(1);
    }

    return;
  }

  console.log(content);

  if (assets.length === 0) {
    return;
  }

  if (isDeletedAfterReading) {
    saveWhileWeStillCan();
    return;
  }

  console.error(chalk.dim(`\n${assets.length} attachment${assets.length > 1 ? 's' : ''} in this note:`));
  console.error(chalk.dim(describeAttachments({ assets, names })));
  console.error(chalk.dim(`\nSave ${assets.length > 1 ? 'them' : 'it'}:  secreto get <url> --output <directory>`));
  console.error(chalk.dim(`Pipe one onward:  secreto get <url> --attachment ${names[0]} --stdout`));
}

const program = new Command();

program
  .name('secreto')
  .description('CLI for Secreto — send and receive encrypted notes from your terminal')
  .version(getVersion());

program
  .command('send [text]')
  .description('Encrypt and send a note; prints the shareable URL')
  .option('-f, --file <path>', 'read the note\'s text from a file (text only; use --attach for a file to keep)')
  .option('-a, --attach <path>', 'attach a file, byte for byte, under its own name (repeatable)', (value: string, previous: string[]) => [...previous, value], [])
  .option('--stdin', 'read content from standard input', false)
  .option('--ttl <duration>', 'expiration: 1h, 1d, 1w, or 1m', '1d')
  .option('--burn', 'delete note after the first read', false)
  .option('-p, --password [pass]', 'add password protection (omit value to be prompted)')
  .option('--instance <url>', 'Secreto instance to use (default: $SECRETO_INSTANCE_URL or https://secreto.info)')
  .action(async (text: string | undefined, opts: {
    file?: string;
    attach: string[];
    stdin?: boolean;
    ttl: string;
    burn: boolean;
    password?: string | boolean;
    instance?: string;
  }) => {
    // --password with no value comes in as true (boolean) from commander;
    // an empty string makes sendNote prompt for it later.
    const passwordOpt = opts.password !== undefined
      ? (opts.password === true ? '' : opts.password as string)
      : undefined;

    await sendNote(text ?? '', {
      file: opts.file,
      attach: opts.attach,
      stdin: opts.stdin,
      ttl: opts.ttl,
      burn: opts.burn,
      password: passwordOpt,
      instance: opts.instance,
    });
  });

program
  .command('get <url>')
  .description('Fetch and decrypt a note from a Secreto URL')
  .option('-p, --password <pass>', 'password (if note is password-protected; omit to be prompted)')
  .option('-o, --output <path>', 'save attachments to this file or directory')
  .option('--attachment <name>', 'with --output or --stdout, act on this attachment only')
  .option('--stdout', 'write one attachment to standard output, unchanged', false)
  .option('--force', 'overwrite existing files when saving', false)
  .option('--instance <url>', 'Secreto instance to use (default: taken from the note URL)')
  .action(async (url: string, opts: GetOptions) => {
    await getNote(url, opts);
  });

program.parseAsync(process.argv).catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(chalk.red(`Unexpected error: ${message}`));
  process.exit(1);
});
