# #1648 — Auth user lookup reads every page, and a failed lookup is not "not found"

| | |
|---|---|
| Issue | [#1648](https://github.com/OpusPopuli/opuspopuli/issues/1648) · part of epic #1637 · related #1032, #759 |
| Plan approved | 2027-01-01, by Rodney Gagnon |
| Author | Rodney Gagnon, with Claude Code |
| Branch | `fix/auth-user-lookup-pagination-1648` |
| Data classification | **CCPA personal information** (auth emails, usernames) is read to find a user; nothing new is stored, logged or sent anywhere |
| Compliance profile | `us-state-privacy`, `soc2` (`.sdlc/compliance-profile.yaml`) |

## Why

`SupabaseAuthProvider.getUserIdByUsername` and `getEmailByUsername` call `admin.listUsers()` with
no paging and search the one page returned — 50 users. Every account past it is "not found", so
confirm, delete (a CCPA deletion request), group add/remove and both forgot-password steps fail for
user #51 onward. Both helpers also catch their own errors and return `null`, so a Supabase outage
or a bad service key is reported as "User not found" as well.

## What we found first

- **The issue's proposed fix (pass the auth user id) is not safe.** The backend's `user.id` is not
  reliably the Supabase auth id: `createPasswordlessUser` creates the row with a Prisma UUID, and
  `exchangeSupabaseSession` corrects it only on a magic-link session exchange. Passkey sign-in
  (`createSessionForUser`) never corrects it, so a passkey-only user can keep a divergent id
  indefinitely. Passing `user.id` to `deleteUser` would fail for exactly those users.
- `@supabase/auth-js` 2.100.1 has no admin lookup by email; `listUsers` takes `{ page, perPage }`
  and returns `nextPage` (null on the last page).

## Design

In `packages/auth-provider/src/providers/supabase.provider.ts`:

1. One private `findAuthUser(matches)` pages `listUsers({ page, perPage: 1000 })` until a user
   matches or `nextPage` is absent, with a hard page cap so a misbehaving server cannot loop it.
   `getUserIdByUsername` and `getEmailByUsername` both use it.
2. A `listUsers` error propagates instead of becoming `null`; the callers already wrap it in an
   `AuthError`, so a failed lookup reads as a failure, not as a missing user.
3. An email match takes precedence: the account whose own email matches wins, on whatever page
   it is, and a username (set by its user in their metadata) is used only when no email matches.
   Emails compare without case (GoTrue stores them lower-cased); usernames exactly. A username
   may contain `@` (the DTO allows any 6–50 characters), so an `@` cannot decide which to match.
4. No interface change: no backend, GraphQL or federation impact.

## Tests

- Spec: target user on page 2; not found after the last page; the page cap; a `listUsers` error is
  not reported as not-found; a mixed-case email. Existing specs unchanged.
- Read-only check against the local GoTrue: `listUsers({ page: 1, perPage: 1 })` to confirm the
  `nextPage` behaviour the loop relies on, printing counts and page numbers only.

## Risk register

| Risk | Severity × likelihood | Mitigation |
|---|---|---|
| Lookup cost grows with the user base (one admin call per 1000 users) | low × likely | Acceptable at MVP scale; a lookup table (the code's own note) is the long-term fix |
| `nextPage` semantics differ from what the loop assumes | medium × rare | Checked against the local GoTrue; page cap bounds the loop either way |
| Errors that used to read as "not found" now surface as failures | low × possible | Intended; callers already map them to `AuthError` |
| A username lookup reads every page (no email may match it first); registering with admin + confirm scans twice | low × likely | One page at today's scale; same long-term fix as above |
| Personal data in logs | low × rare | No new log lines carry an email or username |
| AGPL / dependency | none | No dependencies added |

## Deploy notes

None beyond the usual release of `users`.

## Verification (2027-01-01)

- Spec: 97 tests pass (7 new). Mutations caught: reading only the first page again (6 failures);
  swallowing a `listUsers` error as "not found" again (1 failure).
- Local GoTrue, read-only, counts only (43 users): `nextPage` is set while more remain and `null`
  on the last page and past the end (an empty page); `perPage: 1000` is accepted and returned all
  43. `lastPage` is unreliable (4 for 43 users at one per page), so the loop does not use it.
- The built provider against the local GoTrue, read-only: `getUserIdByUsername` found the last
  of 43 users by their email upper-cased, and returned `null` for an address that does not exist.
  No user was changed and no email sent; only booleans were printed.
- No end-to-end run of delete, confirm or password reset: each changes a real account or sends
  mail, and the lookup they share is what changed.

## Review follow-ups (2027-01-01)

Self-review (sole committer; needs countersignature). Code review: no blockers. Security review:
no findings. It suggested one hardening in the lookup this change rewrites, now applied
(design item 3). Also applied: `listUsers` is reset after each new test, a test for an
empty page that still names a next page, one assertion instead of two on one rejection, and the
page-size comment no longer claims a GoTrue maximum. Spec: 100 tests pass; mutations caught for
the old match rule and for the empty-page guard. The real-provider check was re-run on the new
build with the same result.
