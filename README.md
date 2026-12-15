# Team Notes API

A REST back-end for a note-taking service used and shared amongst several small
teams. Users sign up, form teams, and capture, edit, tag, search and share
notes. Each user also has a personal space for private notes, and each team
member is an admin, a member or a read-only viewer.

Stack: TypeScript, NestJS 12, PostgreSQL 17, Drizzle ORM, Docker Compose.

Contents: [Run it](#run-it) · [Try it](#try-it) · [API](#api) ·
[How I read the brief](#how-i-read-the-brief) ·
[The design choices I spent the most time on](#the-design-choices-i-spent-the-most-time-on) ·
[If I had more time](#if-i-had-more-time) · [Tests](#tests)

## Run it

Requires Docker only.

```sh
docker compose up --build
```

This starts Postgres, runs a one-shot `migrate` job that applies the SQL
migrations, and then starts the API once that job has succeeded.

- API: http://localhost:3000
- Interactive docs (Swagger UI): http://localhost:3000/docs
- Health check: http://localhost:3000/health

If ports 3000 or 5432 are taken: `API_PORT=3001 DB_PORT=5433 docker compose up --build`.

Reset everything, including data: `docker compose down -v`.

## Try it

The walkthrough uses `jq` to pull values out of responses.

```sh
API=http://localhost:3000

# Register two users
ALICE=$(curl -s $API/auth/register -H 'content-type: application/json' \
  -d '{"email":"alice@example.com","name":"Alice","password":"correct-horse"}' | jq -r .accessToken)
BOB=$(curl -s $API/auth/register -H 'content-type: application/json' \
  -d '{"email":"bob@example.com","name":"Bob","password":"correct-horse"}' | jq -r .accessToken)

# Alice creates a team (she becomes its admin) and adds Bob
TEAM=$(curl -s $API/teams -H "authorization: Bearer $ALICE" -H 'content-type: application/json' \
  -d '{"name":"Platform"}' | jq -r .id)
curl -s $API/teams/$TEAM/members -H "authorization: Bearer $ALICE" -H 'content-type: application/json' \
  -d '{"email":"bob@example.com"}'

# Alice captures a note
NOTE=$(curl -s $API/teams/$TEAM/notes -H "authorization: Bearer $ALICE" -H 'content-type: application/json' \
  -d '{"title":"Retro","body":"Deploys were slow this sprint","tags":["retro"]}' | jq -r .id)

# Bob, a team-mate, finds it by search and edits it
curl -s "$API/teams/$TEAM/notes?q=deploy" -H "authorization: Bearer $BOB"
curl -s -X PATCH $API/notes/$NOTE -H "authorization: Bearer $BOB" -H 'content-type: application/json' \
  -d '{"body":"Deploys were slow; caching fixed it","version":1}'

# Alice is still on version 1, so her edit is rejected with 409 instead of
# overwriting Bob's
curl -s -X PATCH $API/notes/$NOTE -H "authorization: Bearer $ALICE" -H 'content-type: application/json' \
  -d '{"title":"Retro (final)","version":1}'
```

## API

All routes except register, login and health need `Authorization: Bearer <token>`.

| Method | Path | Purpose | Who |
| --- | --- | --- | --- |
| POST | `/auth/register` | Create an account and its personal team, returns a token | anyone |
| POST | `/auth/login` | Exchange credentials for a token | anyone |
| GET | `/me` | Current user | signed-in user |
| POST | `/teams` | Create a team | signed-in user (becomes admin) |
| GET | `/teams` | Teams I belong to, personal team first | signed-in user |
| GET | `/teams/:teamId/members` | List members | team member |
| POST | `/teams/:teamId/members` | Add a registered user by email, with a role | team admin |
| PATCH | `/teams/:teamId/members/:userId` | Change a member's role | team admin |
| DELETE | `/teams/:teamId/members/:userId` | Remove a member, or leave | team admin, or yourself |
| POST | `/teams/:teamId/notes` | Create a note | admin or member |
| GET | `/teams/:teamId/notes` | List notes: `q`, `tag`, `limit`, `cursor` | any role in the team |
| GET | `/notes/:id` | Read a note | owning team, or a team it is shared with |
| PATCH | `/notes/:id` | Edit; body must carry the current `version` | admin or member of the owning team |
| DELETE | `/notes/:id` | Delete (soft) | owning team admin, or the author while a member |
| GET | `/notes/:id/shares` | Teams the note is shared with | admin or member of the owning team |
| POST | `/notes/:id/shares` | Share read-only with another team | admin or member of both teams |
| DELETE | `/notes/:id/shares/:teamId` | Stop sharing | admin or member of the owning team, or receiving team admin |

Roles, per team:

| Role | Can |
| --- | --- |
| `admin` | Everything a member can, plus add, remove and re-role members and delete any note |
| `member` | Read, create and edit notes; share them; delete notes they wrote |
| `viewer` | Read only |

Personal notes: every user gets a team of one called "Personal" at
registration. Create a note there (`POST /teams/<personal team id>/notes`) and
only you can see it. Its membership is fixed, and a personal note can be shared
read-only with a team you can write in.

Errors use one shape: `{ "statusCode": 409, "message": "...", "error": "Conflict" }`.
Status codes: `400` validation, `401` no or bad token, `403` visible but not
allowed, `404` not found or not visible, `409` duplicate or stale version,
`429` rate limited.
List responses are `{ "items": [...], "nextCursor": "..." | null }`.

## How I read the brief

> You're building a note-taking service used and shared amongst several small
> teams. Users need somewhere to capture and work with their notes.

The brief is short, so these are the readings I built to:

- **"Used and shared amongst several small teams"** is taken both ways. Several
  teams use the one service and are isolated from each other, and a note can
  also be shared from one team to another.
- **A note belongs to exactly one team.** Everyone in that team can read it,
  and admins and members can edit it; that is what makes it a team's note and
  not one person's.
- **"Their notes" also means private ones.** Each user has a personal team of
  one, so a private note is a team note whose team has a single member.
- **Sharing to another team is read-only.** The owning team stays the single
  place a note is edited.
- **A user can belong to several teams**, with a role (`admin`, `member` or
  read-only `viewer`) in each.
- **"Capture and work with"** means create, edit, tag, full-text search, filter,
  page through and delete. Plain-text bodies; no attachments or rich text.
- **No front-end.** The brief asks for a back-end, so the API is the "somewhere"
  users capture and work with notes. The Swagger page at `/docs` and the curl
  walkthrough above stand in as the client.
- Teams are small, so team administration is minimal: add by email, change role,
  remove, leave.

## The design choices I spent the most time on

### 1. A relational model, with one place that decides who can see a note

PostgreSQL, with `users`, `teams`, `memberships`, `notes` (each owned by one
team) and `note_shares`. One function, `NotesService.loadWithAccess`, decides
access for every note route: admins and members of the owning team get
`write`, its viewers and members of a team the note is shared with get `read`,
and everyone else gets `404`.

- **Why personal notes are a team of one.** A private note is a note in a team
  with a single member, marked by a unique `personal_for_user_id` on `teams`
  and created in the same transaction as the user. There is no second code
  path for private notes, so there is no second access rule to get wrong.

- **Why relational.** The hard part is not storing notes but deciding who can
  see them, and that is a question about relationships. In Postgres it is a
  join that is correct at the moment of the request, so removing a member or
  revoking a share takes effect on the next call. A document store would have
  me copy membership into each note and keep the copies in step.
- **Why 404 and not 403.** Ids cannot be probed to learn what exists. `403` is
  used only when the caller can see the thing but may not do that action.
- **Why sharing is read-only.** The owning team stays the one place a note is
  edited, deleted and shared from. The sharer must belong to both teams, so
  notes cannot be pushed at unrelated teams.
- **Cost.** Schema changes need migrations, every request reads membership
  from the database, and the list query's "owned OR shared" filter cannot be
  fully served by one index.

### 2. Concurrent edits: a version check, not last-write-wins

Every note has a `version`. An update must send the version the client last
read and is applied with `WHERE id = $1 AND version = $2`; if no row matches,
somebody else saved first and the API answers `409`.

- **Why.** Shared notes mean two people will edit the same note.
  Last-write-wins silently erases the first save. Locking a note leaves
  stranded locks to clean up. Real-time co-editing (CRDT) is a large, stateful
  build that is out of proportion for small teams. The version check is one
  atomic statement, holds no lock while someone types, and keeps the API
  stateless.
- **Cost.** Clients must handle the `409` (re-fetch, merge, retry), and the
  check is per note, so edits to different fields of one note still conflict.

### 3. NestJS over Express

Authentication is switched on for every route by a global guard, and routes
opt out with `@Public()`. Only register, login, health and the docs page are
public.

- **Why.** In Express, protecting a route is something you remember to do;
  here a new route is protected even if its author forgets. Nest also gives a
  structure other engineers know, dependency injection that lets the tests
  boot the real application, and an OpenAPI page generated from the same DTOs
  that validate requests.
- **What it does not do.** Nest does not supply the auth itself: the JWT guard
  is about 40 lines I wrote, and the access rule lives in a service because it
  depends on data only known after a query.
- **Cost.** A heavier dependency tree, decorators that rely on a legacy
  TypeScript feature, and more ceremony per endpoint. For a one-file prototype
  I would use Express.

## Other decisions, briefly

- **TypeScript.** Types flow from the Drizzle schema into every query result,
  so a renamed column is a compile error and not a runtime surprise. Types
  vanish at runtime, which is why request bodies are still validated.
- **Drizzle ORM.** Close to SQL and fully typed, and it gets out of the way for
  the two queries that need raw SQL (search and the pagination comparison). It
  has no official Nest integration; `DbModule` is the small provider that
  supplies it.
- **Migrations are committed SQL, applied by an init job.** `drizzle-kit
  generate` writes reviewable SQL into `drizzle/`. The `migrate` Compose service
  applies it and the API waits on `service_completed_successfully`. The API
  never migrates on boot, so several replicas cannot race each other.
- **Postgres does the searching.** Full-text search is a GIN index over
  `to_tsvector(title || body)`, queried with `websearch_to_tsquery`. No second
  system to run or keep in sync. Results are newest-first, not ranked by
  relevance, and stemming is English-only.
- **Tags are a `text[]` column** with a GIN index: simple to read, write and
  filter. Renaming a tag across a team or counting tags is more awkward than
  with a tags table.
- **Keyset pagination.** Cursors encode `(created_at, id)`, so pages stay
  stable and fast while notes are being added, unlike `OFFSET`. There is no
  "jump to page N". Timestamps are stored at millisecond precision so they
  survive the round-trip through JavaScript dates exactly.
- **Soft delete.** Deleting sets `deleted_at`, so a mistaken delete in a shared
  space can be undone by an operator. Only the author or a team admin can
  delete.
- **Stateless JWT.** HS256 with the algorithm pinned on verification, one hour,
  no refresh or revocation. Simple and horizontally scalable; a leaked token is
  valid until it expires.
- **Passwords** use scrypt from `node:crypto` at N=2^17 (about 128 MB and 200 ms
  per hash), which avoids a native dependency. The cost parameters are stored
  with each hash so they can be raised later. Login takes the same time whether
  or not the email exists.
- **Rate limiting per user.** Register and login allow 10 attempts a minute per
  IP; everything else allows 300 a minute per signed-in user. Authentication
  runs first so the limit can be keyed by user: a small team often sits behind
  one office IP and should not share one allowance. `X-Forwarded-For` is
  believed only for `TRUST_PROXY` hops.
- **Failing fast and logging safely.** Database connections and statements have
  timeouts, so a slow query or an exhausted pool returns an error and does not
  hang requests. Unexpected errors return a plain 500 and are logged with the
  SQL text only, never the bound values (note text, password hashes). Null
  characters and forged pagination cursors are rejected with `400` before they
  reach Postgres.

## If I had more time

### Change

- **Split the list query.** "Owned by my team OR shared with my team" would
  become a `UNION` of two indexed queries. Fine at small-team scale today, the
  first thing to slow down as notes grow.
- **Move rate-limit counters out of process.** They are in memory, so each API
  replica enforces its own limit. A shared store (Redis) or limits at the edge
  fixes that.
- **Limit login attempts per account as well as per IP**, so one account cannot
  be attacked from many addresses.
- **Rank search results by relevance**, and add highlighting. Results are
  currently newest-first.
- **Make conflicts easier for clients.** Return the current note in the `409`
  body so a client can show a diff without a second request, and accept the
  version as an `If-Match` header.

### Add

- **Note history.** Versions are already counted; keeping the prior revisions
  would give undo and "who changed what".
- **An audit trail** for membership and sharing changes.
- **Invitations** for people who have not registered yet. Today a member can
  only be added by the email of an existing account, which also reveals whether
  that email has an account.
- **Team rename and delete endpoints.**
- **Restore and purge for deleted notes.** Soft-deleted rows are currently kept
  forever and can only be restored in the database.
- **Sharing a note with one person**, not only with a whole team.
- **Operational basics:** structured request logs with a request id, metrics,
  and separate liveness and readiness probes.

### Stop doing

- **Stop owning passwords.** For a tool used inside teams, I would delegate
  identity to an SSO/OIDC provider and delete the register, login and hashing
  code, along with the password reset and email verification it would otherwise
  need.
- **Stop shipping a default `JWT_SECRET` in `docker-compose.yml`.** It is there
  so a reviewer can start the service with one command. Anywhere real, the
  secret would be required and come from a secret manager.
- **Stop serving Swagger UI from the production API.** It is convenient for
  review; in production I would publish the OpenAPI document separately.
- **Stop storing note text only as plain text in one column** once notes need
  formatting or attachments; bodies would move to a structured format and
  files to object storage.

## Configuration

| Variable | Default | Notes |
| --- | --- | --- |
| `DATABASE_URL` | none, required | `postgres://...` |
| `JWT_SECRET` | none, required | At least 32 characters. Compose supplies a development-only default; set your own anywhere shared |
| `JWT_EXPIRES_IN_SECONDS` | `3600` | Access token lifetime |
| `PORT` | `3000` | |
| `RATE_LIMIT_PER_MINUTE` | `300` | Per signed-in user |
| `AUTH_RATE_LIMIT_PER_MINUTE` | `10` | Register and login, per IP |
| `TRUST_PROXY` | `0` | Number of reverse proxies in front of the API |

The API refuses to start if a value is missing or invalid.

## Development

Requires Node 24.2 or later.

```sh
npm install
docker compose up -d db          # Postgres only
cp .env.example .env
npm run build && node --env-file=.env dist/db/migrate.js
node --env-file=.env dist/main.js
```

After changing `src/db/schema.ts`, run `npm run db:generate` and commit the new
file in `drizzle/`.

### Tests

End-to-end tests run the real application against a real Postgres. They create
and migrate a separate `notes_test` database, so they do not touch dev data.

```sh
docker compose up -d db
npm test
```

CI (`.github/workflows/ci.yml`) runs the type check and this suite against a
Postgres service on every push to `main` and every pull request.

They concentrate on what would hurt most if it broke: isolation between teams,
read-only sharing, the three roles, personal notes, stale-write rejection,
hostile input, and rate limits.

## Layout

```
src/
  auth/      registration, login, global JWT guard, password hashing
  teams/     teams and memberships; membership/role checks
  notes/     notes, search, pagination, sharing, access rules
  db/        Drizzle schema, DB provider, migration runner
  common/    error filter, input guard, per-user rate limiter
drizzle/     generated SQL migrations (committed)
test/        end-to-end tests
```
