import { validateEnvironment } from './env.validation'

describe('validateEnvironment', () => {
  const validEnv = {
    DATABASE_URL: 'postgresql://user:pass@127.0.0.1:5432/posengine',
    JWT_SECRET: 'a-strong-secret-value-at-least-16-chars',
    PORT: '3006',
    DB_POOL_MAX: '15',
  }

  it('accepts a valid environment configuration', () => {
    expect(validateEnvironment(validEnv)).toEqual(validEnv)
  })

  it('rejects missing or non-postgres DATABASE_URL', () => {
    expect(() => validateEnvironment({ ...validEnv, DATABASE_URL: '' })).toThrow(/DATABASE_URL/)
    expect(() => validateEnvironment({ ...validEnv, DATABASE_URL: 'mysql://host/db' })).toThrow(
      /DATABASE_URL/,
    )
  })

  it('rejects short or placeholder JWT_SECRET', () => {
    expect(() => validateEnvironment({ ...validEnv, JWT_SECRET: 'short' })).toThrow(/JWT_SECRET/)
    expect(() => validateEnvironment({ ...validEnv, JWT_SECRET: 'changeme' })).toThrow(/JWT_SECRET/)
  })

  it('rejects out-of-range numeric optional variables', () => {
    expect(() => validateEnvironment({ ...validEnv, PORT: '70000' })).toThrow(/PORT/)
    expect(() => validateEnvironment({ ...validEnv, DB_POOL_MAX: '0' })).toThrow(/DB_POOL_MAX/)
  })
})
