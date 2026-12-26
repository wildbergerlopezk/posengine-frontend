import { ForbiddenException } from '@nestjs/common';
import { extractCurrentUser, type AuthenticatedUser } from './current-user.decorator';

describe('extractCurrentUser', () => {
  const baseUser: AuthenticatedUser = {
    id: 'user-1',
    email: 'user@example.com',
    tenantId: 'tenant-1',
    role: 'ADMIN',
    name: 'Test',
    emailVerified: true,
    sessionId: 'session-1',
  };

  it('returns tenantId when present', () => {
    expect(extractCurrentUser('tenantId', baseUser)).toBe('tenant-1');
  });

  it('throws ForbiddenException when tenantId is missing or null', () => {
    expect(() =>
      extractCurrentUser('tenantId', { ...baseUser, tenantId: null }),
    ).toThrow(ForbiddenException);
    expect(() => extractCurrentUser('tenantId', undefined)).toThrow(ForbiddenException);
  });

  it('returns requested field or full user otherwise', () => {
    expect(extractCurrentUser('id', baseUser)).toBe('user-1');
    expect(extractCurrentUser(undefined, baseUser)).toEqual(baseUser);
  });
});
