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
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { type AuthUser, CurrentUser } from '../auth/decorators.js';
import { AddMemberDto, CreateTeamDto, UpdateMemberDto } from './teams.dto.js';
import { TeamsService } from './teams.service.js';

@ApiTags('teams')
@ApiBearerAuth()
@Controller('teams')
export class TeamsController {
  constructor(private readonly teams: TeamsService) {}

  /** The creator becomes the team's first admin. */
  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateTeamDto) {
    return this.teams.create(user.id, dto.name);
  }

  /** Teams the caller belongs to; their personal team is listed first. */
  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.teams.listForUser(user.id);
  }

  /** Admin only. */
  @Patch(':teamId')
  rename(
    @CurrentUser() user: AuthUser,
    @Param('teamId', ParseUUIDPipe) teamId: string,
    @Body() dto: CreateTeamDto,
  ) {
    return this.teams.rename(user.id, teamId, dto.name);
  }

  /** Admin only. Permanently deletes the team with its notes and shares. */
  @Delete(':teamId')
  @HttpCode(204)
  remove(
    @CurrentUser() user: AuthUser,
    @Param('teamId', ParseUUIDPipe) teamId: string,
  ) {
    return this.teams.remove(user.id, teamId);
  }

  @Get(':teamId/members')
  members(
    @CurrentUser() user: AuthUser,
    @Param('teamId', ParseUUIDPipe) teamId: string,
  ) {
    return this.teams.listMembers(user.id, teamId);
  }

  /** Admin only. Adds an already-registered user by email. */
  @Post(':teamId/members')
  addMember(
    @CurrentUser() user: AuthUser,
    @Param('teamId', ParseUUIDPipe) teamId: string,
    @Body() dto: AddMemberDto,
  ) {
    return this.teams.addMember(
      user.id,
      teamId,
      dto.email,
      dto.role ?? 'member',
    );
  }

  /** Admin only. Change a member's role: admin, member or viewer. */
  @Patch(':teamId/members/:userId')
  updateRole(
    @CurrentUser() user: AuthUser,
    @Param('teamId', ParseUUIDPipe) teamId: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: UpdateMemberDto,
  ) {
    return this.teams.updateRole(user.id, teamId, userId, dto.role);
  }

  /** Admins can remove anyone; any member can remove themselves. */
  @Delete(':teamId/members/:userId')
  @HttpCode(204)
  removeMember(
    @CurrentUser() user: AuthUser,
    @Param('teamId', ParseUUIDPipe) teamId: string,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.teams.removeMember(user.id, teamId, userId);
  }
}
