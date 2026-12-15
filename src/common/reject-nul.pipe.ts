import { BadRequestException, type PipeTransform } from '@nestjs/common';

function hasNul(value: unknown): boolean {
  if (typeof value === 'string') return value.includes('\0');
  if (value && typeof value === 'object')
    return Object.values(value).some(hasNul);
  return false;
}

/**
 * Postgres text cannot store a NUL character; without this check one in any
 * body, query or path value would surface as a 500 from the driver. Applied
 * globally so no DTO can forget it.
 */
export class RejectNulPipe implements PipeTransform {
  transform(value: unknown) {
    if (hasNul(value)) {
      throw new BadRequestException('Input must not contain null characters');
    }
    return value;
  }
}
