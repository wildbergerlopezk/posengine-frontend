import { AuthSessionCacheService } from './auth-session-cache.service';
import { UserRole } from '../../generated/prisma/enums';

describe('AuthSessionCacheService', () => {
  const sampleUser = {
    id: 'user-1',
    email: 'admin@example.com',
    tenantId: 'tenant-1',
    role: UserRole.ADMIN,
    name: 'Admin',
    emailVerified: true,
    sessionId: 'sid-1',
  };

  afterEach(() => jest.useRealTimers());

  it('caches and returns authenticated users until TTL expires', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-26T12:00:00Z'));
    const cache = new AuthSessionCacheService(5_000);

    cache.set('user-1', 'sid-1', sampleUser);
    expect(cache.get('user-1', 'sid-1')).toEqual(sampleUser);

    jest.advanceTimersByTime(4_999);
    expect(cache.get('user-1', 'sid-1')).toEqual(sampleUser);

    jest.advanceTimersByTime(2);
    expect(cache.get('user-1', 'sid-1')).toBeNull();
  });

  it('supports single-session and full-user invalidation', () => {
    const cache = new AuthSessionCacheService(15_000);
    cache.set('user-1', 'sid-1', sampleUser);
    cache.set('user-1', 'sid-2', { ...sampleUser, sessionId: 'sid-2' });
    cache.set('user-2', 'sid-3', { ...sampleUser, id: 'user-2', sessionId: 'sid-3' });

    cache.invalidateSession('user-1', 'sid-1');
    expect(cache.get('user-1', 'sid-1')).toBeNull();
    expect(cache.get('user-1', 'sid-2')).not.toBeNull();

    cache.invalidateUser('user-1');
    expect(cache.get('user-1', 'sid-2')).toBeNull();
    expect(cache.get('user-2', 'sid-3')).not.toBeNull();
  });

  it('disables caching when TTL is 0', () => {
    const cache = new AuthSessionCacheService(0);
    cache.set('user-1', 'sid-1', sampleUser);
    expect(cache.get('user-1', 'sid-1')).toBeNull();
  });
});
