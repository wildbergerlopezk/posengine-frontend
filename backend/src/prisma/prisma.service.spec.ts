jest.mock('../generated/prisma/client', () => ({
  PrismaClient: class PrismaClient {},
}))
jest.mock('@prisma/adapter-pg', () => ({
  PrismaPg: class PrismaPg {},
}))

import { buildPgPoolConfig } from './prisma.service'

describe('buildPgPoolConfig', () => {
  it('applies bounded defaults for desktop and server runtimes', () => {
    const desktop = buildPgPoolConfig({
      DATABASE_URL: 'postgresql://user:pass@127.0.0.1:5432/posengine',
      POSENGINE_DESKTOP_INSTALLATION: '1',
    })
    expect(desktop).toMatchObject({
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
      statement_timeout: 30_000,
      lock_timeout: 10_000,
    })

    const server = buildPgPoolConfig({
      DATABASE_URL: 'postgresql://user:pass@127.0.0.1:5432/posengine',
    })
    expect(server.max).toBe(20)
  })

  it('respects positive integer environment overrides', () => {
    const config = buildPgPoolConfig({
      DATABASE_URL: 'postgresql://user:pass@127.0.0.1:5432/posengine',
      DB_POOL_MAX: '15',
      DB_POOL_IDLE_TIMEOUT_MS: '15000',
      DB_POOL_CONNECTION_TIMEOUT_MS: '3000',
      DB_STATEMENT_TIMEOUT_MS: '12000',
      DB_LOCK_TIMEOUT_MS: '4000',
    })
    expect(config).toMatchObject({
      max: 15,
      idleTimeoutMillis: 15_000,
      connectionTimeoutMillis: 3_000,
      statement_timeout: 12_000,
      lock_timeout: 4_000,
    })
  })
})
