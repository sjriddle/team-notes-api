import { Transform } from 'class-transformer';

/** Trims a string field before validation, so "   " fails a minimum length. */
export const Trim = () =>
  Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));
