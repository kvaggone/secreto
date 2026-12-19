import { describe, expect, test } from 'vitest';
import { createOtpRepository } from './otp.repository';

function createInMemoryStorage() {
  const items = new Map<string, any>();

  return {
    items,
    setItem: async (key: string, value: any) => void items.set(key, value),
    getItem: async (key: string) => items.get(key) ?? null,
    removeItem: async (key: string) => void items.delete(key),
    hasItem: async (key: string) => items.has(key),
    getKeys: async () => [...items.keys()],
  } as any;
}

describe('otp repository', () => {
  test('the stored digest is keyed, so it is not a plain hash of the code', async () => {
    const storage = createInMemoryStorage();
    const repository = createOtpRepository({ storage, hashSecret: 'secret-a' });

    await repository.saveOtp({ noteId: 'note1', email: 'kv@agg.one', code: '123456' });

    const record = storage.items.get('otp:note1:kv@agg.one');
    // sha256('123456'), the digest the pentest brute-forced offline
    expect(record.codeHash).not.toBe('8d969eef6ecad3c29a3a629280e686cf0c3f5d5a86aff3ca12020c923adc6c92');
  });

  test('the same code under a different secret, note or recipient yields a different digest', async () => {
    const digests = new Set<string>();

    for (const [hashSecret, noteId, email] of [
      ['secret-a', 'note1', 'kv@agg.one'],
      ['secret-b', 'note1', 'kv@agg.one'],
      ['secret-a', 'note2', 'kv@agg.one'],
      ['secret-a', 'note1', 'other@agg.one'],
    ] as const) {
      const storage = createInMemoryStorage();
      const repository = createOtpRepository({ storage, hashSecret });
      await repository.saveOtp({ noteId, email, code: '123456' });
      digests.add(storage.items.get(`otp:${noteId}:${email}`).codeHash);
    }

    expect(digests.size).toBe(4);
  });

  test('verifyCode accepts the right code and rejects everything else', async () => {
    const storage = createInMemoryStorage();
    const repository = createOtpRepository({ storage, hashSecret: 'secret-a' });

    await repository.saveOtp({ noteId: 'note1', email: 'KV@agg.one', code: '123456' });
    const record = await repository.getOtp({ noteId: 'note1', email: 'kv@agg.one' });

    expect(repository.verifyCode({ noteId: 'note1', email: 'kv@agg.one', code: '123456', storedHash: record!.codeHash })).toBe(true);
    expect(repository.verifyCode({ noteId: 'note1', email: 'kv@agg.one', code: '123457', storedHash: record!.codeHash })).toBe(false);
    // A code minted for this note cannot be replayed on another note or recipient
    expect(repository.verifyCode({ noteId: 'note2', email: 'kv@agg.one', code: '123456', storedHash: record!.codeHash })).toBe(false);
    expect(repository.verifyCode({ noteId: 'note1', email: 'other@agg.one', code: '123456', storedHash: record!.codeHash })).toBe(false);
  });

  test('a digest made with one secret does not verify under another', async () => {
    const storage = createInMemoryStorage();
    await createOtpRepository({ storage, hashSecret: 'secret-a' })
      .saveOtp({ noteId: 'note1', email: 'kv@agg.one', code: '123456' });

    const record = storage.items.get('otp:note1:kv@agg.one');
    const other = createOtpRepository({ storage, hashSecret: 'secret-b' });

    expect(other.verifyCode({ noteId: 'note1', email: 'kv@agg.one', code: '123456', storedHash: record.codeHash })).toBe(false);
  });
});
