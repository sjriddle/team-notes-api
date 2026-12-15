import 'reflect-metadata';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { describeUnknownError } from '../src/common/errors.filter.js';
import { DB, type Db } from '../src/db/db.module.js';

let app: NestExpressApplication;
const http = () => request(app.getHttpServer());

interface Session {
  id: string;
  email: string;
  auth: { Authorization: string };
}

let counter = 0;
async function signUp(name: string): Promise<Session> {
  const email = `${name}-${++counter}@example.com`;
  const res = await http()
    .post('/auth/register')
    .send({ email, name, password: 'correct-horse' })
    .expect(201);
  return {
    id: res.body.user.id,
    email,
    auth: { Authorization: `Bearer ${res.body.accessToken}` },
  };
}

async function createTeam(owner: Session, name: string): Promise<string> {
  const res = await http()
    .post('/teams')
    .set(owner.auth)
    .send({ name })
    .expect(201);
  return res.body.id;
}

async function createNote(
  user: Session,
  teamId: string,
  body: Record<string, unknown>,
) {
  const res = await http()
    .post(`/teams/${teamId}/notes`)
    .set(user.auth)
    .send(body)
    .expect(201);
  return res.body;
}

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  app = moduleRef.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.init();
  await app
    .get<Db>(DB)
    .execute(
      sql`truncate users, teams, memberships, notes, note_shares cascade`,
    );
});

afterAll(async () => {
  await app.close();
});

describe('auth', () => {
  it('rejects unauthenticated requests', async () => {
    await http().get('/teams').expect(401);
    await http().get('/teams').set('Authorization', 'Bearer nope').expect(401);
  });

  it('registers, logs in and never returns the password hash', async () => {
    const alice = await signUp('alice');
    const login = await http()
      .post('/auth/login')
      .send({ email: alice.email.toUpperCase(), password: 'correct-horse' })
      .expect(200);
    expect(login.body.user).not.toHaveProperty('passwordHash');
    const me = await http()
      .get('/me')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .expect(200);
    expect(me.body.email).toBe(alice.email);

    await http()
      .post('/auth/login')
      .send({ email: alice.email, password: 'wrong-password' })
      .expect(401);
    await http()
      .post('/auth/register')
      .send({ email: alice.email, name: 'dup', password: 'correct-horse' })
      .expect(409);
  });

  it('validates input', async () => {
    await http()
      .post('/auth/register')
      .send({ email: 'not-an-email', name: 'x', password: 'short' })
      .expect(400);
  });
});

describe('team isolation', () => {
  it('hides a team and its notes from non-members', async () => {
    const alice = await signUp('alice');
    const mallory = await signUp('mallory');
    const teamId = await createTeam(alice, 'Alpha');
    const note = await createNote(alice, teamId, { title: 'Secret plan' });

    await http().get(`/teams/${teamId}/notes`).set(mallory.auth).expect(404);
    await http().get(`/teams/${teamId}/members`).set(mallory.auth).expect(404);
    await http()
      .post(`/teams/${teamId}/notes`)
      .set(mallory.auth)
      .send({ title: 'intrusion' })
      .expect(404);
    await http().get(`/notes/${note.id}`).set(mallory.auth).expect(404);
    await http()
      .patch(`/notes/${note.id}`)
      .set(mallory.auth)
      .send({ title: 'defaced', version: 1 })
      .expect(404);
    await http().delete(`/notes/${note.id}`).set(mallory.auth).expect(404);

    // Mallory sees only her own personal team.
    const teams = await http().get('/teams').set(mallory.auth).expect(200);
    expect(teams.body.map((t: any) => t.isPersonal)).toEqual([true]);
  });

  it('lets only admins manage members and keeps one admin', async () => {
    const alice = await signUp('alice');
    const bob = await signUp('bob');
    const carol = await signUp('carol');
    const teamId = await createTeam(alice, 'Alpha');

    await http()
      .post(`/teams/${teamId}/members`)
      .set(alice.auth)
      .send({ email: bob.email })
      .expect(201);
    await http()
      .post(`/teams/${teamId}/members`)
      .set(alice.auth)
      .send({ email: bob.email })
      .expect(409);
    await http()
      .post(`/teams/${teamId}/members`)
      .set(bob.auth)
      .send({ email: carol.email })
      .expect(403);

    // The sole admin cannot leave; a member can.
    await http()
      .delete(`/teams/${teamId}/members/${alice.id}`)
      .set(alice.auth)
      .expect(409);
    await http()
      .delete(`/teams/${teamId}/members/${bob.id}`)
      .set(bob.auth)
      .expect(204);
    await http().get(`/teams/${teamId}/notes`).set(bob.auth).expect(404);
  });
});

