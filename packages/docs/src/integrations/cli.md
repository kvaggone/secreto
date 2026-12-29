# CLI

The Secreto CLI lets you create and read encrypted notes directly from your terminal or scripts. It publishes to [secreto.info](https://secreto.info) — all encryption happens client-side, the server never sees the plaintext.

## Installation

```bash
npm install -g secreto-cli
```

Once installed, use the `secreto` command. Node.js 18 or newer is required.

## Sending a secret

```bash
secreto send "your secret text"
```

Returns a URL like:
```
https://secreto.info/AbCdEf#base64key
```

The `#fragment` is the decryption key — it never reaches the server. Share the full URL (including `#`) with the recipient.

### Options

| Flag | Description | Example |
|------|-------------|---------|
| `--attach <path>` | Attach a file, byte for byte, under its own name. Repeatable. | `--attach keystore.p12` |
| `--file <path>` | Put a text file into the note's text. Text only. | `--file notes.txt` |
| `--ttl <duration>` | Expiry: `1h`, `1d`, `1w`, `1m` (default: `1d`) | `--ttl 1h` |
| `--burn` | Delete after first read | `--burn` |
| `--password <pwd>` | Require password to decrypt | `--password hunter2` |
| `--instance <url>` | Secreto instance to use (default: `$SECRETO_INSTANCE_URL`, then `https://secreto.info`) | `--instance https://secreto.example.com` |

### Examples

```bash
# Burn-after-reading (one-time link)
secreto send "sk-proj-abc123..." --burn

# Short-lived + burn
secreto send "DATABASE_URL=postgres://..." --ttl 1h --burn

# Password-protected
secreto send "my-secret" --password hunter2
```

## Attaching files

`--attach` sends a file as a real attachment, unchanged and under its own
name — the same kind of attachment the web app creates, so a file attached
here can be downloaded in the browser and a file attached in the browser can
be saved here.

```bash
# A binary file, which cannot travel as text
secreto send --attach keystore.p12 --burn

# Several files, with a message
secreto send "passphrase is in the other note" \
  --attach AuthKey_ABC123.p8 --attach service-account.json
```

`--file` is unchanged and does something different: it reads a **text** file
into the note's text. It now refuses a file that is not valid UTF-8 rather than
sending it damaged, and points at `--attach` instead.

| Flag | Reads | Arrives as |
|------|-------|-----------|
| `--attach <path>` | any file, byte for byte | an attachment with its own name |
| `--file <path>` | a UTF-8 text file | the note's text |

## Reading a secret

```bash
secreto get "https://secreto.info/AbCdEf#base64key"
```

If password-protected, add `--password`:

```bash
secreto get "https://secreto.info/AbCdEf#base64key" --password hunter2
```

### Saving attachments

Printing a note lists the files it carries, so nothing is dropped silently.

| Flag | Description |
|------|-------------|
| `--output <path>` | Save attachments to a directory, or one attachment to a file name |
| `--attachment <name>` | Act on this attachment only |
| `--stdout` | Write one attachment to standard output, unchanged |
| `--force` | Replace a file that already exists |

```bash
# Everything into a directory
secreto get "<url>" --output ./secrets/

# One file, straight into another command
secreto get "<url>" --attachment service-account.json --stdout \
  | gcloud secrets create my-secret --data-file=-
```

Files are written with mode `0600`, existing files are kept unless `--force` is
given, and the sender-supplied name is reduced to a plain file name, so an
attachment can never be written outside the directory you chose.

A note that deletes after reading is gone from the server once fetched. If such
a note carries attachments and no destination was given, the CLI saves them to
`./secreto-<note-id>/` rather than letting them disappear with the note.

### Size

The whole note — text and attachments together — is encrypted into a single
payload, and the instance caps that payload. On the default 50 MB ceiling,
encryption and base64 encoding mean roughly 37 MB of files fit. An instance
that refuses a note says so, and the CLI reports the encrypted size.

## Using with AI agents (Cursor, Codex, Claude)

Add this to your system prompt or `.cursorrules`:

```
When you need to share a secret (API key, password, token) with the user,
use Secreto: run `secreto send "<value>" --burn` and share the resulting URL.
Never paste secrets directly in chat.
```

The agent can also receive secrets: ask the user to run `secreto send` on their end and paste the URL into chat — the agent calls `secreto get <url>` to decrypt it.

## Using stdin (pipe)

```bash
cat .env | secreto send --stdin
cat private-key.pem | secreto send --stdin --burn
```

## Source

The CLI is open source: [github.com/kvaggone/secreto](https://github.com/kvaggone/secreto) (`packages/cli`). Published on npm as [`secreto-cli`](https://www.npmjs.com/package/secreto-cli).
