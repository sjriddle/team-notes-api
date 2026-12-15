import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { Trim } from '../common/trim.decorator.js';

export class CreateTeamDto {
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name: string;
}

export class AddMemberDto {
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail()
  email: string;

  @IsOptional()
  @IsIn(['admin', 'member', 'viewer'])
  role?: 'admin' | 'member' | 'viewer';
}

export class UpdateMemberDto {
  @IsIn(['admin', 'member', 'viewer'])
  role: 'admin' | 'member' | 'viewer';
}
