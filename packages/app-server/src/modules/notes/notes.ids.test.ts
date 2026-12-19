import { describe, expect, test } from 'vitest';
import { isValidNoteId } from './notes.ids';

describe('notes ids', () => {
  describe('isValidNoteId', () => {
    test('a lowercase ulid is a valid note id', () => {
      expect(isValidNoteId('01jfqk2m8z9a7b6c5d4e3f2g1h')).toBe(true);
    });

    test('shorter ids of older notes stay valid', () => {
      expect(isValidNoteId('note-1')).toBe(true);
      expect(isValidNoteId('abc_123')).toBe(true);
    });

    test('service keys of the email gate are never valid note ids', () => {
      expect(isValidNoteId('otp:01jfqk2m8z9a7b6c5d4e3f2g1h:kv@agg.one')).toBe(false);
      expect(isValidNoteId('suppressed:kv@agg.one')).toBe(false);
      expect(isValidNoteId('noaccess:kv@agg.one')).toBe(false);
    });

    test('anything outside the id alphabet is rejected', () => {
      expect(isValidNoteId('../../etc/passwd')).toBe(false);
      expect(isValidNoteId('UPPERCASE1234')).toBe(false);
      expect(isValidNoteId('note 1')).toBe(false);
      expect(isValidNoteId('-leading-dash')).toBe(false);
      expect(isValidNoteId('')).toBe(false);
      expect(isValidNoteId(undefined)).toBe(false);
    });
  });
});
