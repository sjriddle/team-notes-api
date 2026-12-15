import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  and,
  arrayContains,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
} from 'drizzle-orm';
import { DB, type Db } from '../db/db.module.js';
import {
  memberships,
  noteSearchVector,
  noteShares,
  notes,
  teams,
} from '../db/schema.js';
import { TeamsService } from '../teams/teams.service.js';
import type {
  CreateNoteDto,
  ListNotesQueryDto,
  UpdateNoteDto,
} from './notes.dto.js';

const noteColumns = {
  id: notes.id,
  teamId: notes.teamId,
  authorId: notes.authorId,
  title: notes.title,
  body: notes.body,
  tags: notes.tags,
  version: notes.version,
  createdAt: notes.createdAt,
  updatedAt: notes.updatedAt,
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_TIMESTAMP_RE = /^[1-9]\d{3}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function encodeCursor(row: { createdAt: Date; id: string }): string {
  return Buffer.from(`${row.createdAt.toISOString()}|${row.id}`).toString(
    'base64url',
  );
}

/**
 * Accepts only what encodeCursor produces; anything looser would reach
 * Postgres and fail there as a cast error (a 500, not a 400).
 */
function decodeCursor(cursor: string): { createdAt: string; id: string } {
  const [createdAt, id, ...rest] = Buffer.from(cursor, 'base64url')
    .toString('utf8')
    .split('|');
  const valid =
    rest.length === 0 &&
    createdAt !== undefined &&
    id !== undefined &&
    ISO_TIMESTAMP_RE.test(createdAt) &&
    !Number.isNaN(Date.parse(createdAt)) &&
    new Date(createdAt).toISOString() === createdAt &&
    UUID_RE.test(id);
  if (!valid) throw new BadRequestException('Invalid cursor');
  return { createdAt, id };
}

@Injectable()
export class NotesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly teams: TeamsService,
  ) {}

  async create(userId: string, teamId: string, dto: CreateNoteDto) {
    const { role } = await this.teams.requireMember(userId, teamId);
    if (role === 'viewer') {
      throw new ForbiddenException('Viewers cannot create notes in this team');
    }
    const [note] = await this.db
      .insert(notes)
      .values({
        teamId,
        authorId: userId,
        title: dto.title,
        body: dto.body ?? '',
        tags: dto.tags ?? [],
      })
      .returning(noteColumns);
    return note;
  }

  /**
   * Notes owned by the team plus notes other teams have shared with it,
   * newest first, keyset-paginated on (created_at, id).
   */
  async list(userId: string, teamId: string, query: ListNotesQueryDto) {
    const { role } = await this.teams.requireMember(userId, teamId);
    if (query.deleted && role === 'viewer') {
      throw new ForbiddenException('Viewers cannot list deleted notes');
    }
    const limit = query.limit ?? 20;

    const sharedWithTeam = this.db
      .select({ id: noteShares.noteId })
      .from(noteShares)
      .where(eq(noteShares.teamId, teamId));

    // The trash holds only the team's own notes; shared notes belong elsewhere.
    const conditions = query.deleted
      ? [isNotNull(notes.deletedAt), eq(notes.teamId, teamId)]
      : [
          isNull(notes.deletedAt),
          or(eq(notes.teamId, teamId), inArray(notes.id, sharedWithTeam)),
        ];
    if (query.q) {
      conditions.push(
        sql`${noteSearchVector} @@ websearch_to_tsquery('english', ${query.q})`,
      );
    }
    if (query.tag) conditions.push(arrayContains(notes.tags, [query.tag]));
    if (query.cursor) {
      const c = decodeCursor(query.cursor);
      conditions.push(
        sql`(${notes.createdAt}, ${notes.id}) < (${c.createdAt}::timestamptz, ${c.id}::uuid)`,
      );
    }

    const rows = await this.db
      .select(noteColumns)
      .from(notes)
      .where(and(...conditions))
      .orderBy(desc(notes.createdAt), desc(notes.id))
      .limit(limit + 1);

    const items = rows.slice(0, limit);
    return {
      items,
      nextCursor:
        rows.length > limit ? encodeCursor(items[items.length - 1]) : null,
    };
  }

  async get(userId: string, noteId: string) {
    const { note, access } = await this.loadWithAccess(userId, noteId);
    return { ...note, access };
  }

  /**
   * Any member of the owning team may edit. The write only lands if the
   * client's version is still current; otherwise 409, so concurrent edits
   * are never silently overwritten.
   */
  async update(userId: string, noteId: string, dto: UpdateNoteDto) {
    // `== null`: a field sent as null is treated as not sent.
    if (dto.title == null && dto.body == null && dto.tags == null) {
      throw new BadRequestException('Nothing to update');
    }
    await this.requireWrite(userId, noteId);
    const [updated] = await this.db
      .update(notes)
      .set({
        ...(dto.title != null && { title: dto.title }),
        ...(dto.body != null && { body: dto.body }),
        ...(dto.tags != null && { tags: dto.tags }),
        version: sql`${notes.version} + 1`,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(notes.id, noteId),
          eq(notes.version, dto.version),
          isNull(notes.deletedAt),
        ),
      )
      .returning(noteColumns);
    if (!updated) {
      // Send the note as it is now, so the client can show the difference and
      // retry without a second request.
      const [current] = await this.db
        .select(noteColumns)
        .from(notes)
        .where(and(eq(notes.id, noteId), isNull(notes.deletedAt)));
      if (!current) throw new NotFoundException('Note not found');
      throw new ConflictException({
        statusCode: 409,
        error: 'Conflict',
        message:
          'Note was modified by someone else; retry with the current version',
        current,
      });
    }
    return updated;
  }

  /** Soft delete. Only the author or an admin of the owning team. */
  async remove(userId: string, noteId: string) {
    const { note, role } = await this.requireWrite(userId, noteId);
    if (note.authorId !== userId && role !== 'admin') {
      throw new ForbiddenException(
        'Only the author or a team admin can delete a note',
      );
    }
    await this.db
      .update(notes)
      .set({ deletedAt: sql`now()` })
      .where(eq(notes.id, noteId));
  }

  /** Undo a delete. Same rule as deleting: the author or a team admin. */
  async restore(userId: string, noteId: string) {
    const [note] = await this.db
      .select({ teamId: notes.teamId, authorId: notes.authorId })
      .from(notes)
      .where(and(eq(notes.id, noteId), isNotNull(notes.deletedAt)));
    const membership = note
      ? await this.teams.getMembership(userId, note.teamId)
      : null;
    if (!note || !membership) throw new NotFoundException('Note not found');
    if (
      membership.role === 'viewer' ||
      (note.authorId !== userId && membership.role !== 'admin')
    ) {
      throw new ForbiddenException(
        'Only the author or a team admin can restore a note',
      );
    }
    const [restored] = await this.db
      .update(notes)
      .set({ deletedAt: null })
      .where(eq(notes.id, noteId))
      .returning(noteColumns);
    return restored;
  }

  async listShares(userId: string, noteId: string) {
    await this.requireWrite(userId, noteId);
    return this.db
      .select({
        teamId: noteShares.teamId,
        teamName: teams.name,
        sharedBy: noteShares.sharedBy,
        sharedAt: noteShares.createdAt,
      })
      .from(noteShares)
      .innerJoin(teams, eq(teams.id, noteShares.teamId))
      .where(eq(noteShares.noteId, noteId));
  }

  /**
   * Share read-only with another team. The caller must be able to write in
   * both the owning team and the target team, so notes cannot be pushed at arbitrary
   * teams and team ids cannot be probed.
   */
  async share(userId: string, noteId: string, targetTeamId: string) {
    const { note } = await this.requireWrite(userId, noteId);
    if (targetTeamId === note.teamId) {
      throw new BadRequestException('Note already belongs to that team');
    }
    const target = await this.teams.requireMember(userId, targetTeamId);
    if (target.isPersonal) {
      throw new BadRequestException(
        'Notes cannot be shared to a personal team',
      );
    }
    if (target.role === 'viewer') {
      throw new ForbiddenException('Viewers cannot share notes into this team');
    }
    await this.db
      .insert(noteShares)
      .values({ noteId, teamId: targetTeamId, sharedBy: userId })
      .onConflictDoNothing();
    return this.listShares(userId, noteId);
  }

  /**
   * A member of the owning team can revoke a share; an admin of the
   * receiving team can decline it.
   */
  async unshare(userId: string, noteId: string, targetTeamId: string) {
    const { note, access } = await this.loadWithAccess(userId, noteId);
    if (access !== 'write') {
      const target = await this.teams.getMembership(userId, targetTeamId);
      if (target?.role !== 'admin') {
        throw new ForbiddenException('Not allowed to remove this share');
      }
    }
    await this.db
      .delete(noteShares)
      .where(
        and(
          eq(noteShares.noteId, note.id),
          eq(noteShares.teamId, targetTeamId),
        ),
      );
  }

  /**
   * The single place note visibility is decided:
   *  - admin or member of the owning team -> 'write'
   *  - viewer in the owning team          -> 'read'
   *  - member of a team it's shared to     -> 'read'
   *  - anyone else                         -> 404 (existence is not revealed)
   * A personal note is a note in the author's one-person team, so the same
   * rule covers it.
   */
  private async loadWithAccess(userId: string, noteId: string) {
    const [note] = await this.db
      .select(noteColumns)
      .from(notes)
      .where(and(eq(notes.id, noteId), isNull(notes.deletedAt)));
    if (!note) throw new NotFoundException('Note not found');

    const membership = await this.teams.getMembership(userId, note.teamId);
    if (membership) {
      const access = membership.role === 'viewer' ? 'read' : 'write';
      return { note, access, role: membership.role } as const;
    }

    const [shared] = await this.db
      .select({ teamId: noteShares.teamId })
      .from(noteShares)
      .innerJoin(
        memberships,
        and(
          eq(memberships.teamId, noteShares.teamId),
          eq(memberships.userId, userId),
        ),
      )
      .where(eq(noteShares.noteId, noteId))
      .limit(1);
    if (!shared) throw new NotFoundException('Note not found');
    return { note, access: 'read' as const, role: null };
  }

  /** Admin or member of the owning team; viewers and shared-with teams get 403. */
  private async requireWrite(userId: string, noteId: string) {
    const { note, access, role } = await this.loadWithAccess(userId, noteId);
    if (access !== 'write') {
      throw new ForbiddenException(
        role === 'viewer'
          ? 'Viewers have read-only access to this team'
          : 'This note is shared with your team read-only',
      );
    }
    return { note, role };
  }
}
