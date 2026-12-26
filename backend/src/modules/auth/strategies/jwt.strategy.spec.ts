import { UnauthorizedException } from '@nestjs/common';
jest.mock('../../../prisma/prisma.service', () => ({ PrismaService: class PrismaService {} }));
import { JwtStrategy } from './jwt.strategy';
import { AuthSessionCacheService } from '../../../common/auth/auth-session-cache.service';

describe('JwtStrategy session validation', () => {
  let prisma: any;
  let strategy: JwtStrategy;
  let sessionCache: AuthSessionCacheService;

  beforeEach(() => {
    prisma = { user: { findUnique: jest.fn() } };
    sessionCache = new AuthSessionCacheService(15_000);
    strategy = Object.create(JwtStrategy.prototype);
    (strategy as any).prisma = prisma;
    (strategy as any).sessionCache = sessionCache;
  });

  it('rejects access tokens that do not identify an issued session', async () => {
    await expect(strategy.validate({ sub: 'user-1', email: 'u@example.test', tenantId: 't1' } as any))
      .rejects.toThrow(UnauthorizedException);
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it('rejects access tokens whose refresh session was revoked at logout', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1', email: 'u@example.test', tenantId: 't1', role: 'ADMIN',
      active: true, name: 'User', emailVerified: true, refreshTokens: [],
    });
    await expect(strategy.validate({
      sub: 'user-1', email: 'u@example.test', tenantId: 't1', sid: 'revoked-session-hash',
    })).rejects.toThrow(UnauthorizedException);
    expect(prisma.user.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'user-1' },
      select: expect.objectContaining({
        refreshTokens: {
          where: { tokenHash: 'revoked-session-hash', revokedAt: null, expiresAt: { gt: expect.any(Date) } },
          select: { id: true },
        },
      }),
    }));
  });

  it('accepts a token tied to an active refresh session, caches it, and respects invalidation', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1', email: 'u@example.test', tenantId: 't1', role: 'ADMIN',
      active: true, name: 'User', emailVerified: true, refreshTokens: [{ id: 'refresh-1' }],
    });
    const payload = {
      sub: 'user-1', email: 'u@example.test', tenantId: 't1', sid: 'active-session-hash',
    };

    await expect(strategy.validate(payload)).resolves.toMatchObject({ id: 'user-1', tenantId: 't1', role: 'ADMIN' });
    await expect(strategy.validate(payload)).resolves.toMatchObject({ id: 'user-1', tenantId: 't1', role: 'ADMIN' });
    expect(prisma.user.findUnique).toHaveBeenCalledTimes(1);

    sessionCache.invalidateSession('user-1', 'active-session-hash');
    await expect(strategy.validate(payload)).resolves.toMatchObject({ id: 'user-1', tenantId: 't1', role: 'ADMIN' });
    expect(prisma.user.findUnique).toHaveBeenCalledTimes(2);
  });
});
