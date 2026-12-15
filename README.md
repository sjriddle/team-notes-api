# Team Notes API

A REST back-end for a note-taking service used and shared amongst several small
teams. Users sign up, form teams, and capture, edit, tag, search and share
notes. Each user also has a private space, and each team member is an admin, a
member or a read-only viewer.

Stack: TypeScript, NestJS 12, PostgreSQL 17, Drizzle ORM, Docker Compose.

Contents: [Run it](#run-it) · [Try it](#try-it) · [API](#api) ·
[How I read the brief](#how-i-read-the-brief) ·
[The design choices I spent the most time on](#the-design-choices-i-spent-the-most-time-on) ·
[If I had more time](#if-i-had-more-time) · [Tests](#tests)

## Run it

Requires Docker only. There is nothing to install or configure: Compose
supplies the database, its URL and a development secret.

```sh
docker compose up --build
```

This starts Postgres, applies the migrations in a one-shot job, then starts the
API.

To verify it works:

1. `curl http://localhost:3000/health` returns `{"status":"ok"}`.
2. Open http://localhost:3000/docs and try the endpoints, or paste the
   walkthrough in [Try it](#try-it).
3. Run the full test suite inside Docker (no local Node needed):

   ```sh
   docker compose run --rm test
   ```

- API: http://localhost:3000
- Interactive docs (Swagger UI): http://localhost:3000/docs
- Health check: http://localhost:3000/health

Ports taken? `API_PORT=3001 DB_PORT=5433 docker compose up --build`.
Reset, including data: `docker compose down -v`.

## Try it

Uses `jq` to pull values out of JSON responses.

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

# Bob finds it by search and edits it
curl -s "$API/teams/$TEAM/notes?q=deploy" -H "authorization: Bearer $BOB"
curl -s -X PATCH $API/notes/$NOTE -H "authorization: Bearer $BOB" -H 'content-type: application/json' \
  -d '{"body":"Deploys were slow; caching fixed it","version":1}'

# Alice is still on version 1, so her edit gets 409 instead of overwriting Bob's
curl -s -X PATCH $API/notes/$NOTE -H "authorization: Bearer $ALICE" -H 'content-type: application/json' \
  -d '{"title":"Retro (final)","version":1}'
```

## API

All routes except register, login, health and the docs page need
`Authorization: Bearer <token>`.

| Method | Path | Purpose | Who |
| --- | --- | --- | --- |
| POST | `/auth/register` | Create an account and its personal team; returns a token | anyone |
| POST | `/auth/login` | Exchange credentials for a token | anyone |
| GET | `/me` | Current user | signed in |
| POST | `/teams` | Create a team | signed in (becomes admin) |
| GET | `/teams` | My teams, personal team first | signed in |
| PATCH | `/teams/:teamId` | Rename a team | admin |
| DELETE | `/teams/:teamId` | Delete a team with its notes and shares, permanently | admin |
| GET | `/teams/:teamId/members` | List members | any role |
| POST | `/teams/:teamId/members` | Add a registered user by email, with a role | admin |
| PATCH | `/teams/:teamId/members/:userId` | Change a member's role | admin |
| DELETE | `/teams/:teamId/members/:userId` | Remove a member, or leave | admin, or yourself |
| POST | `/teams/:teamId/notes` | Create a note | admin, member |
| GET | `/teams/:teamId/notes` | List notes: `q`, `tag`, `limit`, `cursor`; `deleted=true` lists the trash (admin, member) | any role |
| GET | `/notes/:id` | Read a note | owning team, or a team it is shared with |
| PATCH | `/notes/:id` | Edit; must send the current `version`. A `409` includes the current note | admin, member |
| DELETE | `/notes/:id` | Soft delete | admin, or the author if still a member |
| POST | `/notes/:id/restore` | Undo a delete | admin, or the author if still a member |
| GET | `/notes/:id/shares` | Teams the note is shared with | admin, member |
| POST | `/notes/:id/shares` | Share read-only with another team | admin or member of both teams |
| DELETE | `/notes/:id/shares/:teamId` | Stop sharing | admin, member, or receiving team's admin |
| GET | `/health` | Health check; fails if the database is unreachable | anyone |

For note routes, "admin" and "member" mean the caller's role in the team that
owns the note.

| Role | Can |
| --- | --- |
| `admin` | Everything a member can, plus manage members, rename or delete the team, and delete or restore any note |
| `member` | Read, create, edit and share notes; delete or restore notes they wrote |
| `viewer` | Read only |

**Personal notes.** Every user gets a one-person team called "Personal" at
registration. Notes created there are visible only to them, and can be shared
read-only with a team they can write in. Its membership is fixed.

**Responses.** Lists return `{ "items": [...], "nextCursor": "..." | null }`.
Errors return `{ "statusCode", "message", "error" }` with `400` validation,
`401` no or bad token, `403` visible but not allowed, `404` not found or not
visible, `409` conflict (duplicate, stale version, or removing the last admin), `429`
rate limited.

## How I read the brief

The brief leaves language, framework, schema, endpoints, storage and scope to
me. Where each is defended:

| Choice | Decision | Where |
| --- | --- | --- |
| Language | TypeScript | [Other decisions](#other-decisions-briefly) |
| Framework | NestJS | [Design choice 3](#3-nestjs-over-express) |
| Storage and schema | PostgreSQL, five tables | [Design choice 1](#1-a-relational-model-with-one-place-that-decides-who-can-see-a-note) |
| Endpoints | REST, notes addressed by id | [Other decisions](#other-decisions-briefly) |
| Scope | Below | |

What I took the brief to mean:

- **Used and shared among teams** means both things: each team's notes are
  private to that team, and a note can also be shared from one team to another.
- **A note belongs to exactly one team.** Everyone in the team can read it;
  admins and members can edit it.
- **"Their notes" includes private ones.** Each user has a personal team of one.
- **Sharing to another team is read-only**, so the owning team stays the one
  place a note is edited.
- **A user can be in several teams**, with a role in each.
- **A place to capture and work with notes** means the user can create, edit,
  tag, search, filter, page through, delete and restore them. Bodies are plain
  text, with no attachments.

Left out on purpose due to time or scope:

- **A front-end.** The brief asks for a backend; Swagger at `/docs` and the
  curl walkthrough stand in as the client.
- **Real-time co-editing.** See design choice 2.
- **Rich text and attachments.**
- **Account recovery and email** (password reset, verification, invitations).
- **Note history and an audit trail.**

## The design choices I spent the most time on

### 1. A relational model, with one place that decides who can see a note

PostgreSQL, with `users`, `teams`, `memberships`, `notes` (each owned by one
team) and `note_shares`. One function, `NotesService.loadWithAccess`, decides
what a caller may do with a note: admins and members of the owning team get `write`;
its viewers, and members of a team the note is shared with, get `read`;
everyone else gets `404`.

- **Why relational:** The hard part is deciding who can see a note, and that is
  a question about relationships. In Postgres it is a join that is correct at
  the moment of the request, so removing a member, changing a role, or revoking
  a share takes effect on the next call. A document store would have me copy
  membership into each note and keep the copies in step.
- **Why 404, not 403:** IDs cannot be probed to learn what exists. `403` is
  used only when the caller can see the thing but may not do that action.
- **Why personal notes are a team of one:** A private note is a note in a
  single-member team, created in the same transaction as the user. There is no
  second code path, so no second access rule to get wrong.
- **Why sharing is read-only:** The owning team stays the one place a note is
  edited, deleted, and shared from. The sharer must be an admin or member of
  both teams, so notes cannot be pushed at unrelated teams.
- **Cost:** Schema changes need migrations, every request reads membership from
  the database, and the list query's "owned OR shared" filter cannot be fully
  served by one index.

### 2. Concurrent edits: a version check, not last-write-wins

Every note has a `version`. An update must send the version the client last
read and is applied with `WHERE id = $1 AND version = $2`. If no row matches,
somebody else saved first and the API answers `409`.

- **Why a version check:** Two people will edit the same shared note.
  Last-write-wins silently erases the first save. Locking leaves stranded locks
  to clean up. Real-time co-editing (CRDT) is a large, stateful build, out of
  proportion for small teams. The version check is one atomic statement, holds
  no lock while someone types, and keeps the API stateless.
- **Cost:** Clients must handle the `409` (merge and retry; the response
  carries the current note), and the check is per note, so edits to different
  fields still conflict.

### 3. NestJS over Express

A global guard requires authentication on every route; routes opt out with
`@Public()`. Only register, login, health and the docs page are public.

- **Why NestJS:** In Express, protecting a route is something you remember to
  do. Here, a new route is protected even if its author forgets. Nest also gives a
  structure other engineers know, dependency injection that lets the tests boot
  the real application, and an OpenAPI page generated from the same DTOs that
  validate requests.
- **What it does not do:** Nest does not supply the auth itself. The JWT guard
  is about 40 lines I wrote, and the access rule lives in a service because it
  depends on data only known after a query.
- **Cost:** A heavier dependency tree, decorators that rely on a legacy
  TypeScript feature, and more ceremony per endpoint. For a one-file prototype
  I would use Express.

## Other decisions, briefly

- **TypeScript.** One language for the API, the schema and the tests. Types
  flow from the Drizzle schema into every query result, so a renamed column is
  a compile error. The cost is a build step, and types vanish at runtime, so
  request bodies are still validated.
- **Endpoints.** A note is created and listed under its team
  (`/teams/:teamId/notes`) because it always belongs to one, but is read and
  changed at `/notes/:id` because a reader may reach it through a share without
  being in that team. Restore is a `POST` action because it is not a field
  update. The version travels in the request body, not an `If-Match` header, so
  it is visible in the docs and hard to forget.
- **Drizzle ORM.** Typed and close to SQL, with raw SQL where needed (search,
  pagination).
- **Migrations** are committed SQL applied by a one-shot Compose job. The API
  never migrates on boot, so replicas cannot race.
- **Search** is Postgres full-text search over title and body with a GIN index.
  No second system to run; results are newest-first and not ranked.
- **Tags** are a `text[]` column with a GIN index. Simple to filter; renaming or
  counting tags is more awkward than with a tags table.
- **Pagination** is keyset on `(created_at, id)`: stable and fast while notes
  are added, but no "jump to page N".
- **Note deletes are soft** (`deleted_at`): the team can list its deleted notes
  and restore them. Deleting a whole team is permanent.
- **Auth** is a stateless one-hour JWT (HS256, algorithm pinned), with no
  refresh or revocation: a leaked token is valid until it expires.
- **Passwords** use `scrypt` from `node:crypto` at N=2^17, with the cost stored
  in each hash so it can be raised later. Login takes the same time whether or not
  the email exists.
- **Rate limits** are 10 a minute per IP on register and login, and 300 a
  minute per signed-in user elsewhere. They are keyed by user because a small
  team often shares one office IP.
- **Failures.** Database connections and statements have timeouts. Unexpected
  errors return a plain 500 and are logged without bound values (note text,
  password hashes). Null characters and forged cursors get `400`.

## If I had more time

### Change

- **Split the list query** into a `UNION` of "owned" and "shared", each using
  its own index. Today one statement filters on "owned OR shared", which is
  simple and correct but cannot use a single index for both halves, so it is
  the first thing to slow down as notes grow.
- **Move rate-limit counters out of process** (Redis or the edge). Today each
  replica enforces its own limit.
- **Limit login attempts per account**, not only per IP. This would stop an
  attacker trying many passwords on one account from different addresses.
- **Rank search results by relevance** and add highlighting. Ranking is a small
  change to the query, but pagination would need a different cursor, because
  results would no longer be in date order.
- **Version the API** (`/v1`) before a second client depends on it. Today there
  is no version prefix, so a breaking change would reach every client at once.

### Add

- **Note history.** Versions are already counted. Keeping prior revisions would
  give undo and "who changed what", and a conflict could then offer a merge
  against the common ancestor instead of only a `409`.
- **An audit trail** for membership and sharing changes: an append-only table
  recording who changed what, and when.
- **Invitations** for people who have not registered. Today a member must
  already have an account, and adding by email reveals whether one exists.
- **A purge for deleted notes.** They can be restored, but are otherwise kept
  forever. A scheduled job would remove notes deleted more than a set number of
  days ago; their shares go with them.
- **Soft delete for teams.** Deleting a team is permanent today. A soft delete
  would hide the team with its notes and shares, and let an admin restore it.
- **Sharing a note with one person**, not only with a whole team. Team sharing
  is simpler, but a user may want to share with a colleague who is in none of
  their teams.
- **Request logs with a request id, metrics, and separate liveness and
  readiness probes.** Today one `/health` endpoint answers both "is the process
  up" and "can it reach the database". Splitting them lets an orchestrator
  restart a stuck process without restarting everything during a database
  outage, and request ids make production problems traceable.

### Stop doing

- **Stop owning passwords.** I would delegate identity to an SSO/OIDC provider
  and delete the register, login and hashing code. Storing credentials is a
  liability this service does not need to carry.
- **Stop shipping a default `JWT_SECRET` in `docker-compose.yml`.** It exists so
  a reviewer can start the service with one command. In production the secret
  would be random, required at start-up and injected from a secret manager.
- **Stop serving Swagger UI from the production API.** Convenient for review,
  but it hands anyone a map of every endpoint and parameter. In production I
  would publish the OpenAPI document separately, behind authentication.
- **Stop storing note bodies as plain text in one column.** Once notes need
  formatting I would store Markdown and render it safely on the client, and
  keep attachments in object storage with only their metadata in Postgres.

## Configuration

Nothing needs setting to run with Docker Compose; it supplies `DATABASE_URL`
and a development `JWT_SECRET`. These matter only when running the API outside
Compose.

| Variable | Default | Notes |
| --- | --- | --- |
| `DATABASE_URL` | required (set by Compose) | `postgres://...` |
| `JWT_SECRET` | required (set by Compose) | At least 32 characters. The Compose value is for development only |
| `JWT_EXPIRES_IN_SECONDS` | `3600` | Access token lifetime |
| `PORT` | `3000` | |
| `RATE_LIMIT_PER_MINUTE` | `300` | Per signed-in user |
| `AUTH_RATE_LIMIT_PER_MINUTE` | `10` | Register and login, per IP |
| `TRUST_PROXY` | `0` | Reverse proxies in front of the API; `X-Forwarded-For` is believed for this many hops |

The API refuses to start if a value is missing or invalid.

## Development

Requires Node 24.2 or later (`nvm use` picks it up from `.nvmrc`). `npm install`
refuses to run on an older version.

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

The simplest way needs only Docker:

```sh
docker compose run --rm test
```

To run them on your machine instead you need **Node 24.2 or later** and Docker
(for Postgres). Check with `node -v` first; on an older version `npm install`
stops with an "Unsupported engine" error.

```sh
nvm use                    # optional: switches to the version in .nvmrc
npm install
docker compose up -d db
npm test
```

End-to-end tests run the real application against a real Postgres, in a
separate `notes_test` database. They cover isolation between teams, read-only
sharing, the three roles, personal notes, stale-write rejection, restore, team
deletion, hostile input and rate limits. CI runs the type check and this suite
on every push to `main` and every pull request.

## Layout

```
src/
  auth/      registration, login, global JWT guard, password hashing
  teams/     teams, memberships and roles
  notes/     notes, search, pagination, sharing, access rules
  db/        Drizzle schema, DB provider, migration runner
  common/    error filter, input guard, per-user rate limiter
drizzle/     generated SQL migrations (committed)
test/        end-to-end tests
```
