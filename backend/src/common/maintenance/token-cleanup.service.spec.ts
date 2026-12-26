jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}))

import { TokenCleanupService } from './token-cleanup.service'

describe('TokenCleanupService', () => {
  const prisma: any = {
    idempotencyRecord: { deleteMany: jest.fn() },
    refreshToken: { deleteMany: jest.fn() },
    quickPinDevice: { deleteMany: jest.fn() },
    passwordResetToken: { deleteMany: jest.fn() },
    emailVerificationToken: { deleteMany: jest.fn() },
  }
  const service = new TokenCleanupService(prisma)

  beforeEach(() => {
    jest.resetAllMocks()
    prisma.idempotencyRecord.deleteMany.mockResolvedValue({ count: 3 })
    prisma.refreshToken.deleteMany.mockResolvedValue({ count: 2 })
    prisma.quickPinDevice.deleteMany.mockResolvedValue({ count: 1 })
    prisma.passwordResetToken.deleteMany.mockResolvedValue({ count: 4 })
    prisma.emailVerificationToken.deleteMany.mockResolvedValue({ count: 5 })
  })

  it('prunes expired and stale revoked/used records across all 5 tables', async () => {
    const now = new Date('2026-12-26T12:00:00.000Z')
    const counts = await service.pruneExpiredRecords(now)

    expect(counts).toEqual({
      idempotencyRecords: 3,
      refreshTokens: 2,
      quickPinDevices: 1,
      passwordResetTokens: 4,
      emailVerificationTokens: 5,
    })
    expect(prisma.idempotencyRecord.deleteMany).toHaveBeenCalledWith({
      where: { createdAt: { lt: new Date('2026-12-19T12:00:00.000Z') } },
    })
    expect(prisma.refreshToken.deleteMany).toHaveBeenCalledWith({
      where: {
        OR: [
          { expiresAt: { lt: now } },
          { revokedAt: { lt: new Date('2026-12-19T12:00:00.000Z') } },
        ],
      },
    })
    expect(prisma.passwordResetToken.deleteMany).toHaveBeenCalledWith({
      where: {
        OR: [
          { expiresAt: { lt: now } },
          { usedAt: { lt: new Date('2026-12-25T12:00:00.000Z') } },
        ],
      },
    })
  })

  it('does not schedule background intervals during tests', () => {
    const spy = jest.spyOn(global, 'setInterval')
    service.onModuleInit()
    expect(spy).not.toHaveBeenCalled()
    spy.mockRestore()
  })
})
