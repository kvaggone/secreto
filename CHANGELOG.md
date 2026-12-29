# Changelog

Handoff-quality history of pushed work, newest first. Operational facts that outlive a single release — architecture, deployment, secrets inventory — live in the private deployment repository and in [the self-hosting docs](packages/docs/src/self-hosting/configuration.md).

## CLI 0.4.0 - Files As Attachments

**Date:** 2026-12-29 Europe/Moscow
**Author:** kv@agg.one
**Context:** The web app has always been able to attach files to a note, and the note format has carried them from the start. The CLI could not: `secreto send --file` read the path as UTF-8 text and put the result into the note's text, so a binary file — a keystore, a PKCS#12 bundle, an archive — arrived with every byte that is not valid UTF-8 replaced by U+FFFD, silently and with no error. `secreto get` fetched a note's attachments along with its text and then discarded them without a word, so a file attached in the browser could not be collected from the terminal at all.
**Changed:** `secreto send --attach <path>` attaches a file byte for byte under its own name, repeatable, and combines with note text, `--ttl`, `--burn` and `--password`. `secreto get` gained `--output <path>` to save attachments to a directory or to a chosen file name, `--attachment <name>` to pick one, `--stdout` to write one to standard output unchanged for piping onward, and `--force` to replace an existing file. With no destination the note's text prints as before and the attachments are listed on stderr with the commands to fetch them, so they are never dropped in silence. `--file` keeps its old meaning and its old callers, but now refuses a file that is not valid UTF-8 instead of sending it damaged, and names `--attach` in the error. The package gained lint, typecheck and test scripts, so CI covers it for the first time. Documentation gained a page on using Secreto day to day — choosing an expiry, sending files, keeping secrets out of shell history, what the service cannot do and the mistakes worth knowing in advance — because until now the docs explained the cryptography and how to self-host, but never how to actually hand someone a secret. Three pages that existed without a place in the sidebar (brand kit, translations, versioning) are now reachable from it.
**Files:** `packages/cli/src/attachments.ts` (new), `packages/cli/src/index.ts`, `packages/cli/src/attachments.test.ts` and `packages/cli/src/round-trip.test.ts` (new), `packages/cli/package.json`, `packages/cli/README.md`, `packages/docs/src/integrations/cli.md`, `packages/docs/src/guide/everyday-use.md` (new), `packages/docs/src/index.md`, `packages/docs/.vitepress/config.ts`.
**Reasoning:** Attachment support lived entirely in the shared library already — `encryptNote` takes assets and `decryptNote` returns them — so this is wiring, not new cryptography. Nothing in the note format, the encryption or the server changed, which is what keeps a file attached in the browser readable from the terminal and the other way round. Attachments are built through the library's own `fileToNoteAsset` rather than assembled by hand, so the two clients cannot drift apart.
**Verification:** 41 unit tests covering name sanitising, UTF-8 detection, collision handling and the writing rules, plus encrypt/decrypt round trips asserting a SHA-256 match for random binary content, every one of the 256 byte values, several attachments at once, an empty file, names with spaces and non-Latin letters, and a password-protected note. End to end against a local instance with generated throwaway keys: a PKCS#12 bundle and a PKCS#8 key sent from the terminal and read back with matching digests, the same files opened in the browser with the right names and byte counts, and a file attached in the browser saved from the terminal with a matching digest. Also exercised: piping an attachment into another command, refusing to overwrite and then obeying `--force`, rejecting a binary file passed to `--file`, and a note that deletes after reading.
**Risks:** A note that deletes after reading is destroyed by the fetch that reads it, and the server does not say whether a note was of that kind, so the CLI can only tell from the link. When such a note carries attachments and no destination was given, the CLI writes them to `./secreto-<note-id>/` rather than let them vanish — the one place it creates a file nobody asked for, documented in the README. A whole note is one encrypted payload, so attachment size is bounded by the instance's payload limit: on the default 50 MB ceiling, roughly 37 MB of files. Publishing to npm remains manual.
**Next steps:** None outstanding.

## e83b8a8 - Health Endpoint For Delivery And Database

