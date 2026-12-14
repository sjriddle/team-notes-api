import { Module } from '@nestjs/common';
import { TeamsModule } from '../teams/teams.module.js';
import { NotesController } from './notes.controller.js';
import { NotesService } from './notes.service.js';

@Module({
  imports: [TeamsModule],
  controllers: [NotesController],
  providers: [NotesService],
})
export class NotesModule {}