describe('working with notes', () => {
  it('lets team-mates edit, with stale writes rejected', async () => {
    const alice = await signUp('alice');
    const bob = await signUp('bob');
    const teamId = await createTeam(alice, 'Alpha');
    await http()
      .post(`/teams/${teamId}/members`)
      .set(alice.auth)
      .send({ email: bob.email })
      .expect(201);
    const note = await createNote(alice, teamId, {
      title: 'Draft',
      body: 'v1',
    });
    expect(note.version).toBe(1);

    const bobEdit = await http()
      .patch(`/notes/${note.id}`)
      .set(bob.auth)
      .send({ body: 'bob was here', version: 1 })
      .expect(200);
    expect(bobEdit.body.version).toBe(2);
    expect(bobEdit.body.title).toBe('Draft');

    // Alice still holds version 1: her write must not clobber Bob's.
    const conflict = await http()
      .patch(`/notes/${note.id}`)
      .set(alice.auth)
      .send({ body: 'alice overwrites', version: 1 })
      .expect(409);
    // The conflict carries the note as it is now, ready to diff and retry.
    expect(conflict.body.current).toMatchObject({
      id: note.id,
      body: 'bob was here',
      version: 2,
    });
    const current = await http()
      .get(`/notes/${note.id}`)
      .set(alice.auth)
      .expect(200);
    expect(current.body.body).toBe('bob was here');

    await http()
      .patch(`/notes/${note.id}`)
      .set(alice.auth)
      .send({ body: 'no version' })
      .expect(400);
  });

  it('restricts delete to the author or a team admin', async () => {
    const alice = await signUp('alice');
    const bob = await signUp('bob');
    const teamId = await createTeam(alice, 'Alpha');
    await http()
      .post(`/teams/${teamId}/members`)
      .set(alice.auth)
      .send({ email: bob.email })
      .expect(201);
    const alices = await createNote(alice, teamId, { title: "Alice's" });
    const bobs = await createNote(bob, teamId, { title: "Bob's" });

    await http().delete(`/notes/${alices.id}`).set(bob.auth).expect(403);
    await http().delete(`/notes/${bobs.id}`).set(alice.auth).expect(204); // admin
    await http().get(`/notes/${bobs.id}`).set(bob.auth).expect(404);

    const list = await http()
      .get(`/teams/${teamId}/notes`)
      .set(bob.auth)
      .expect(200);
    expect(list.body.items.map((n: any) => n.id)).toEqual([alices.id]);
  });

  it('searches, filters by tag and paginates', async () => {
    const alice = await signUp('alice');
    const teamId = await createTeam(alice, 'Alpha');
    for (let i = 1; i <= 5; i++) {
      await createNote(alice, teamId, {
        title: `Standup ${i}`,
        body: i === 3 ? 'Discussed the database migration' : 'Nothing notable',
        tags: i % 2 ? ['Odd', ' odd ', 'meeting'] : ['even'],
      });
    }

    const search = await http()
      .get(`/teams/${teamId}/notes`)
      .query({ q: 'migrations' }) // stemmed match
      .set(alice.auth)
      .expect(200);
    expect(search.body.items.map((n: any) => n.title)).toEqual(['Standup 3']);

    const tagged = await http()
      .get(`/teams/${teamId}/notes`)
      .query({ tag: 'odd' })
      .set(alice.auth)
      .expect(200);
    expect(tagged.body.items).toHaveLength(3);
    expect(tagged.body.items[0].tags).toEqual(['odd', 'meeting']);

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: any = await http()
        .get(`/teams/${teamId}/notes`)
        .query({ limit: 2, ...(cursor && { cursor }) })
        .set(alice.auth)
        .expect(200);
      seen.push(...page.body.items.map((n: any) => n.title));
      cursor = page.body.nextCursor;
      pages++;
    } while (cursor);
    expect(pages).toBe(3);
    expect(seen).toEqual([5, 4, 3, 2, 1].map((i) => `Standup ${i}`));

    await http()
      .get(`/teams/${teamId}/notes`)
      .query({ cursor: 'garbage' })
      .set(alice.auth)
      .expect(400);
    await http()
      .get(`/teams/${teamId}/notes`)
      .query({ limit: 1000 })
      .set(alice.auth)
      .expect(400);
  });
});

