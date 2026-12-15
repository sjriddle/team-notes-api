import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { type AuthUser, CurrentUser } from '../auth/decorators.js';
import {
  CreateNoteDto,
  ListNotesQueryDto,
  ShareNoteDto,
  UpdateNoteDto,
} from './notes.dto.js';
import { NotesService } from './notes.service.js';

@ApiTags('notes')
@ApiBearerAuth()
@Controller()
export class NotesController {
  constructor(private readonly notes: NotesService) {}

  @Post('teams/:teamId/notes')
  create(
    @CurrentUser() user: AuthUser,
    @Param('teamId', ParseUUIDPipe) teamId: string,
    @Body() dto: CreateNoteDto,
  ) {
    return this.notes.create(user.id, teamId, dto);
  }

  /** The team's notes plus notes shared with it; search, tag filter, paging. */
  @Get('teams/:teamId/notes')
  list(
    @CurrentUser() user: AuthUser,
    @Param('teamId', ParseUUIDPipe) teamId: string,
    @Query() query: ListNotesQueryDto,
  ) {
    return this.notes.list(user.id, teamId, query);
  }

  /** Includes `access`: "write" for the owning team, "read" for shared. */
  @Get('notes/:id')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.notes.get(user.id, id);
  }

  /** Requires the current `version`; responds 409 if the note has moved on. */
  @Patch('notes/:id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateNoteDto,
  ) {
    return this.notes.update(user.id, id, dto);
  }

  /** Author or owning-team admin only. */
  @Delete('notes/:id')
  @HttpCode(204)
  remove(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.notes.remove(user.id, id);
  }

  /** Undo a delete. Find deleted notes with `GET /teams/:teamId/notes?deleted=true`. */
  @Post('notes/:id/restore')
  @HttpCode(200)
  restore(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.notes.restore(user.id, id);
  }

  @Get('notes/:id/shares')
  listShares(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.notes.listShares(user.id, id);
  }

  /** Share read-only with another team the caller also belongs to. */
  @Post('notes/:id/shares')
  share(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ShareNoteDto,
  ) {
    return this.notes.share(user.id, id, dto.teamId);
  }

  @Delete('notes/:id/shares/:teamId')
  @HttpCode(204)
  unshare(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('teamId', ParseUUIDPipe) teamId: string,
  ) {
    return this.notes.unshare(user.id, id, teamId);
  }
}
