# Team Notes API

A REST back-end for a note-taking service used and shared amongst several small
teams. Users sign up, form teams, and capture, edit, tag, search and share
notes.

Stack: TypeScript, NestJS 12, PostgreSQL 17, Drizzle ORM, Docker Compose.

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
| POST | `/auth/register` | Create an account, returns a token | anyone |
| POST | `/auth/login` | Exchange credentials for a token | anyone |
| GET | `/me` | Current user | signed-in user |
| POST | `/teams` | Create a team | signed-in user (becomes admin) |
| GET | `/teams` | Teams I belong to | signed-in user |
| GET | `/teams/:teamId/members` | List members | team member |
| POST | `/teams/:teamId/members` | Add a registered user by email | team admin |
| DELETE | `/teams/:teamId/members/:userId` | Remove a member, or leave | team admin, or yourself |
| POST | `/teams/:teamId/notes` | Create a note | team member |
| GET | `/teams/:teamId/notes` | List notes: `q`, `tag`, `limit`, `cursor` | team member |
| GET | `/notes/:id` | Read a note | owning team, or a team it is shared with |
| PATCH | `/notes/:id` | Edit; body must carry the current `version` | owning team member |
| DELETE | `/notes/:id` | Delete (soft) | author or owning team admin |
| GET | `/notes/:id/shares` | Teams the note is shared with | owning team member |
| POST | `/notes/:id/shares` | Share read-only with another team | member of both teams |
| DELETE | `/notes/:id/shares/:teamId` | Stop sharing | owning team member, or receiving team admin |

Errors use one shape: `{ "statusCode": 409, "message": "...", "error": "Conflict" }`.
List responses are `{ "items": [...], "nextCursor": "..." | null }`.

## Assumptions

The brief is short, so these are the readings I built to:

- **"Used and shared amongst several small teams"** is taken both ways. Several
  teams use the one service and are isolated from each other, and a note can
  also be shared from one team to another.
- **A note belongs to exactly one team.** Everyone in that team can read and
  edit it; that is what makes it a team's note and not one person's.
- **Sharing to another team is read-only.** The owning team stays the single
  place a note is edited.
- **A user can belong to several teams**, with a role (`admin` or `member`) in
  each.
- **"Capture and work with"** means create, edit, tag, full-text search, filter,
  page through and delete. Plain-text bodies; no attachments or rich text.
- Teams are small, so team administration is minimal: add by email, remove,
  leave.

## Design and trade-offs

**NestJS over Express.** The hard part of this service is authorisation: who can
see and change which note. Nest gives that a declared structure (a global auth
guard, `@Public()` opt-outs, validated DTOs, generated OpenAPI) that the next
engineer will recognise. The cost is a heavier dependency tree and more
ceremony than a few Express handlers. For a service that several teams depend
on, I judged the structure worth it; for a one-file prototype I would not.

**Secure by default.** The auth guard is global, so a new route is protected
unless someone explicitly marks it public. Forgetting a decorator fails closed.

**One place decides note visibility.** `NotesService.loadWithAccess` returns
`write` (owning team), `read` (shared-with team) or 404. Every note route goes
through it. Callers with no access get 404, not 403, so ids cannot be probed
to learn what exists; 403 is used only when the caller can already see the
resource but may not perform the action.

**Optimistic concurrency over last-write-wins.** Shared notes mean two people
will edit at once. Each note has a `version`; an update must send the version
it read and is applied with `WHERE version = ?`. A stale write gets 409 and
nothing is lost. The cost is that clients must handle the 409 (re-fetch,
merge, retry). Real-time co-editing (CRDT/OT) would remove that burden but is
far beyond what small teams taking notes need.

**Postgres does the searching.** Full-text search is a GIN index over
`to_tsvector(title || body)`, queried with `websearch_to_tsquery`; tags are a
`text[]` with a GIN index. There is no second system to run or keep in sync.
The trade-off is basic relevance: results are ordered newest-first, not ranked,
and stemming is English-only.

**Tags as an array, not a table.** Simple to read and write, and indexed. It
makes renaming a tag across a team or listing tag counts more awkward; a
`tags` table would be the move if tag management became a feature.

**Keyset pagination.** Cursors encode `(created_at, id)`, so pages stay stable
and fast while notes are being added, unlike OFFSET. The trade-off is no
"jump to page N". Timestamps are stored at millisecond precision so they
survive the round-trip through JavaScript dates exactly.

**Soft delete.** Deleting sets `deleted_at`, so a mistaken delete in a shared
space is recoverable by an operator. There is no restore endpoint or purge job
yet, so rows are kept indefinitely.

**Stateless JWT, built-in password hashing.** Tokens are HS256, one hour, with
no refresh or revocation: simple and horizontally scalable, but a leaked token
is valid until it expires. Passwords use scrypt from `node:crypto`, which
avoids a native dependency. A production deployment for real teams would more
likely delegate identity to an SSO/OIDC provider.

**Migrations are committed SQL run by an init job.** `drizzle-kit generate`
writes reviewable SQL into `drizzle/`; the `migrate` Compose service applies it
and the API waits on `service_completed_successfully`. The API never migrates
on boot, so several API replicas cannot race each other. The same image is used
for both, so the migrations that ship are the ones the code was built against.

**Drizzle.** Close to SQL, fully typed, and it gets out of the way for the two
queries that need raw SQL (search and the keyset comparison). It has no
official Nest integration; `DbModule` is the ~20 lines that provide it.

## Known limits and what I would do next

- The list query combines "owned by team" and "shared with team" with an `OR`,
  which is fine at small-team scale but would be split into a `UNION` if note
  counts grew large.
- No rate limiting or account lockout on the auth routes.
- No refresh tokens, password reset or email verification; members can only be
  added if they have already registered (no invitations).
- No audit trail or note history. With versions already in place, keeping prior
  revisions would be a natural next step.
- No restore endpoint for soft-deleted notes, and no personal/private notes.
- No structured request logging, metrics or tracing.
- Search ranking, highlighting and non-English text.

## Development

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

They concentrate on what would hurt most if it broke: isolation between teams,
read-only sharing, role checks, and stale-write rejection.

## Layout

```
src/
  auth/      registration, login, global JWT guard, password hashing
  teams/     teams and memberships; membership/role checks
  notes/     notes, search, pagination, sharing, access rules
  db/        Drizzle schema, DB provider, migration runner
drizzle/     generated SQL migrations (committed)
test/        end-to-end tests
```
