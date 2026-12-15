function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}

function int(name: string, fallback: number, min = 0): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min) {
    throw new Error(`Invalid ${name}: expected an integer >= ${min}`);
  }
  return value;
}

/**
 * Read lazily so the migration job only needs DATABASE_URL. The API reads
 * every value while its modules are created, so a bad value stops it at boot.
 */
export const config = {
  get port(): number {
    return int('PORT', 3000, 1);
  },
  get databaseUrl(): string {
    return required('DATABASE_URL');
  },
  get jwtSecret(): string {
    const secret = required('JWT_SECRET');
    if (secret.length < 32) {
      throw new Error('Invalid JWT_SECRET: must be at least 32 characters');
    }
    return secret;
  },
  get jwtExpiresInSeconds(): number {
    return int('JWT_EXPIRES_IN_SECONDS', 3600, 1);
  },
  /**
   * Reverse proxies in front of the API. X-Forwarded-For is believed only for
   * this many hops, so a client cannot dodge rate limits with a forged header.
   */
  get trustProxy(): number {
    return int('TRUST_PROXY', 0);
  },
  /** Requests per minute, per signed-in user (per IP when anonymous). */
  get rateLimitPerMinute(): number {
    return int('RATE_LIMIT_PER_MINUTE', 300, 1);
  },
  /** Register/login attempts per minute, per IP. */
  get authRateLimitPerMinute(): number {
    return int('AUTH_RATE_LIMIT_PER_MINUTE', 10, 1);
  },
};

/** Reads every value once, so a bad setting stops the API at boot. */
export function assertConfig(): void {
  for (const key of Object.keys(config) as (keyof typeof config)[]) {
    void config[key];
  }
}
