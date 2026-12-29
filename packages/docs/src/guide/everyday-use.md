---
outline: deep
---

# Using Secreto day to day

This page is about the habit, not the cryptography. If you want to know what
happens to the bytes, read [How it works](../how-it-works). If you want to know
how to hand someone an API key this afternoon without it living forever in a
chat log, you are in the right place.

## The idea in one paragraph

A secret pasted into chat, email or a ticket stays there. It is backed up,
indexed, synced to phones, and readable by everyone who later joins the
channel. Secreto replaces that with a link: the secret is encrypted in your
browser or terminal, the server stores only ciphertext, and the key to read it
travels in the part of the URL after `#`, which browsers never send to a
server. The link expires, and can be set to work exactly once.

**The link is the secret.** Anyone holding it can read the note, and no login
stands between them and it. Everything below follows from that.

## Sending a secret

### From the website

Open [secreto.info](https://secreto.info), type or attach what you are sending,
choose how long it should live, and create the note. You get a link. Send the
link.

### From the terminal

```bash
npm install -g secreto-cli

secreto send "the staging password is ..." --ttl 1h --burn
```

The command prints the link and nothing else, so it fits in a pipeline. See the
[CLI page](../integrations/cli) for every flag.

### Sending a file

Keys, keystores and `.env` files are files, and turning them into text to paste
somewhere is how they get mangled. Attach them instead — in the browser with
the attach button, from the terminal with `--attach`:

```bash
secreto send --attach AuthKey_ABC123.p8 --attach keystore.p12 --burn
```

Files attached either way can be read from the other: a file attached in the
browser can be saved by the CLI, and the other way round.

## Choosing the settings

Four controls, and they answer different questions.

| Control | Answers | Reach for it when |
|---------|---------|-------------------|
| **Expiry** | how long the link stays alive | always — pick the shortest window the recipient can realistically act in |
| **Delete after reading** | should the link work more than once | the secret has exactly one recipient and one use |
| **Password** | is the link alone enough to read it | the link travels somewhere you do not fully trust |
| **Allowed emails** | who may ask for it | the recipient has an address you know, and you want them to prove it |

Some guidance that is easy to get backwards:

**Short expiry beats long expiry, but do not be clever about it.** A one-hour
link that expires before your colleague wakes up means you send a second one,
and the second one is usually sent more carelessly than the first. Match the
window to when the person will actually read it.

**Delete-after-reading is a tripwire, not only a cleanup.** If the recipient
opens the link and finds it already used, the secret reached somebody else
first and you need to rotate it. That signal is worth more than the tidiness.
It also means link previews matter: a chat client that fetches the link to show
a preview can consume the note before a human sees it. If the recipient reports
an empty link that you only just sent, suspect the preview before suspecting
an attacker — then rotate anyway, because you cannot tell the two apart.

**A password is only useful through another channel.** A password sent in the
same message as the link protects nothing. Send the link in chat and say the
password out loud, or vice versa.

## Receiving a secret

Open the link. If it asks for a password, the sender should have given it to
you another way.

From the terminal:

```bash
secreto get "https://secreto.info/<id>#<key>"
```

If the note carries files, the CLI tells you so and how to save them:

```bash
secreto get "<url>" --output ./secrets/
```

### Use it, do not store it

The point is defeated if you paste the secret into a note-taking app on
arrival. Put it where it belongs — a password manager, a secret manager, an
environment file that is not in version control — and let the link expire.

```bash
# straight into a secret manager, never touching the disk
secreto get "<url>" --attachment service-account.json --stdout \
  | gcloud secrets create my-secret --data-file=-
```

## In scripts and automation

`secreto send` reads from standard input, which keeps the secret out of your
shell history and out of the process list where other users can see it:

```bash
# Good: the value never appears as an argument
generate-token | secreto send --stdin --ttl 1h --burn

# Avoid: the value is in your history and visible in `ps`
secreto send "$(generate-token)"
```

For a file, prefer `--attach <path>` over reading it into a variable — the file
is streamed as-is and never becomes a shell string.

When a script receives a secret, pipe it straight into the command that needs
it rather than through a variable or a temporary file. If a temporary file is
unavoidable, create it with mode `0600` and delete it in a trap.

## With AI assistants

Coding assistants need credentials sometimes, and chat transcripts are the
worst possible place for them. Add something like this to your assistant's
instructions:

```
Never paste a secret into the conversation. To send one, run
`secreto send --stdin --ttl 1h --burn` and share only the resulting URL.
To receive one, ask for a Secreto link and run `secreto get <url>`.
```

The assistant then handles the value without it ever being written into the
transcript, and the link expires on its own.

## What Secreto cannot do for you

Worth knowing before you rely on it:

- **A lost link cannot be recovered.** The key is in the link and nowhere else;
  the server genuinely cannot read the note. If you close the tab before
  copying the link, create a new note.
- **It cannot tell you who read the note.** Delete-after-reading tells you
  *that* it was read, not by whom.
- **It does not protect a secret that is already out.** If a key was in a chat
  log for a week, sending it through Secreto afterwards changes nothing — the
  key needs rotating.
- **It is not storage.** Notes expire, and that is the feature. Anything you
  need next month belongs in a password manager or a secret manager.
- **It cannot vouch for the recipient's machine.** Once decrypted, the secret
  is on their computer under their habits, not yours.

## Common mistakes

**Sending the link into the channel where the context lives.** A message that
says "here's the production database password" followed by a link tells anyone
reading the channel exactly what the link is worth, and link previews and
archives apply to both. Send the link where the secret is needed, and say as
little about it as possible.

**Treating the link as a reference.** Pasting it into a ticket, a runbook or a
wiki page makes a dead link at best, and a live secret in a searchable system
at worst. Reference the secret manager instead.

**Using a long expiry "just in case".** A month-long link is a month-long
exposure of whatever it holds, and you will have forgotten it exists.

**Forgetting that the fragment is the key.** Some tools truncate URLs at `#`,
and a link copied that way is useless — the recipient gets "an error occurred
while decrypting". If that happens, the key was lost in transit; send the whole
link again, through a channel that does not rewrite URLs.

## Self-hosting

Everything above works the same against your own instance. Point the CLI at it
once and forget about it:

```bash
export SECRETO_INSTANCE_URL=https://secrets.example.com
```

`secreto get` takes the instance from the link it is given, so links from any
instance work without configuration. See [Self hosting](../self-hosting/docker)
to run one.
