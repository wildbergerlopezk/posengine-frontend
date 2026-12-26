export type CorsOriginDecision =
  | { allowed: true }
  | { allowed: false; reason: string }

export const APP_CORS_ALLOWED_HEADERS = [
  'Content-Type',
  'Authorization',
  'X-Requested-With',
  'Accept',
  'X-Client-Request',
  'X-Request-ID',
  'Idempotency-Key',
  'X-Quick-Pin-Device',
] as const

const LOCALHOST_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/
const LOCAL_NETWORK_ORIGIN = /^https?:\/\/(192\.168|10|172\.\d+)\.\d+\.\d+(:\d+)?$/
const DEV_BIND_ADDRESS_ORIGIN = /^https?:\/\/0\.0\.0\.0(:\d+)?$/

function parseConfiguredOrigins(corsOriginEnv: string): {
  explicitOrigins: string[]
  hasWildcard: boolean
} {
  const configured = corsOriginEnv
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)

  return {
    explicitOrigins: configured.filter((origin) => origin !== '*'),
    hasWildcard: configured.includes('*'),
  }
}

export function validateCorsConfiguration(params: {
  isProd: boolean
  corsOriginEnv: string
}): void {
  if (!params.isProd) {
    return
  }

  const { explicitOrigins, hasWildcard } = parseConfiguredOrigins(
    params.corsOriginEnv,
  )

  if (hasWildcard) {
    throw new Error(
      'CORS_ORIGIN no puede contener el wildcard (*) en producción',
    )
  }

  if (explicitOrigins.length === 0) {
    throw new Error('CORS_ORIGIN es obligatoria en producción')
  }
}

export function evaluateCorsOrigin(params: {
  origin: string | undefined
  isProd: boolean
  corsOriginEnv: string
}): CorsOriginDecision {
  const { origin, isProd, corsOriginEnv } = params

  if (!origin) {
    return { allowed: true }
  }

  const { explicitOrigins, hasWildcard } = parseConfiguredOrigins(corsOriginEnv)

  if (isProd) {
    if (explicitOrigins.length === 0) {
      return {
        allowed: false,
        reason: hasWildcard
          ? 'CORS bloqueado: el wildcard (*) no está permitido en producción'
          : 'CORS bloqueado: CORS_ORIGIN no está configurada en producción',
      }
    }

    if (explicitOrigins.includes(origin)) {
      return { allowed: true }
    }

    return { allowed: false, reason: `CORS bloqueado: ${origin}` }
  }

  if (corsOriginEnv.trim() === '' || hasWildcard) {
    return { allowed: true }
  }

  if (explicitOrigins.includes(origin)) {
    return { allowed: true }
  }

  if (
    LOCALHOST_ORIGIN.test(origin) ||
    LOCAL_NETWORK_ORIGIN.test(origin) ||
    DEV_BIND_ADDRESS_ORIGIN.test(origin)
  ) {
    return { allowed: true }
  }

  return { allowed: false, reason: `CORS bloqueado: ${origin}` }
}
