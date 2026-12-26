import { Inject, Injectable, Optional } from '@nestjs/common';
import type { AuthenticatedUser } from '../../modules/auth/strategies/jwt.strategy';

interface CacheEntry {
  user: AuthenticatedUser;
  expiresAt: number;
}

const DEFAULT_TTL_MS = 15_000;
const MAX_CACHE_ENTRIES = 5_000;
export const AUTH_SESSION_CACHE_TTL_MS_TOKEN = 'AUTH_SESSION_CACHE_TTL_MS_TOKEN';

@Injectable()
export class AuthSessionCacheService {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly ttlMs: number;

  constructor(
    @Optional() @Inject(AUTH_SESSION_CACHE_TTL_MS_TOKEN) ttlMs?: number,
  ) {
    if (typeof ttlMs === 'number' && Number.isFinite(ttlMs) && ttlMs >= 0) {
      this.ttlMs = ttlMs;
    } else {
      const parsed = Number(process.env.AUTH_SESSION_CACHE_TTL_MS);
      this.ttlMs =
        Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_TTL_MS;
    }
  }

  private buildKey(userId: string, sessionId: string): string {
    return `${userId}:${sessionId}`;
  }

  get(userId: string, sessionId: string): AuthenticatedUser | null {
    if (this.ttlMs === 0) return null;
    const key = this.buildKey(userId, sessionId);
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.entries.delete(key);
      return null;
    }
    return { ...entry.user };
  }

  set(userId: string, sessionId: string, user: AuthenticatedUser): void {
    if (this.ttlMs === 0) return;
    const key = this.buildKey(userId, sessionId);
    if (!this.entries.has(key) && this.entries.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }
    this.entries.set(key, {
      user: { ...user },
      expiresAt: Date.now() + this.ttlMs,
    });
  }

  invalidateSession(userId: string, sessionId: string): void {
    this.entries.delete(this.buildKey(userId, sessionId));
  }

  invalidateUser(userId: string): void {
    const prefix = `${userId}:`;
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) {
        this.entries.delete(key);
      }
    }
  }

  clear(): void {
    this.entries.clear();
  }
}
