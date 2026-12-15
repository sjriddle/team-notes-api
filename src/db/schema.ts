import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

// Millisecond precision so timestamps round-trip through JS Dates exactly;
// keyset pagination compares on created_at and would skip rows otherwise.
const ts = (name: string) =>
  timestamp(name, { withTimezone: true, precision: 3 });

// admin: manages members, edits and deletes any note.
// member: creates and edits notes.  viewer: read-only.
export const teamRole = pgEnum('team_role', ['admin', 'member', 'viewer']);

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const teams = pgTable('teams', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  // Set only on a user's personal team (their private notes). Unique, so the
  // database guarantees at most one personal team per user.
  personalForUserId: uuid('personal_for_user_id')
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const memberships = pgTable(
  'memberships',
  {
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: teamRole('role').notNull().default('member'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.userId] }),
    index('memberships_user_idx').on(t.userId),
  ],
);

export const notes = pgTable(
  'notes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    authorId: uuid('author_id')
      .notNull()
      .references(() => users.id),
    title: text('title').notNull(),
    body: text('body').notNull().default(''),
    tags: text('tags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    // Optimistic-concurrency token, incremented on every update.
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    deletedAt: ts('deleted_at'),
  },
  (t) => [
    index('notes_team_created_idx').on(
      t.teamId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
    index('notes_tags_idx').using('gin', t.tags),
    index('notes_search_idx').using(
      'gin',
      sql`to_tsvector('english', ${t.title} || ' ' || ${t.body})`,
    ),
  ],
);

/** Must match the expression in notes_search_idx for the index to be used. */
export const noteSearchVector = sql`to_tsvector('english', ${notes.title} || ' ' || ${notes.body})`;

/** A note shared read-only with a team other than the one that owns it. */
export const noteShares = pgTable(
  'note_shares',
  {
    noteId: uuid('note_id')
      .notNull()
      .references(() => notes.id, { onDelete: 'cascade' }),
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    sharedBy: uuid('shared_by')
      .notNull()
      .references(() => users.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.noteId, t.teamId] }),
    index('note_shares_team_idx').on(t.teamId),
  ],
);
