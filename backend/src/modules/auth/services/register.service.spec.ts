jest.mock('../../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('bcrypt', () => ({
  hash: jest.fn(),
}));
jest.mock('./email-verification.service', () => ({
  EmailVerificationService: class EmailVerificationService {},
}));

import { ConflictException } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { RegisterService } from './register.service';

describe('RegisterService', () => {
  const tx: any = {
    plan: { upsert: jest.fn() },
    tenant: { create: jest.fn() },
    user: { create: jest.fn() },
  };
  const prisma: any = {
    tenant: { findUnique: jest.fn() },
    $transaction: jest.fn((callback: (client: any) => unknown) => callback(tx)),
  };
  const userService = { findByEmail: jest.fn() };
  const tokenService = {
    issueRefreshToken: jest.fn(),
    signAccessToken: jest.fn(),
  };
  const emailVerificationService = { sendVerificationEmail: jest.fn() };
  const service = new RegisterService(
    userService as any,
    prisma,
    tokenService as any,
    emailVerificationService as any,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    (bcrypt.hash as jest.Mock).mockResolvedValue('hashed-pw');
    prisma.$transaction.mockImplementation((callback: (client: any) => unknown) => callback(tx));
  });

  it('rejects registration when email is already taken', async () => {
    userService.findByEmail.mockResolvedValue({ id: 'existing' });

    await expect(
      service.register({
        name: 'Alice',
        email: 'alice@example.com',
        password: 'Password123!',
        tenantName: 'Mi Tienda',
      } as any),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('upserts free plan, deduplicates slug, sends verification email, and issues tokens', async () => {
    userService.findByEmail.mockResolvedValue(null);
    prisma.tenant.findUnique
      .mockResolvedValueOnce({ id: 't-old' })
      .mockResolvedValueOnce(null);
    tx.plan.upsert.mockResolvedValue({ id: 'plan-free', slug: 'free' });
    tx.tenant.create.mockImplementation(async ({ data }: any) => ({ id: 't-new', ...data }));
    tx.user.create.mockImplementation(async ({ data }: any) => ({
      id: 'u-new',
      role: 'ADMIN',
      ...data,
    }));
    tokenService.issueRefreshToken.mockResolvedValue('refresh-tok');
    tokenService.signAccessToken.mockReturnValue('access-tok');

    const result = await service.register({
      name: 'Bob',
      email: 'BOB@Example.com',
      password: 'Password123!',
      tenantName: 'Mi Tienda',
    } as any);

    expect(tx.plan.upsert).toHaveBeenCalledWith({
      where: { slug: 'free' },
      update: {},
      create: { name: 'Free Plan', slug: 'free', price: 0 },
    });
    expect(tx.tenant.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ slug: 'mi-tienda-1' }),
      }),
    );
    expect(emailVerificationService.sendVerificationEmail).toHaveBeenCalledWith('u-new');
    expect(result).toMatchObject({
      accessToken: 'access-tok',
      refreshToken: 'refresh-tok',
      user: expect.objectContaining({
        id: 'u-new',
        email: 'bob@example.com',
        tenantId: 't-new',
      }),
    });
  });

  it('retries tenant creation when concurrent registration causes P2002 on slug', async () => {
    userService.findByEmail.mockResolvedValue(null);
    prisma.tenant.findUnique.mockResolvedValue(null);
    tx.plan.upsert.mockResolvedValue({ id: 'plan-free', slug: 'free' });
    const slugConflict = Object.assign(new Error('Unique constraint failed'), {
      code: 'P2002',
      meta: { target: ['slug'] },
    });
    tx.tenant.create
      .mockRejectedValueOnce(slugConflict)
      .mockImplementationOnce(async ({ data }: any) => ({ id: 't-retry', ...data }));
    tx.user.create.mockImplementation(async ({ data }: any) => ({
      id: 'u-retry',
      role: 'ADMIN',
      ...data,
    }));
    tokenService.issueRefreshToken.mockResolvedValue('refresh-tok');
    tokenService.signAccessToken.mockReturnValue('access-tok');

    const result = await service.register({
      name: 'Carla',
      email: 'carla@example.com',
      password: 'Password123!',
      tenantName: 'Mi Tienda',
    } as any);

    expect(tx.tenant.create).toHaveBeenCalledTimes(2);
    expect(tx.tenant.create).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        data: expect.objectContaining({ slug: 'mi-tienda-1' }),
      }),
    );
    expect(result.user.tenantId).toBe('t-retry');
  });

  it('converts concurrent P2002 on email into ConflictException', async () => {
    userService.findByEmail.mockResolvedValue(null);
    prisma.tenant.findUnique.mockResolvedValue(null);
    tx.plan.upsert.mockResolvedValue({ id: 'plan-free', slug: 'free' });
    tx.tenant.create.mockResolvedValue({ id: 't-1', name: 'Tienda', slug: 'tienda' });
    tx.user.create.mockRejectedValueOnce(
      Object.assign(new Error('Unique constraint failed'), {
        code: 'P2002',
        meta: { target: ['email'] },
      }),
    );

    await expect(
      service.register({
        name: 'Dup',
        email: 'dup@example.com',
        password: 'Password123!',
        tenantName: 'Tienda',
      } as any),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
