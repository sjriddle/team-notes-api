import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { DB, type Db, pgErrorCode } from '../db/db.module.js';
import { memberships, teams, users } from '../db/schema.js';

export type TeamRole = 'admin' | 'member';

@Injectable()
export class TeamsService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async getRole(userId: string, teamId: string): Promise<TeamRole | null> {
    const [row] = await this.db
      .select({ role: memberships.role })
      .from(memberships)
      .where(
        and(eq(memberships.teamId, teamId), eq(memberships.userId, userId)),
      );
    return row?.role ?? null;
  }

  /**
   * Non-members get 404, not 403, so team ids cannot be probed for existence.
   */
  async requireMember(userId: string, teamId: string): Promise<TeamRole> {
    const role = await this.getRole(userId, teamId);
    if (!role) throw new NotFoundException('Team not found');
    return role;
  }

  async requireAdmin(userId: string, teamId: string): Promise<void> {
    const role = await this.requireMember(userId, teamId);
    if (role !== 'admin') {
      throw new ForbiddenException('Team admin role required');
    }
  }

  create(userId: string, name: string) {
    return this.db.transaction(async (tx) => {
      const [team] = await tx.insert(teams).values({ name }).returning();
      await tx
        .insert(memberships)
        .values({ teamId: team.id, userId, role: 'admin' });
      return { ...team, role: 'admin' as const };
    });
  }

  listForUser(userId: string) {
    return this.db
      .select({
        id: teams.id,
        name: teams.name,
        createdAt: teams.createdAt,
        role: memberships.role,
      })
      .from(memberships)
      .innerJoin(teams, eq(teams.id, memberships.teamId))
      .where(eq(memberships.userId, userId))
      .orderBy(asc(teams.name));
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
    await this.requireAdmin(actorId, teamId);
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

  /** Admins can remove anyone; members can remove themselves (leave). */
  async removeMember(actorId: string, teamId: string, userId: string) {
    const actorRole = await this.requireMember(actorId, teamId);
    if (actorId !== userId && actorRole !== 'admin') {
      throw new ForbiddenException('Team admin role required');
    }
    await this.db.transaction(async (tx) => {
      // Lock the team's memberships so two concurrent removals cannot both
      // pass the last-admin check.
      const members = await tx
        .select({ userId: memberships.userId, role: memberships.role })
        .from(memberships)
        .where(eq(memberships.teamId, teamId))
        .for('update');
      const target = members.find((m) => m.userId === userId);
      if (!target) throw new NotFoundException('Member not found');
      const admins = members.filter((m) => m.role === 'admin').length;
      if (target.role === 'admin' && admins === 1) {
        throw new ConflictException('A team must keep at least one admin');
      }
      await tx
        .delete(memberships)
        .where(
          and(eq(memberships.teamId, teamId), eq(memberships.userId, userId)),
        );
    });
  }
}