describe('sharing across teams', () => {
  it('gives the receiving team read-only access until revoked', async () => {
    const alice = await signUp('alice'); // in Alpha and Beta
    const bob = await signUp('bob'); // Beta only
    const mallory = await signUp('mallory'); // Gamma only
    const alpha = await createTeam(alice, 'Alpha');
    const beta = await createTeam(bob, 'Beta');
    const gamma = await createTeam(mallory, 'Gamma');
    await http()
      .post(`/teams/${beta}/members`)
      .set(bob.auth)
      .send({ email: alice.email })
      .expect(201);
    const note = await createNote(alice, alpha, { title: 'Roadmap' });
    const other = await createNote(alice, alpha, { title: 'Alpha only' });

    await http().get(`/notes/${note.id}`).set(bob.auth).expect(404);

    // Alice cannot push the note at a team she is not in.
    await http()
      .post(`/notes/${note.id}/shares`)
      .set(alice.auth)
      .send({ teamId: gamma })
      .expect(404);
    await http()
      .post(`/notes/${note.id}/shares`)
      .set(alice.auth)
      .send({ teamId: alpha })
      .expect(400);

    const shares = await http()
      .post(`/notes/${note.id}/shares`)
      .set(alice.auth)
      .send({ teamId: beta })
      .expect(201);
    expect(shares.body.map((s: any) => s.teamId)).toEqual([beta]);

    const read = await http()
      .get(`/notes/${note.id}`)
      .set(bob.auth)
      .expect(200);
    expect(read.body.access).toBe('read');
    const betaList = await http()
      .get(`/teams/${beta}/notes`)
      .set(bob.auth)
      .expect(200);
    expect(betaList.body.items.map((n: any) => n.id)).toEqual([note.id]);

    // Read-only: no edits, deletes or re-sharing, and nothing else leaks.
    await http()
      .patch(`/notes/${note.id}`)
      .set(bob.auth)
      .send({ title: 'hijacked', version: 1 })
      .expect(403);
    await http().delete(`/notes/${note.id}`).set(bob.auth).expect(403);
    await http()
      .post(`/notes/${note.id}/shares`)
      .set(bob.auth)
      .send({ teamId: beta })
      .expect(403);
    await http().get(`/notes/${other.id}`).set(bob.auth).expect(404);
    await http().get(`/notes/${note.id}`).set(mallory.auth).expect(404);

    await http()
      .delete(`/notes/${note.id}/shares/${beta}`)
      .set(alice.auth)
      .expect(204);
    await http().get(`/notes/${note.id}`).set(bob.auth).expect(404);
  });
});