**Date:** 2026-11-25 13:24 Europe/Moscow
**Author:** kv@agg.one
**Context:** Access-code emails are sent in the background and their errors are deliberately kept from the caller, so a sending failure is invisible from outside the server — the September outage had an API key that was no longer authorised for the sender domain while the API kept answering `{ sent: true }`. The database behind the opt-out list has the same property: it can be unreachable while notes keep working. `/api/ping` proves only that the process answers.
**Changed:** Added `GET /api/health`, reporting database status and email delivery health and answering `503` when either is degraded, so an uptime check can watch the status code alone. `database` separates `not-configured`, a supported setup, from `unavailable`. `email.status` is `degraded` while a send has failed in the last 15 minutes without a later one succeeding, which tells a transient provider error from a key that keeps being rejected, and `unknown` before anything has been sent, so a quiet instance does not read as an outage. Send outcomes are recorded in memory as counters and timestamps only — no addresses, no provider messages.
**Files:** `packages/app-server/src/modules/app/health/`, `packages/app-server/src/modules/app/server.ts`, `packages/app-server/src/modules/notes/email-gate/email.services.ts`, `packages/docs/src/self-hosting/troubleshooting.md`.
**Reasoning:** The failure mode that cost the most time so far was silent, and nothing outside the container could see it. One endpoint that the existing monitoring can poll turns that class of outage into an alert instead of a user report.
**Verification:** Twelve tests cover the state machine and the endpoint, including that the response carries neither an address nor the provider name, and that ordering of a failure and a delivery in the same millisecond is decided by order of arrival rather than by timestamp — a defect the tests found in the first implementation, which compared timestamps. Checked on the deployed instance: `status: ok` with `database: ok`, then a real access-code request moved `deliveries` to 1 with no failures. External checks now poll this endpoint.
**Risks:** Counters live in memory and reset on restart, so a failure before a restart is forgotten; the 15-minute window means a single transient provider error can raise an alert that clears itself on the next successful send. Two tests in the server package (`notes.models` formatting and one authenticated e2e case) fail on `main` independently of this change.
**Next steps:** None outstanding.

## 18db662 - Access-Code Email Wording And Layout

**Date:** 2026-10-17 00:08 Europe/Moscow
**Author:** kv@agg.one
**Context:** Access-code emails landed in Gmail's spam folder and, once that was fixed, looked unlike the one-time-code emails users are used to. Gmail also auto-linked anything domain-shaped in the body, so `secreto.info` kept rendering as a link even after the anchors were removed. Several rounds of wording were tried against a real inbox (PRs #11 through #21).
**Changed:** The code email now has the subject `Secreto Verification Code`, a "Your verification code" heading, a one-line intro and a single styled code block. The body names the service as `SECRETO` and contains no domain, no recipient address and no link other than unsubscribe; the sending identity (`EMAIL_FROM`) carries the domain. The expiry is spelled out in words so the code is the only number in the message. The no-access email follows the same shape. Intermediate experiments — code in the subject, a `Code:` line under the block, a numbered copy-paste layout — were tried and reverted.
**Files:** `packages/app-server/src/modules/notes/email-gate/email.services.ts`.
**Reasoning:** Mail clients detect one-time codes heuristically; there is no markup to opt into Gmail's "copy code" chip, and schema.org email markup covers orders and events, not OTPs. What is controllable is the shape of the message: recognisable wording, the code as the only number, and nothing that looks like a link to a young sending domain.
**Verification:** Each iteration was rendered locally with a stubbed Resend call (subject, HTML, plain-text part, link count, numbers in the body), deployed, and checked by sending a real code to a Gmail account. Final version arrives in the inbox. The code chip did not appear; it is generated by Gmail's own models and cannot be requested.
**Risks:** Deliverability still depends on the reputation of `secreto.info`, which has been sending for about three weeks. Wording changes are cheap to revert — the commit before the final layout is `b044dc1`.
**Next steps:** Watch Google Postmaster Tools once volume is high enough to produce data.

## 1de7e00 - CLI 0.3.0: Configurable Instance And Readable Network Errors

**Date:** 2026-09-22 22:51 Europe/Moscow
**Author:** kv@agg.one
**Context:** A fresh machine reported `fetch failed` from `secreto-cli` with no further detail. The published package turned out to be fine — that string is what Node prints for any transport problem — but the CLI passed it through unchanged, and the instance URL was hardcoded, so self-hosted deployments could not use it at all.
**Changed:** Added `--instance` and `SECRETO_INSTANCE_URL`; `secreto get` derives the instance from the note URL. Network failures are now reported with the host and cause (DNS, refused, timeout, TLS), plus a hint when `HTTP_PROXY`/`HTTPS_PROXY` is set, since Node ignores those unless run with `NODE_USE_ENV_PROXY=1`. Added `--stdin`, which the docs already described but the CLI did not implement, and `engines: node >=18`. Corrected the documented TTL values (`1h`/`1d`/`1w`/`1m`) and the note URL format. Published to npm as 0.3.0 on 2026-10-17.
**Files:** `packages/cli/src/index.ts`, `packages/cli/README.md`, `packages/cli/package.json`, `packages/docs/src/integrations/cli.md`.
**Reasoning:** The opaque error cost an hour of looking in the wrong place. Making the CLI say which host it could not reach, and letting it point at another instance, turns the same report into a one-line answer.
**Verification:** Lint and typecheck made clean for the package. Against production: send/get roundtrip, password-protected roundtrip, `--file`, `--stdin`, piped input without the flag, plain argument. Error paths exercised with an unresolvable host, a refused connection, an unroutable address and an invalid `--instance`. After publishing, verified a clean global install of 0.3.0.
**Risks:** Publishing is manual; there is no CI pipeline for the CLI. npm clients may serve a cached 0.2.0 until `--prefer-online`.
**Next steps:** Automate the npm publish if the CLI starts changing often.

