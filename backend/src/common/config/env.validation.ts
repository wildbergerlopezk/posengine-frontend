const WEAK_JWT_SECRETS = new Set([
  'secret',
  'changeme',
  'change-me',
  'jwt_secret',
  'your-secret',
  'your-secret-key',
  'supersecret',
])

function validateOptionalInt(
  config: Record<string, unknown>,
  key: string,
  min: number,
  max?: number,
) {
  const raw = config[key]
  if (raw === undefined || raw === null || raw === '') return
  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed < min || (max !== undefined && parsed > max)) {
    const range = max !== undefined ? `[${min}, ${max}]` : `>= ${min}`
    throw new Error(`Invalid environment variable ${key}: expected an integer ${range}.`)
  }
}

export function validateEnvironment(config: Record<string, unknown>): Record<string, unknown> {
  const databaseUrl = typeof config.DATABASE_URL === 'string' ? config.DATABASE_URL.trim() : ''
  if (!/^postgres(ql)?:\/\//i.test(databaseUrl)) {
    throw new Error(
      'Invalid or missing DATABASE_URL: expected a postgres:// or postgresql:// connection string.',
    )
  }

  const jwtSecret = typeof config.JWT_SECRET === 'string' ? config.JWT_SECRET.trim() : ''
  if (jwtSecret.length < 16 || WEAK_JWT_SECRETS.has(jwtSecret.toLowerCase())) {
    throw new Error(
      'Invalid or missing JWT_SECRET: must be at least 16 characters and not a placeholder value.',
    )
  }

  validateOptionalInt(config, 'PORT', 1, 65535)
  validateOptionalInt(config, 'SMTP_PORT', 1, 65535)
  validateOptionalInt(config, 'DB_POOL_MAX', 1)
  validateOptionalInt(config, 'DB_POOL_IDLE_TIMEOUT_MS', 1000)
  validateOptionalInt(config, 'DB_POOL_CONNECTION_TIMEOUT_MS', 500)
  validateOptionalInt(config, 'DB_STATEMENT_TIMEOUT_MS', 1000)
  validateOptionalInt(config, 'DB_LOCK_TIMEOUT_MS', 500)
  validateOptionalInt(config, 'TOKEN_CLEANUP_INTERVAL_MINUTES', 0)
  validateOptionalInt(config, 'IDEMPOTENCY_TTL_DAYS', 1)
  validateOptionalInt(config, 'REVOKED_TOKEN_RETENTION_DAYS', 1)

  return config
}
