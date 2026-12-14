function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}

/** Read lazily so the migration job only needs DATABASE_URL. */
export const config = {
  get port(): number {
    return Number(process.env.PORT ?? 3000);
  },
  get databaseUrl(): string {
    return required('DATABASE_URL');
  },
  get jwtSecret(): string {
    return required('JWT_SECRET');
  },
  get jwtExpiresInSeconds(): number {
    return Number(process.env.JWT_EXPIRES_IN_SECONDS ?? 3600);
  },
};
