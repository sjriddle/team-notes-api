import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { DB, type Db, pgErrorCode, type Tx } from '../db/db.module.js';
import { memberships, teams, users } from '../db/schema.js';

/** admin: manages members and any note. member: creates and edits. viewer: reads. */
export type TeamRole = 'admin' | 'member' | 'viewer';

export interface Membership {
  role: TeamRole;
  isPersonal: boolean;
}

/**
 * Every user gets a team of one for their private notes, so personal notes
 * follow exactly the same access rule as team notes. Call inside the
 * registration transaction.
 */
export async function createPersonalTeam(tx: Tx, userId: string) {
  const [team] = await tx
    .insert(teams)
    .values({ name: 'Personal', personalForUserId: userId })
    .returning({ id: teams.id });
  await tx
    .insert(memberships)
    .values({ teamId: team.id, userId, role: 'admin' });
}

const lastAdmin = () =>
  new ConflictException('A team must keep at least one admin');

@Injectable()
export class TeamsService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async getMembership(
    userId: string,
    teamId: string,
  ): Promise<Membership | null> {
    const [row] = await this.db
      .select({
        role: memberships.role,
        personalForUserId: teams.personalForUserId,
      })
      .from(memberships)
      .innerJoin(teams, eq(teams.id, memberships.teamId))
      .where(
        and(eq(memberships.teamId, teamId), eq(memberships.userId, userId)),
      );
    return row
      ? { role: row.role, isPersonal: row.personalForUserId !== null }
      : null;
  }

  /**
   * Non-members get 404, not 403, so team ids cannot be probed for existence.
   */
  async requireMember(userId: string, teamId: string): Promise<Membership> {
    const membership = await this.getMembership(userId, teamId);
    if (!membership) throw new NotFoundException('Team not found');
    return membership;
  }

  /** Admin of a shared team: the only one who may change its membership. */
  private async requireAdminOfSharedTeam(userId: string, teamId: string) {
    const membership = await this.requireMember(userId, teamId);
    if (membership.role !== 'admin') {
      throw new ForbiddenException('Team admin role required');
    }
    this.rejectPersonal(membership);
  }

  private rejectPersonal(membership: Membership) {
    if (membership.isPersonal) {
      throw new BadRequestException(
        'A personal team cannot be renamed, deleted or have its members changed',
      );
    }
  }

  create(userId: string, name: string) {
    return this.db.transaction(async (tx) => {
      const [team] = await tx.insert(teams).values({ name }).returning({
        id: teams.id,
        name: teams.name,
        createdAt: teams.createdAt,
      });
      await tx
        .insert(memberships)
        .values({ teamId: team.id, userId, role: 'admin' });
      return { ...team, isPersonal: false, role: 'admin' as const };
    });
  }

  async rename(actorId: string, teamId: string, name: string) {
    await this.requireAdminOfSharedTeam(actorId, teamId);
    const [team] = await this.db
      .update(teams)
      .set({ name })
      .where(eq(teams.id, teamId))
      .returning({
        id: teams.id,
        name: teams.name,
        createdAt: teams.createdAt,
      });
    return { ...team, isPersonal: false, role: 'admin' as const };
  }

  /** Permanent: the team's memberships, notes and shares go with it. */
  async remove(actorId: string, teamId: string) {
    await this.requireAdminOfSharedTeam(actorId, teamId);
    await this.db.delete(teams).where(eq(teams.id, teamId));
  }

  /** The caller's teams with their role in each; personal team first. */
  listForUser(userId: string) {
    return this.db
      .select({
        id: teams.id,
        name: teams.name,
        createdAt: teams.createdAt,
        isPersonal: sql<boolean>`${teams.personalForUserId} is not null`,
        role: memberships.role,
      })
      .from(memberships)
      .innerJoin(teams, eq(teams.id, memberships.teamId))
      .where(eq(memberships.userId, userId))
      .orderBy(
        sql`${teams.personalForUserId} is null`,
        asc(teams.name),
        asc(teams.id),
      );
  }

  async listMembers(actorId: string, teamId: string) {
    await this.requireMember(actorId, teamId);
    return this.db
      .select({
        userId: users.id,
        email: users.email,
        name: users.name,
        role: memberships.role,
        joinedAt: memberships.createdAt,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.teamId, teamId))
      .orderBy(asc(memberships.createdAt));
  }

  async addMember(
    actorId: string,
    teamId: string,
    email: string,
    role: TeamRole = 'member',
  ) {
    await this.requireAdminOfSharedTeam(actorId, teamId);
    const [user] = await this.db
      .select({ id: users.id, email: users.email, name: users.name })
      .from(users)
      .where(eq(users.email, email));
    if (!user)
      throw new NotFoundException('No registered user with that email');
    try {
      await this.db
        .insert(memberships)
        .values({ teamId, userId: user.id, role });
    } catch (err) {
      if (pgErrorCode(err) === '23505') {
        throw new ConflictException('User is already a member of this team');
      }
      throw err;
    }
    return { userId: user.id, email: user.email, name: user.name, role };
  }

  /** Admin only. The last admin cannot be demoted. */
  async updateRole(
    actorId: string,
    teamId: string,
    userId: string,
    role: TeamRole,
  ) {
    await this.requireAdminOfSharedTeam(actorId, teamId);
    await this.db.transaction(async (tx) => {
      const { target, admins } = await this.lockMembers(tx, teamId, userId);
      if (target.role === 'admin' && role !== 'admin' && admins === 1) {
        throw lastAdmin();
      }
      await tx
        .update(memberships)
        .set({ role })
        .where(
          and(eq(memberships.teamId, teamId), eq(memberships.userId, userId)),
        );
    });
    return { userId, role };
  }

  /** Admins can remove anyone; members can remove themselves (leave). */
  async removeMember(actorId: string, teamId: string, userId: string) {
    const actor = await this.requireMember(actorId, teamId);
    if (actorId !== userId && actor.role !== 'admin') {
      throw new ForbiddenException('Team admin role required');
    }
    this.rejectPersonal(actor);
    await this.db.transaction(async (tx) => {
      const { target, admins } = await this.lockMembers(tx, teamId, userId);
      if (target.role === 'admin' && admins === 1) throw lastAdmin();
      await tx
        .delete(memberships)
        .where(
          and(eq(memberships.teamId, teamId), eq(memberships.userId, userId)),
        );
    });
  }

  /**
   * Locks the team's memberships so two concurrent changes cannot both pass
   * the last-admin check and leave the team with no admin.
   */
  private async lockMembers(tx: Tx, teamId: string, userId: string) {
    const members = await tx
      .select({ userId: memberships.userId, role: memberships.role })
      .from(memberships)
      .where(eq(memberships.teamId, teamId))
      .for('update');
    const target = members.find((m) => m.userId === userId);
    if (!target) throw new NotFoundException('Member not found');
    const admins = members.filter((m) => m.role === 'admin').length;
    return { target, admins };
  }
}
