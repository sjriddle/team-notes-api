import {
  ConflictException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { eq } from 'drizzle-orm';
import { DB, type Db, pgErrorCode } from '../db/db.module.js';
import { users } from '../db/schema.js';
import { createPersonalTeam } from '../teams/teams.service.js';
import type { LoginDto, RegisterDto } from './auth.dto.js';
import { hashPassword, verifyPassword } from './password.js';

const publicUser = {
  id: users.id,
  email: users.email,
  name: users.name,
  createdAt: users.createdAt,
};

@Injectable()
export class AuthService {
  // Verified against when the email is unknown, so login takes the same time
  // whether or not the account exists.
  private readonly dummyHash = hashPassword('not-a-real-password');

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly jwt: JwtService,
  ) {}

  async register(dto: RegisterDto) {
    const passwordHash = await hashPassword(dto.password);
    try {
      // One transaction: a user never exists without their personal team.
      const user = await this.db.transaction(async (tx) => {
        const [created] = await tx
          .insert(users)
          .values({ email: dto.email, name: dto.name, passwordHash })
          .returning(publicUser);
        await createPersonalTeam(tx, created.id);
        return created;
      });
      return { user, accessToken: await this.sign(user) };
    } catch (err) {
      if (pgErrorCode(err) === '23505') {
        throw new ConflictException('Email is already registered');
      }
      throw err;
    }
  }

  async login(dto: LoginDto) {
    const [row] = await this.db
      .select()
      .from(users)
      .where(eq(users.email, dto.email));
    const ok = await verifyPassword(
      dto.password,
      row?.passwordHash ?? (await this.dummyHash),
    );
    // Same error for unknown email and wrong password.
    if (!row || !ok) {
      throw new UnauthorizedException('Invalid email or password');
    }
    const { passwordHash: _omit, ...user } = row;
    return { user, accessToken: await this.sign(user) };
  }

  async getProfile(userId: string) {
    const [user] = await this.db
      .select(publicUser)
      .from(users)
      .where(eq(users.id, userId));
    if (!user) throw new UnauthorizedException('User no longer exists');
    return user;
  }

  private sign(user: { id: string; email: string }) {
    return this.jwt.signAsync({ sub: user.id, email: user.email });
  }
}
