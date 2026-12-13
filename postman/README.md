# Postman — OpusPopuli Backend

The **OpusPopuli Backend** collection (`collections/OpusPopuli Backend/`) drives
the backend GraphQL API through the API Gateway. It's environment-agnostic — every request uses `{{gateway_url}}`,
so the same collection runs against local dev or a deployed node by swapping the
environment.

## The OpusPopuli workspace

These files are Postman's git-native format, linked to the **OpusPopuli**
Postman workspace by `.postman/resources.yaml` at the repo root. The repo is
the source of truth; the workspace is a synced copy, so nothing is pasted by
hand:

```bash
POSTMAN=~/.local/bin/postman      # the Postman CLI; `postman login` once
$POSTMAN workspace diff           # what differs between the repo and the workspace
$POSTMAN workspace push           # repo -> workspace, after changing files here
$POSTMAN workspace pull           # workspace -> repo, after editing in the app
```

Push only creates and updates; it never deletes from the workspace unless asked
with `--push-strategy force-sync`. Edit in one place at a time, then commit the
files.

`workspace diff` lists two requests whose URLs carry a query string (**Seed CSRF
Token** and **Login via Supabase Auth**) and the collection itself as modified
even straight after a push. That's how the CLI compares query parameters; the
files and the workspace hold the same thing.

Secret-typed variables (`supabase_anon_key`, `test_password`, `access_token`)
are kept without values in the environment files. Set them as the
environment's **current** values in the app (see below). The collection's
pre-request script still falls back to the local-dev defaults (the Supabase
demo anon key and the seeded `Admin1234!`) when they're unset, as it always
has; those are public local values, never a deployed node's.

## Environments

| File | Target | `gateway_url` |
|------|--------|---------------|
| `environments/OpusPopuli - UAT (Local).environment.yaml` | Local dev / UAT — all services on `localhost` | `http://localhost:3000` |
| `environments/OpusPopuli - PROD (Node).environment.yaml` | A deployed node (us-ca), through its Cloudflare tunnel | `https://api-us-ca.opuspopuli.org` |

### Why PROD only has the gateway

A **node publishes exactly one API surface to the network: the gateway** (and
kong/Supabase, only so you can log in). Every microservice — users, documents,
knowledge, region, the workers — runs *inside* the node's Docker network and is
**not reachable from outside**. You talk to all of them through the federated
gateway. So the PROD environment deliberately carries only:

| Var | Purpose |
|-----|---------|
| `gateway_url` | the one API endpoint (GraphQL at `{{gateway_url}}/api`) |
| `supabase_url` + `supabase_anon_key` | log in via Supabase Auth to get the admin JWT |
| `test_email` / `test_password` | seeded admin (`admin@opuspopuli.local` / `Admin1234!`) |
| `csrf_token`, `access_token`, `sync_job_id`, `llm_rerank_job_id` | set by scripts at runtime |

> The per-service `*_url` variables and the individual **service** health-check
> requests are **local-dev only** — on a node those ports don't exist. Use
> **API Gateway - Health** on a node.

### Set `gateway_url` for your node

- **Public / Cloudflare-Tunnel node** (us-ca): `https://api-us-ca.opuspopuli.org`
  for the gateway and `https://auth-us-ca.opuspopuli.org` for `supabase_url`.
- **Not `http://<node-host>:8080` any more.** Since opuspopuli-node#70 a node
  publishes the gateway and Kong on `127.0.0.1` only, so neither Tailscale nor
  the LAN reaches them. Use the tunnel, or run the collection on the node
  itself against `http://localhost:8080`.

A deployed node needs `supabase_anon_key` and `test_password` set as current
values: read the anon key on the node with
`docker exec opuspopuli-api printenv SUPABASE_ANON_KEY`, and use that node's
admin password. The collection's local-dev defaults apply only when
`gateway_url` is `localhost`, so a remote node never receives them. A missing
secret gets a 401, not a login with the wrong key.

Keep the **same host** across a whole run — the `csrf-token` cookie is
host-scoped, so seeding on one host and mutating on another won't carry it.

### One secret to paste

`supabase_anon_key` must match what **kong validates against** — the value the
running gateway container actually uses. A wrong/placeholder value makes kong
return `{"message":"Unauthorized","request_id":...}` on login (before gotrue
ever checks the password). Read the authoritative value straight from the
container (this is the source of truth — the Keychain copy can drift from what's
actually running):
```bash
docker exec opuspopuli-api printenv SUPABASE_ANON_KEY
```
(The anon key is public/non-secret, but it's not committed here — the pre-push
secret scanner flags any JWT.)
Change `test_password` only if the node was bootstrapped with a custom
`SEED_ADMIN_PASSWORD`.

## Run order

1. **Health Checks → API Gateway - Seed CSRF Token (run first!)** — seeds the
   `csrf-token` cookie + `{{csrf_token}}` var (returns 200 via `{__typename}`).
   The collection pre-request script then attaches `x-csrf-token` + the cookie
   to every POST automatically.
2. **Auth → Login via Supabase Auth (run this first!)** — logs in as the admin,
   saving the JWT to `{{access_token}}` (the collection's `Bearer` auth).
3. Now any request works. To scrape:
   **Pipeline Jobs (Region Worker) → Sync — …** enqueues a `syncRegionData` job
   (saves `{{sync_job_id}}`), then **Poll Job Status** tracks it.

## Kicking off a scrape

`syncRegionData(regionId, dataTypes, depth, maxReps, maxBills)` → `RegionSyncJob!`
(admin + CSRF gated — both handled by the collection).

- `regionId`: `"california"` (state). Enable it first if reported inactive:
  **Region → Enable Region Plugin (Admin)** with `name: "california"`.
- `dataTypes`: `PROPOSITIONS · MEETINGS · REPRESENTATIVES · CAMPAIGN_FINANCE · CIVICS · BILLS`
- `depth`: `STATE · COUNTY · ALL`
- Start small (low `maxReps`/`maxBills`) to validate the pipeline before a full pull.
