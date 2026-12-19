export { isValidNoteId, NOTE_ID_REGEX };

// Note ids are lowercase ULIDs, but ids minted by older versions and by tests are
// shorter, so the guard is strict on the alphabet rather than on the length: a note id
// may only hold lowercase letters, digits, "-" and "_".
//
// That is what keeps the note API inside its own namespace. The email gate stores its
// service records in the same storage under "otp:<noteId>:<email>",
// "suppressed:<email>" and "noaccess:<email>" — every one of them contains ":", so none
// can be passed off as a note id. Without this guard GET /api/notes/<key> returned any
// record of that storage, OTP records with their code hash included (finding PT-006 of
// the december 2026 pentest).
const NOTE_ID_REGEX = /^[0-9a-z][0-9a-z_-]{0,63}$/;

function isValidNoteId(noteId: unknown): noteId is string {
  return typeof noteId === 'string' && NOTE_ID_REGEX.test(noteId);
}
