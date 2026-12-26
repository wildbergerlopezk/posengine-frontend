jest.mock('../../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}))

import { NotFoundException, UnauthorizedException } from '@nestjs/common'
import { EmailVerificationService } from './email-verification.service'

describe('EmailVerificationService.verifyEmail', () => {
  const tx: any = {
    emailVerificationToken: {
      findUnique: jest.fn(),
      updateMany: jest.fn(),
    },
    user: { update: jest.fn() },
  }
  const prisma: any = {
    user: { findUnique: jest.fn() },
    emailVerificationToken: { deleteMany: jest.fn(), create: jest.fn() },
    $transaction: jest.fn((callback: (client: any) => unknown) => callback(tx)),
  }
  const mailService = { sendVerificationEmail: jest.fn() }
  let service: EmailVerificationService

  beforeEach(() => {
    jest.resetAllMocks()
    prisma.$transaction.mockImplementation((callback: (client: any) => unknown) => callback(tx))
    service = new EmailVerificationService(prisma, mailService as any)
    tx.emailVerificationToken.findUnique.mockResolvedValue({
      id: 'tok-1',
      userId: 'user-1',
      usedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
    })
  })

  it('rejects without updating user when atomic token consume affects 0 rows', async () => {
    tx.emailVerificationToken.updateMany.mockResolvedValue({ count: 0 })
    tx.emailVerificationToken.findUnique
      .mockResolvedValueOnce({
        id: 'tok-1',
        userId: 'user-1',
        usedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
      })
      .mockResolvedValueOnce({
        usedAt: new Date(),
        expiresAt: new Date(Date.now() + 60_000),
      })

    await expect(service.verifyEmail('raw-token')).rejects.toBeInstanceOf(UnauthorizedException)
    expect(tx.user.update).not.toHaveBeenCalled()
  })

  it('verifies user email only after atomic token consume succeeds', async () => {
    tx.emailVerificationToken.updateMany.mockResolvedValue({ count: 1 })

    const res = await service.verifyEmail('raw-token')

    expect(res).toEqual({ message: 'Correo verificado correctamente' })
    expect(tx.emailVerificationToken.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'tok-1',
        usedAt: null,
        expiresAt: { gt: expect.any(Date) },
      },
      data: { usedAt: expect.any(Date) },
    })
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: { emailVerified: true, emailVerifiedAt: expect.any(Date) },
    })
  })

  it('handles sendVerificationEmail for missing user, verified user, and new token', async () => {
    prisma.user.findUnique.mockResolvedValueOnce(null)
    await expect(service.sendVerificationEmail('missing')).rejects.toBeInstanceOf(NotFoundException)

    prisma.user.findUnique.mockResolvedValueOnce({ id: 'u1', emailVerified: true })
    await expect(service.sendVerificationEmail('u1')).resolves.toEqual({
      message: 'El correo ya está verificado',
    })
    expect(mailService.sendVerificationEmail).not.toHaveBeenCalled()

    prisma.user.findUnique.mockResolvedValueOnce({
      id: 'u2',
      email: 'u2@example.com',
      emailVerified: false,
      tenant: { name: 'Elytech' },
    })
    await expect(service.sendVerificationEmail('u2')).resolves.toEqual({
      message: 'Correo de verificación enviado',
    })
    expect(prisma.emailVerificationToken.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u2' } })
    expect(prisma.emailVerificationToken.create).toHaveBeenCalled()
    expect(mailService.sendVerificationEmail).toHaveBeenCalledWith(
      'u2@example.com',
      expect.any(String),
      'Elytech',
    )
  })
})
