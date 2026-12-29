# secreto-cli

CLI for [Secreto](https://secreto.info) — send and receive end-to-end encrypted notes from your terminal.

Notes are encrypted client-side before being sent. The server only ever sees ciphertext; the decryption key lives exclusively in the URL fragment and never leaves your machine.

## Install

```bash
npm install -g secreto-cli
```

Requires Node.js 18 or newer.

## Usage

### Send a note

```bash
# Send text directly
secreto send "Hello, world!"

# Attach a file — sent byte for byte, under its own name
secreto send --attach AuthKey_ABC123.p8

# Attach several, with or without a message
secreto send "passphrase is in the other note" --attach keystore.p12 --attach service-account.json

# Put a text file into the note's text (not as an attachment)
secreto send --file secret.txt

# Pipe content in (keeps the secret out of the shell history)
cat .env | secreto send --stdin

# Set expiration (1h | 1d | 1w | 1m, default: 1d)
secreto send --ttl 1h "Expires in an hour"

# Burn after reading (delete on first view)
secreto send --burn "This self-destructs"

# Add password protection (prompts if you omit the value)
secreto send --password "my-pass" "Protected note"
secreto send --password "Combined options" --ttl 1w --burn
```

The command prints a shareable URL like:

```
https://secreto.info/abc123#dar:encryptionKey
```

### Fetch a note

```bash
# Fetch and print a note
secreto get "https://secreto.info/abc123#encryptionKey"

# Provide password directly (or omit to be prompted)
secreto get --password "my-pass" "https://secreto.info/abc123#pw:encryptionKey"
```

### Attachments

A note can carry files as well as text, whether it was created here or in the
web app. Printing a note lists what it carries, so an attachment is never lost
without being mentioned:

```
$ secreto get "https://secreto.info/abc123#encryptionKey"
passphrase is in the other note

2 attachments in this note:
  keystore.p12  (2.5 KB)
  service-account.json  (1.4 KB)

Save them:  secreto get <url> --output <directory>
Pipe one onward:  secreto get <url> --attachment keystore.p12 --stdout
```

Save them with `--output`, which takes a directory for several attachments or
a file name for one:

```bash
# All of them into a directory (created if missing)
secreto get "<url>" --output ./secrets/

# One of them, under a name you choose
secreto get "<url>" --attachment keystore.p12 --output ./my-keystore.p12
```

Or send one straight to another command, unchanged and with no trailing
newline added:

```bash
secreto get "<url>" --attachment service-account.json --stdout \
  | gcloud secrets create my-secret --data-file=-
```

With `--stdout` the note's text goes to stderr, so standard output carries the
attachment and nothing else. `--attachment` may be left out when the note holds
exactly one file.

Saved files are created with mode `0600`, and an existing file is never
replaced unless you pass `--force`.

### Notes that delete after reading

Fetching such a note destroys it on the server, so there is no second chance to
ask for its attachments. When one is fetched without `--output` or `--stdout`,
the CLI therefore writes its attachments to `./secreto-<note-id>/` instead of
printing a list that can no longer be acted on:

```
$ secreto get "<burn-after-reading url>"
burn me

This note deletes after reading, so the server has already dropped it and it
cannot be fetched again. Its attachment was saved rather than lost:
  /current/directory/secreto-01abc.../keystore.p12
```

This is the one case where the CLI writes a file nobody asked for. It is a
deliberate trade: a stray file in the working directory can be deleted, while
a destroyed note cannot be fetched again. Passing `--output` from the start
avoids it, and plain text notes are unaffected — nothing is written when the
note has no attachments.

### Using another instance

By default the CLI talks to `https://secreto.info`. For a self-hosted instance, pass `--instance` or set `SECRETO_INSTANCE_URL`:

```bash
secreto send "Hello" --instance https://secreto.example.com
SECRETO_INSTANCE_URL=https://secreto.example.com secreto send "Hello"
```

`secreto get` takes the instance from the note URL, so notes from any instance work without extra flags.

### Version

```bash
secreto --version
```

## Troubleshooting

If a command fails to reach the instance, the CLI explains what went wrong (DNS, refused connection, timeout or TLS). Things to check:

- Node.js 18 or newer: `node --version`
- `--file` refuses a file that is not valid UTF-8 text: it fills the note's
  text, which cannot carry arbitrary bytes. Use `--attach` for such a file.
- the instance is reachable: `curl -sS -o /dev/null -w "%{http_code}\n" https://secreto.info/api/ping`
- proxies: Node.js ignores `HTTP_PROXY`/`HTTPS_PROXY` unless you run Node 24+ with `NODE_USE_ENV_PROXY=1`
