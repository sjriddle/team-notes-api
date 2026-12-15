import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { AuthModule } from './auth/auth.module.js';
import { ErrorsFilter } from './common/errors.filter.js';
import { config } from './config.js';
import { DbModule } from './db/db.module.js';
import { HealthController } from './health.controller.js';
import { NotesModule } from './notes/notes.module.js';
import { TeamsModule } from './teams/teams.module.js';

@Module({
  imports: [
    DbModule,
    ThrottlerModule.forRootAsync({
      useFactory: () => [{ ttl: 60_000, limit: config.rateLimitPerMinute }],
    }),
    AuthModule,
    TeamsModule,
    NotesModule,
  ],
  controllers: [HealthController],
  providers: [{ provide: APP_FILTER, useClass: ErrorsFilter }],
})
export class AppModule {}
