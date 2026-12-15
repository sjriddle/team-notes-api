import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Trim } from '../common/trim.decorator.js';

/** Tags are stored trimmed, lower-cased and de-duplicated. */
const normaliseTags = ({ value }: { value: unknown }) =>
  Array.isArray(value)
    ? [
        ...new Set(
          value.map((t) =>
            typeof t === 'string' ? t.trim().toLowerCase() : t,
          ),
        ),
      ]
    : value;

export class CreateNoteDto {
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title: string;

  @IsOptional()
  @IsString()
  @MaxLength(100_000)
  body?: string;

  @IsOptional()
  @Transform(normaliseTags)
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(50, { each: true })
  tags?: string[];
}

export class UpdateNoteDto {
  @IsOptional()
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100_000)
  body?: string;

  @IsOptional()
  @Transform(normaliseTags)
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(50, { each: true })
  tags?: string[];

  /** The version the client last read; the update is rejected with 409 if stale. */
  @IsInt()
  @Min(1)
  version: number;
}

export class ListNotesQueryDto {
  /** `true` lists the team's deleted notes instead (admin or member). */
  @IsOptional()
  @Transform(({ value }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  deleted?: boolean;

  /** Full-text search over title and body (web-search syntax). */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;

  /** Only notes carrying this tag. */
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsString()
  @MaxLength(50)
  tag?: string;

  /** Opaque cursor from a previous page's nextCursor. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class ShareNoteDto {
  /** Team to share the note with (read-only). */
  @IsUUID()
  teamId: string;
}
