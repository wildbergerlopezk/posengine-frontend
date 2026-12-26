jest.mock('../../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}))
jest.mock('bcrypt', () => ({
  hash: jest.fn(async () => 'hashed-password'),
}))

import { UnauthorizedException } from '@nestjs/common'
import * as bcrypt from 'bcrypt'
import { ResetPasswordService } from './reset-password.service'

describe('ResetPasswordService.resetPassword', () => {
  const tx: any = {
    passwordResetToken: {
      updateMany: jest.fn(),
      findUnique: jest.fn(),
    },
    user: { update: jest.fn() },
    refreshToken: { updateMany: jest.fn() },
    quickPinDevice: { updateMany: jest.fn() },
  }
  const prisma: any = {
    passwordResetToken: { findUnique: jest.fn() },
    $transaction: jest.fn((callback: (client: any) => unknown) => callback(tx)),
  }
  let service: ResetPasswordService

  beforeEach(() => {
    jest.resetAllMocks()
    ;(bcrypt.hash as jest.Mock).mockResolvedValue('hashed-password')
    prisma.$transaction.mockImplementation((callback: (client: any) => unknown) => callback(tx))
    service = new ResetPasswordService(prisma)
    prisma.passwordResetToken.findUnique.mockResolvedValue({
      id: 'tok-1',
      userId: 'user-1',
      usedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
    })
  })

  it('consumes token atomically and rejects without modifying password or revoking sessions on concurrent replay', async () => {
    tx.passwordResetToken.updateMany.mockResolvedValue({ count: 0 })
    tx.passwordResetToken.findUnique.mockResolvedValue({
      usedAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
    })

    await expect(
      service.resetPassword({ token: 'raw-token', password: 'NewPassword123!' } as any),
    ).rejects.toBeInstanceOf(UnauthorizedException)

    expect(tx.user.update).not.toHaveBeenCalled()
    expect(tx.refreshToken.updateMany).not.toHaveBeenCalled()
    expect(tx.quickPinDevice.updateMany).not.toHaveBeenCalled()
  })

  it('updates password and revokes sessions only after atomic token consumption succeeds', async () => {
    tx.passwordResetToken.updateMany.mockResolvedValue({ count: 1 })

    const res = await service.resetPassword({ token: 'raw-token', password: 'NewPassword123!' } as any)

    expect(res).toEqual({ message: 'Contraseña actualizada correctamente' })
    expect(tx.passwordResetToken.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'tok-1',
        usedAt: null,
        expiresAt: { gt: expect.any(Date) },
      },
      data: { usedAt: expect.any(Date) },
    })
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: { password: 'hashed-password' },
    })
    expect(tx.refreshToken.updateMany).toHaveBeenCalled()
    expect(tx.quickPinDevice.updateMany).toHaveBeenCalled()
  })
})
