jest.mock('../../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { ForgotPasswordService } from './forgot-password.service';

describe('ForgotPasswordService', () => {
  const prisma: any = {
    passwordResetToken: {
      findFirst: jest.fn(),
      deleteMany: jest.fn(),
      create: jest.fn(),
    },
  };
  const userService = { findByEmail: jest.fn() };
  const mailService = { sendPasswordReset: jest.fn() };
  const service = new ForgotPasswordService(userService as any, prisma, mailService as any);

  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('returns generic message without sending email when user does not exist', async () => {
    userService.findByEmail.mockResolvedValue(null);

    const res = await service.forgotPassword('missing@example.com');

    expect(res).toEqual({ message: 'Si el correo existe recibirás instrucciones' });
    expect(mailService.sendPasswordReset).not.toHaveBeenCalled();
    expect(prisma.passwordResetToken.create).not.toHaveBeenCalled();
  });

  it('does not resend when an active reset token already exists', async () => {
    userService.findByEmail.mockResolvedValue({ id: 'u1', email: 'u1@example.com' });
    prisma.passwordResetToken.findFirst.mockResolvedValue({ id: 'tok-active' });

    const res = await service.forgotPassword('u1@example.com');

    expect(res).toEqual({ message: 'Si el correo existe recibirás instrucciones' });
    expect(mailService.sendPasswordReset).not.toHaveBeenCalled();
  });

  it('cleans stale tokens, stores hashed token, and sends reset email', async () => {
    userService.findByEmail.mockResolvedValue({
      id: 'u1',
      email: 'u1@example.com',
      tenant: { name: 'Elytech' },
    });
    prisma.passwordResetToken.findFirst.mockResolvedValue(null);
    prisma.passwordResetToken.deleteMany.mockResolvedValue({ count: 1 });
    prisma.passwordResetToken.create.mockResolvedValue({ id: 'tok-new' });

    const res = await service.forgotPassword('u1@example.com');

    expect(res).toEqual({ message: 'Si el correo existe recibirás instrucciones' });
    expect(prisma.passwordResetToken.deleteMany).toHaveBeenCalledTimes(2);
    expect(prisma.passwordResetToken.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'u1',
        tokenHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        expiresAt: expect.any(Date),
      }),
    });
    expect(mailService.sendPasswordReset).toHaveBeenCalledWith(
      'u1@example.com',
      expect.any(String),
      'Elytech',
    );
  });
});
