import { Injectable, Optional, UnauthorizedException } from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../../../prisma/prisma.service';
import { TokenService } from './token.service';
import { RefreshTokenDto } from '../dto/refresh-token.dto';
import { hashToken } from '../utils/hash-token.util';
import { REFRESH_TOKEN_BYTES } from '../constants/auth.constants';
import { AuthSessionCacheService } from '../../../common/auth/auth-session-cache.service';

@Injectable()
export class RefreshTokenService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokenService: TokenService,
    @Optional() private readonly sessionCache?: AuthSessionCacheService,
  ) {}

  async refresh(dto: RefreshTokenDto) {
    if (!dto.refreshToken) {
      throw new UnauthorizedException('Refresh token requerido');
    }
    const tokenHash = hashToken(dto.refreshToken);
    const observed = await this.prisma.refreshToken.findUnique({ where: { tokenHash } });
    if (!observed) throw new UnauthorizedException('Refresh token inválido');

    const rawRefreshToken = crypto.randomBytes(REFRESH_TOKEN_BYTES).toString('hex');
    const newTokenHash = hashToken(rawRefreshToken);

    const issued = await this.prisma.$transaction(async (tx) => {
      // Serialize refresh and logout for this account. The token is re-read after
      // acquiring the lock so a request that waited cannot use a stale snapshot.
      await tx.$queryRaw`SELECT "id" FROM "users" WHERE "id" = ${observed.userId} FOR UPDATE`;
      const now = new Date();
      const stored = await tx.refreshToken.findUnique({ where: { tokenHash } });
      if (!stored) {
        return { status: 'invalid' as const };
      }

      if (stored.revokedAt) {
        // Replay of an already-rotated token: revoke every active descendant in this chain
        // and return (rather than throwing) so the transaction commits the revocation.
        if (stored.replacedBy) {
          const sessionTokens = await tx.refreshToken.findMany({
            where: { userId: stored.userId },
            select: { id: true, tokenHash: true, replacedBy: true, revokedAt: true },
          });
          const tokenByHash = new Map(sessionTokens.map((token) => [token.tokenHash, token]));
          const visited = new Set<string>([tokenHash]);
          const descendantIds: string[] = [];
          let currentHash: string | null = stored.replacedBy;

          while (currentHash && !visited.has(currentHash)) {
            visited.add(currentHash);
            const current = tokenByHash.get(currentHash);
            if (!current) break;
            if (current.revokedAt === null) {
              descendantIds.push(current.id);
            }
            currentHash = current.replacedBy;
          }

          if (descendantIds.length > 0) {
            await tx.refreshToken.updateMany({
              where: { id: { in: descendantIds }, userId: stored.userId, revokedAt: null },
              data: { revokedAt: now },
            });
          }
        }
        return { status: 'invalid' as const };
      }

      if (stored.expiresAt <= now) {
        return { status: 'invalid' as const };
      }

      const currentUser = await tx.user.findUnique({ where: { id: stored.userId } });
      if (!currentUser || !currentUser.active) throw new UnauthorizedException('Cuenta inválida');

      const claim = await tx.refreshToken.updateMany({
        where: {
          id: stored.id,
          userId: stored.userId,
          tokenHash,
          revokedAt: null,
          expiresAt: { gt: now },
        },
        data: { revokedAt: now, replacedBy: newTokenHash },
      });
      if (claim.count !== 1) throw new UnauthorizedException('Refresh token inválido o expirado');

      await tx.refreshToken.create({
        data: {
          userId: currentUser.id,
          tokenHash: newTokenHash,
          expiresAt: stored.expiresAt,
        },
      });
      return {
        status: 'ok' as const,
        accessToken: this.tokenService.signAccessToken(currentUser, rawRefreshToken),
      };
    });

    if (issued.status !== 'ok') {
      this.sessionCache?.invalidateUser(observed.userId);
      throw new UnauthorizedException('Refresh token inválido o expirado');
    }

    this.sessionCache?.invalidateSession(observed.userId, tokenHash);

    return {
      accessToken: issued.accessToken,
      refreshToken: rawRefreshToken,
    };
  }
}
