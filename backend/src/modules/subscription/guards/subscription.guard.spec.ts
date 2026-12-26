jest.mock('../../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('../subscription.service', () => ({
  SubscriptionService: class SubscriptionService {},
}));

import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { SubscriptionGuard } from './subscription.guard';
import { UserRole } from '../../../generated/prisma/enums';

function makeContext(user?: Record<string, unknown>) {
  return {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => ({ user }),
    }),
  } as any;
}

describe('SubscriptionGuard', () => {
  const originalEnforce = process.env.POSENGINE_ENFORCE_SUBSCRIPTIONS;
  const originalDesktop = process.env.POSENGINE_DESKTOP_INSTALLATION;

  let reflector: { getAllAndOverride: jest.Mock };
  let subscriptionService: { getByTenant: jest.Mock };
  let guard: SubscriptionGuard;

  beforeEach(() => {
    delete process.env.POSENGINE_ENFORCE_SUBSCRIPTIONS;
    delete process.env.POSENGINE_DESKTOP_INSTALLATION;
    reflector = { getAllAndOverride: jest.fn().mockReturnValue(false) };
    subscriptionService = { getByTenant: jest.fn() };
    guard = new SubscriptionGuard(
      reflector as unknown as Reflector,
      subscriptionService as any,
    );
  });

  afterEach(() => {
    if (originalEnforce === undefined) delete process.env.POSENGINE_ENFORCE_SUBSCRIPTIONS;
    else process.env.POSENGINE_ENFORCE_SUBSCRIPTIONS = originalEnforce;
    if (originalDesktop === undefined) delete process.env.POSENGINE_DESKTOP_INSTALLATION;
    else process.env.POSENGINE_DESKTOP_INSTALLATION = originalDesktop;
  });

  it('bypasses enforcement by default or in desktop installations', async () => {
    await expect(guard.canActivate(makeContext({ tenantId: 't1', role: UserRole.ADMIN }))).resolves.toBe(true);
    expect(subscriptionService.getByTenant).not.toHaveBeenCalled();

    process.env.POSENGINE_ENFORCE_SUBSCRIPTIONS = 'true';
    process.env.POSENGINE_DESKTOP_INSTALLATION = '1';
    await expect(guard.canActivate(makeContext({ tenantId: 't1', role: UserRole.ADMIN }))).resolves.toBe(true);
    expect(subscriptionService.getByTenant).not.toHaveBeenCalled();
  });

  it('enforces active non-expired subscriptions in SaaS mode while allowing SUPERADMIN', async () => {
    process.env.POSENGINE_ENFORCE_SUBSCRIPTIONS = 'true';

    await expect(guard.canActivate(makeContext({ tenantId: null, role: UserRole.SUPERADMIN }))).resolves.toBe(true);

    subscriptionService.getByTenant.mockResolvedValueOnce({
      status: 'ACTIVE',
      expiresAt: new Date(Date.now() + 60_000),
    });
    await expect(guard.canActivate(makeContext({ tenantId: 't1', role: UserRole.ADMIN }))).resolves.toBe(true);

    subscriptionService.getByTenant.mockResolvedValueOnce({
      status: 'CANCELLED',
      expiresAt: null,
    });
    await expect(guard.canActivate(makeContext({ tenantId: 't1', role: UserRole.ADMIN }))).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    subscriptionService.getByTenant.mockResolvedValueOnce({
      status: 'ACTIVE',
      expiresAt: new Date(Date.now() - 1_000),
    });
    await expect(guard.canActivate(makeContext({ tenantId: 't1', role: UserRole.ADMIN }))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});
