import type { Storage } from '../../storage/storage.types';
import { Buffer } from 'node:buffer';
import * as crypto from 'node:crypto';
import { injectArguments } from '@corentinth/chisels';

export { createOtpRepository };
export type { OtpRecord };

type OtpRecord = {
  codeHash: string;
  email: string;
  attempts: number;
  expiresAt: string;
};

// Used only when no secret is configured: a per-process random key is still far better
// than an unkeyed digest, even though it invalidates outstanding codes on restart.
const EPHEMERAL_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');

function normalizeEmail(email: string): string {
  return email.toLowerCase().trim();
}

// Keyed digest, bound to the note and the recipient. A six-digit code has only a
// million values, so an unkeyed SHA-256 of it is brute-forced in about a second once
// the record leaks (pentest finding PT-006); with a server-side secret the stored hash
// is worthless to anyone who does not also hold that secret.
function hashCode({
  code,
  noteId,
  email,
  hashSecret,
}: {
  code: string;
  noteId: string;
  email: string;
  hashSecret: string;
}): string {
  return crypto
    .createHmac('sha256', hashSecret)
    .update(`${noteId}:${normalizeEmail(email)}:${code}`)
    .digest('hex');
}

function getOtpKey(noteId: string, email: string): string {
  return `otp:${noteId}:${normalizeEmail(email)}`;
}

function createOtpRepository({ storage, hashSecret }: { storage: Storage; hashSecret?: string }) {
  return injectArguments(
    { saveOtp, getOtp, deleteOtp, incrementAttempts, verifyCode },
    { storage, hashSecret: hashSecret || EPHEMERAL_FALLBACK_SECRET },
  );
}

async function saveOtp({
  storage,
  hashSecret,
  noteId,
  email,
  code,
  ttlInSeconds = 600,
  now = new Date(),
}: {
  storage: Storage;
  hashSecret: string;
  noteId: string;
  email: string;
  code: string;
  ttlInSeconds?: number;
  now?: Date;
}): Promise<void> {
  const key = getOtpKey(noteId, email);
  const expiresAt = new Date(now.getTime() + ttlInSeconds * 1000).toISOString();

  await (storage as any).setItem(
    key,
    {
      codeHash: hashCode({ code, noteId, email, hashSecret }),
      email: normalizeEmail(email),
      attempts: 0,
      expiresAt,
    },
    { ttl: ttlInSeconds, expirationTtl: ttlInSeconds },
  );
}

function verifyCode({
  hashSecret,
  noteId,
  email,
  code,
  storedHash,
}: {
  storage?: Storage;
  hashSecret: string;
  noteId: string;
  email: string;
  code: string;
  storedHash: string;
}): boolean {
  const inputHash = hashCode({ code, noteId, email, hashSecret });

  try {
    return crypto.timingSafeEqual(
      Buffer.from(inputHash, 'hex'),
      Buffer.from(storedHash, 'hex'),
    );
  } catch {
    return false;
  }
}

async function getOtp({
  storage,
  noteId,
  email,
}: {
  storage: Storage;
  hashSecret?: string;
  noteId: string;
  email: string;
}): Promise<OtpRecord | null> {
  const key = getOtpKey(noteId, email);
  return (storage as any).getItem(key);
}

async function deleteOtp({
  storage,
  noteId,
  email,
}: {
  storage: Storage;
  hashSecret?: string;
  noteId: string;
  email: string;
}): Promise<void> {
  const key = getOtpKey(noteId, email);
  await (storage as any).removeItem(key);
}

async function incrementAttempts({
  storage,
  noteId,
  email,
  record,
}: {
  storage: Storage;
  hashSecret?: string;
  noteId: string;
  email: string;
  record: OtpRecord;
}): Promise<void> {
  const key = getOtpKey(noteId, email);
  const remainingMs = new Date(record.expiresAt).getTime() - Date.now();
  const remainingSeconds = Math.max(1, Math.floor(remainingMs / 1000));

  await (storage as any).setItem(
    key,
    { ...record, attempts: record.attempts + 1 },
    { ttl: remainingSeconds, expirationTtl: remainingSeconds },
  );
}