## 4fd0dab - Admin Area And PostgreSQL

**Date:** 2026-09-21 23:17 Europe/Moscow
**Author:** kv@agg.one
**Context:** The opt-out list lived in Supabase, whose project had disappeared — its host no longer resolved — so opt-outs were silently not recorded. There was also no way to see how many notes were being created.
**Changed:** Added optional PostgreSQL storage behind `DATABASE_URL`, with versioned migrations applied on first use. Moved the suppression list off Supabase; Supabase configuration is gone. Note creation now writes a `note_events` row in the background with timestamp, lifetime, burn-after-reading flag and number of email recipients — no note IDs, payloads or addresses. Added `/admin`: sign-in against `ADMIN_USERS` (`email:bcryptHash`) with an httpOnly `SameSite=Strict` session cookie and login rate limiting, KPI cards, a 30-day notes-per-day chart, and a searchable, paginated opt-out list with removal.
**Files:** `packages/app-server/src/modules/db/`, `packages/app-server/src/modules/admin/`, `packages/app-server/src/modules/notes/email-gate/suppression.repository.ts`, `packages/app-client/src/modules/admin/`, `packages/docs/src/self-hosting/configuration.md`.
**Reasoning:** A database next to the app removes an external point of failure that had already failed. Everything degrades safely: without a database notes and emails keep working, opt-outs are simply not stored and statistics are unavailable.
**Verification:** New e2e tests for the admin API, with database scenarios gated on `TEST_DATABASE_URL` and run against PostgreSQL 17. The admin page was exercised in a browser — sign-in, stats, chart, search, removal, mobile layout — and note creation was confirmed to work with the database stopped.
**Risks:** The suppression list started empty; opt-outs recorded in Supabase before it vanished are not recoverable. Admin sessions last 12 hours and are revoked by removing the account from `ADMIN_USERS`.
**Next steps:** None outstanding; monthly upload-only off-site backups of the database are configured on the server.

## 2230af3 - Transactional Email Content

**Date:** 2026-09-21 21:50 Europe/Moscow
**Author:** kv@agg.one
**Context:** Access-gate emails were bare HTML fragments with no text alternative and no reply address, which reads as low quality to spam filters.
**Changed:** Emails are now complete HTML documents with a shared layout, preheader and footer that states why the recipient got the message and who operates the service. Added an explicit plain-text part and a `Reply-To` header, configurable via `EMAIL_REPLY_TO` (`none` omits it).
**Files:** `packages/app-server/src/modules/notes/email-gate/email.services.ts`, `packages/app-server/src/modules/notes/email-gate/email-gate.env.ts`, `packages/docs/src/self-hosting/configuration.md`.
**Reasoning:** Cheap, standard signals: a document rather than a fragment, both MIME parts, and a way to reply.
**Verification:** Both emails rendered locally with a stubbed Resend call; headers, HTML and text part checked.
**Risks:** None known.
**Next steps:** None.

## 2bb680e - Email Gate: Read Config From The Request Context

**Date:** 2026-09-21 19:21 Europe/Moscow
**Author:** kv@agg.one
**Context:** Access codes were never delivered: every send failed and the API still answered `{ sent: true }`, because the failure was swallowed by a fire-and-forget `.catch(console.error)`. The server logs showed `Resend API error 403: This API key is not authorized to send emails from secreto.info` — the key predated the move to that sender domain. The same investigation found the email gate reading its configuration from `process.env`, which is empty on Cloudflare Workers where variables live on `c.env`.
**Changed:** Email-gate configuration is resolved from `c.env` with a `process.env` fallback for Node. Background sends are registered with `executionCtx.waitUntil` where available. Removed the hardcoded fallback used to sign unsubscribe links; tokens are rejected when no signing secret is configured. The unsubscribe page reports an error instead of claiming success when the opt-out cannot be stored.
**Files:** `packages/app-server/src/modules/notes/email-gate/` (env, routes, middleware, services, unsubscribe token), `packages/docs/src/self-hosting/configuration.md`.
**Reasoning:** The outage was a configuration mismatch, but the code made it invisible. Failures now surface in logs with the cause, and the runtime-specific config lookup matches how the rest of the server already reads its settings.
**Verification:** Ad-hoc vitest run covering a Worker-style request with env on `c.env` and a mock execution context, a Node-style request without one, a forged unsubscribe token and an unconfigured suppression store. On the server, a new Resend key authorised for `secreto.info` was installed through the deployment workflow and a real code arrived in the inbox.
**Risks:** Unsubscribe links signed with the old fallback key no longer validate; in practice no such email had ever been delivered.
**Next steps:** None.