describe('hostile input', () => {
  it('rejects null characters with 400 wherever text is accepted', async () => {
    const alice = await signUp('alice');
    const teamId = await createTeam(alice, 'Alpha');
    await http()
      .post(`/teams/${teamId}/notes`)
      .set(alice.auth)
      .send({ title: 'bad\u0000title' })
      .expect(400);
    await http()
      .post(`/teams/${teamId}/notes`)
      .set(alice.auth)
      .send({ title: 'ok', tags: ['a\u0000b'] })
      .expect(400);
    await http()
      .get(`/teams/${teamId}/notes?q=%00`)
      .set(alice.auth)
      .expect(400);
    await http()
      .post('/auth/register')
      .send({
        email: 'nul@example.com',
        name: 'a\u0000',
        password: 'correct-horse',
      })
      .expect(400);
  });

  it('rejects blank names and treats explicit nulls as not sent', async () => {
    const alice = await signUp('alice');
    const bob = await signUp('bob');
    await http()
      .post('/teams')
      .set(alice.auth)
      .send({ name: '   ' })
      .expect(400);
    const teamId = await createTeam(alice, '  Alpha  ');
    await http()
      .post(`/teams/${teamId}/notes`)
      .set(alice.auth)
      .send({ title: '   ' })
      .expect(400);
    const note = await createNote(alice, teamId, { title: '  Padded  ' });
    expect(note.title).toBe('Padded');

    // A null field is ignored, never written to a NOT NULL column.
    await http()
      .patch(`/notes/${note.id}`)
      .set(alice.auth)
      .send({ title: null, version: 1 })
      .expect(400); // nothing left to update
    const edited = await http()
      .patch(`/notes/${note.id}`)
      .set(alice.auth)
      .send({ title: null, body: 'kept title', version: 1 })
      .expect(200);
    expect(edited.body).toMatchObject({ title: 'Padded', body: 'kept title' });
    const added = await http()
      .post(`/teams/${teamId}/members`)
      .set(alice.auth)
      .send({ email: bob.email, role: null })
      .expect(201);
    expect(added.body.role).toBe('member');
  });

  it('rejects forged cursors with 400', async () => {
    const alice = await signUp('alice');
    const teamId = await createTeam(alice, 'Alpha');
    const forge = (raw: string) => Buffer.from(raw).toString('base64url');
    const id = '00000000-0000-4000-8000-000000000000';
    for (const raw of [
      `2026-13-45T00:00:00.000Z|${id}`, // not a real date
      `2026|${id}`, // parses in JS, not the issued format
      `2026-01-01T00:00:00.000Z|not-a-uuid`,
      `2026-01-01T00:00:00.000Z|${id}|extra`,
    ]) {
      await http()
        .get(`/teams/${teamId}/notes`)
        .query({ cursor: forge(raw) })
        .set(alice.auth)
        .expect(400);
    }
  });

  it('answers malformed JSON and empty updates with 400', async () => {
    const alice = await signUp('alice');
    const teamId = await createTeam(alice, 'Alpha');
    const note = await createNote(alice, teamId, { title: 'n' });
    await http()
      .post(`/teams/${teamId}/notes`)
      .set(alice.auth)
      .set('content-type', 'application/json')
      .send('{"title":')
      .expect(400);
    await http()
      .patch(`/notes/${note.id}`)
      .set(alice.auth)
      .send({ version: 1 })
      .expect(400);
  });

  it('keeps bound query parameters out of the error log', () => {
    const err = Object.assign(
      new Error('Failed query: insert into notes ... params: my secret note'),
      {
        query: 'insert into notes (title) values ($1)',
        params: ['my secret note'],
        cause: { code: '22021', message: 'invalid byte sequence' },
      },
    );
    const logged = JSON.stringify(describeUnknownError(err));
    expect(logged).toContain('insert into notes (title) values ($1)');
    expect(logged).toContain('22021');
    expect(logged).not.toContain('my secret note');
  });

  it('sets security headers', async () => {
    const res = await http().get('/health').expect(200);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});

describe('viewer role', () => {
  it('can read but not create, edit, delete or share', async () => {
    const alice = await signUp('alice');
    const vic = await signUp('vic');
    const alpha = await createTeam(alice, 'Alpha');
    await http()
      .post(`/teams/${alpha}/members`)
      .set(alice.auth)
      .send({ email: vic.email, role: 'viewer' })
      .expect(201);
    const note = await createNote(alice, alpha, { title: 'Handbook' });

    const list = await http()
      .get(`/teams/${alpha}/notes`)
      .set(vic.auth)
      .expect(200);
    expect(list.body.items).toHaveLength(1);
    const read = await http()
      .get(`/notes/${note.id}`)
      .set(vic.auth)
      .expect(200);
    expect(read.body.access).toBe('read');

    await http()
      .post(`/teams/${alpha}/notes`)
      .set(vic.auth)
      .send({ title: 'nope' })
      .expect(403);
    await http()
      .patch(`/notes/${note.id}`)
      .set(vic.auth)
      .send({ title: 'nope', version: 1 })
      .expect(403);
    await http().delete(`/notes/${note.id}`).set(vic.auth).expect(403);
    await http().get(`/notes/${note.id}/shares`).set(vic.auth).expect(403);

    // A viewer cannot share a team's note out, nor share their own note in.
    const vics = await createTeam(vic, "Vic's team");
    await http()
      .post(`/notes/${note.id}/shares`)
      .set(vic.auth)
      .send({ teamId: vics })
      .expect(403);
    const vicNote = await createNote(vic, vics, { title: 'Mine' });
    await http()
      .post(`/notes/${vicNote.id}/shares`)
      .set(vic.auth)
      .send({ teamId: alpha })
      .expect(403);
  });

  it('lets an admin change roles, with effect on the next request', async () => {
    const alice = await signUp('alice');
    const bob = await signUp('bob');
    const alpha = await createTeam(alice, 'Alpha');
    await http()
      .post(`/teams/${alpha}/members`)
      .set(alice.auth)
      .send({ email: bob.email })
      .expect(201);
    const bobs = await createNote(bob, alpha, { title: "Bob's" });
    const role = (r: string, who: Session, target: Session) =>
      http()
        .patch(`/teams/${alpha}/members/${target.id}`)
        .set(who.auth)
        .send({ role: r });

    await role('viewer', bob, bob).expect(403); // members cannot change roles
    await role('owner', alice, bob).expect(400);
    await role('viewer', alice, bob).expect(200);

    // Demoted: Bob can no longer edit or delete even the note he wrote.
    await http()
      .patch(`/notes/${bobs.id}`)
      .set(bob.auth)
      .send({ title: 'x', version: 1 })
      .expect(403);
    await http().delete(`/notes/${bobs.id}`).set(bob.auth).expect(403);

    await role('member', alice, alice).expect(409); // last admin stays
    await role('admin', alice, bob).expect(200);
    await role('member', bob, alice).expect(200); // now there are two
    const members = await http()
      .get(`/teams/${alpha}/members`)
      .set(bob.auth)
      .expect(200);
    expect(members.body.map((m: any) => m.role).sort()).toEqual([
      'admin',
      'member',
    ]);
  });
});

describe('personal notes', () => {
  it('gives each user a private team that nobody else can see or join', async () => {
    const alice = await signUp('alice');
    const bob = await signUp('bob');
    await createTeam(alice, 'Alpha');

    const teams = await http().get('/teams').set(alice.auth).expect(200);
    expect(teams.body.map((t: any) => [t.name, t.isPersonal, t.role])).toEqual([
      ['Personal', true, 'admin'], // listed first
      ['Alpha', false, 'admin'],
    ]);
    const personal = teams.body[0].id;

    const note = await createNote(alice, personal, { title: 'Diary' });
    await http().get(`/notes/${note.id}`).set(alice.auth).expect(200);
    await http().get(`/notes/${note.id}`).set(bob.auth).expect(404);
    await http().get(`/teams/${personal}/notes`).set(bob.auth).expect(404);

    // Membership of a personal team is fixed.
    await http()
      .post(`/teams/${personal}/members`)
      .set(alice.auth)
      .send({ email: bob.email })
      .expect(400);
    await http()
      .delete(`/teams/${personal}/members/${alice.id}`)
      .set(alice.auth)
      .expect(400);
    await http()
      .patch(`/teams/${personal}/members/${alice.id}`)
      .set(alice.auth)
      .send({ role: 'viewer' })
      .expect(400);
  });

  it('lets the owner share a personal note with a team, read-only', async () => {
    const alice = await signUp('alice');
    const bob = await signUp('bob');
    const alpha = await createTeam(alice, 'Alpha');
    await http()
      .post(`/teams/${alpha}/members`)
      .set(alice.auth)
      .send({ email: bob.email })
      .expect(201);
    const teams = await http().get('/teams').set(alice.auth).expect(200);
    const personal = teams.body[0].id;
    const note = await createNote(alice, personal, { title: 'Draft proposal' });

    await http()
      .post(`/notes/${note.id}/shares`)
      .set(alice.auth)
      .send({ teamId: alpha })
      .expect(201);
    const read = await http()
      .get(`/notes/${note.id}`)
      .set(bob.auth)
      .expect(200);
    expect(read.body.access).toBe('read');
    await http()
      .patch(`/notes/${note.id}`)
      .set(bob.auth)
      .send({ title: 'edited', version: 1 })
      .expect(403);

    // A team note cannot be shared into a personal team.
    const teamNote = await createNote(alice, alpha, { title: 'Team note' });
    await http()
      .post(`/notes/${teamNote.id}/shares`)
      .set(alice.auth)
      .send({ teamId: personal })
      .expect(400);
  });
});

describe('trash and team administration', () => {
  it('lists deleted notes and restores them', async () => {
    const alice = await signUp('alice');
    const bob = await signUp('bob');
    const vic = await signUp('vic');
    const alpha = await createTeam(alice, 'Alpha');
    for (const [who, role] of [
      [bob, 'member'],
      [vic, 'viewer'],
    ] as const) {
      await http()
        .post(`/teams/${alpha}/members`)
        .set(alice.auth)
        .send({ email: who.email, role })
        .expect(201);
    }
    const note = await createNote(alice, alpha, {
      title: 'Keep me',
      tags: ['x'],
    });
    await createNote(alice, alpha, { title: 'Still here' });

    // Restoring a live note is a 404: there is nothing to restore.
    await http().post(`/notes/${note.id}/restore`).set(alice.auth).expect(404);
    await http().delete(`/notes/${note.id}`).set(alice.auth).expect(204);

    const trash = await http()
      .get(`/teams/${alpha}/notes`)
      .query({ deleted: true })
      .set(bob.auth)
      .expect(200);
    expect(trash.body.items.map((n: any) => n.title)).toEqual(['Keep me']);
    await http()
      .get(`/teams/${alpha}/notes`)
      .query({ deleted: true })
      .set(vic.auth)
      .expect(403);
    await http()
      .get(`/teams/${alpha}/notes`)
      .query({ deleted: 'maybe' })
      .set(alice.auth)
      .expect(400);

    // Same rule as delete: Bob is neither the author nor an admin.
    await http().post(`/notes/${note.id}/restore`).set(bob.auth).expect(403);
    const outsider = await signUp('mallory');
    await http()
      .post(`/notes/${note.id}/restore`)
      .set(outsider.auth)
      .expect(404);

    const restored = await http()
      .post(`/notes/${note.id}/restore`)
      .set(alice.auth)
      .expect(200);
    expect(restored.body).toMatchObject({
      id: note.id,
      title: 'Keep me',
      tags: ['x'],
    });
    await http().get(`/notes/${note.id}`).set(vic.auth).expect(200);
  });

  it('lets an admin rename and delete a team, but not a personal one', async () => {
    const alice = await signUp('alice');
    const bob = await signUp('bob');
    const alpha = await createTeam(alice, 'Alpha');
    await http()
      .post(`/teams/${alpha}/members`)
      .set(alice.auth)
      .send({ email: bob.email })
      .expect(201);
    const note = await createNote(bob, alpha, { title: 'Team note' });

    await http()
      .patch(`/teams/${alpha}`)
      .set(bob.auth)
      .send({ name: 'x' })
      .expect(403);
    await http().delete(`/teams/${alpha}`).set(bob.auth).expect(403);
    const renamed = await http()
      .patch(`/teams/${alpha}`)
      .set(alice.auth)
      .send({ name: 'Platform' })
      .expect(200);
    expect(renamed.body.name).toBe('Platform');

    const personal = (await http().get('/teams').set(alice.auth)).body[0].id;
    await http()
      .patch(`/teams/${personal}`)
      .set(alice.auth)
      .send({ name: 'x' })
      .expect(400);
    await http().delete(`/teams/${personal}`).set(alice.auth).expect(400);

    await http().delete(`/teams/${alpha}`).set(alice.auth).expect(204);
    await http().get(`/teams/${alpha}/notes`).set(alice.auth).expect(404);
    await http().get(`/notes/${note.id}`).set(bob.auth).expect(404);
    // Bob's account and personal team are untouched.
    const bobTeams = await http().get('/teams').set(bob.auth).expect(200);
    expect(bobTeams.body.map((t: any) => t.isPersonal)).toEqual([true]);
  });
});
