import { Injectable, Optional, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../prisma/prisma.service';
import { UserRole } from '../../../generated/prisma/enums';
import { AuthSessionCacheService } from '../../../common/auth/auth-session-cache.service';
import { setRequestContextUser } from '../../../common/request-context/request-context';

export interface JwtPayload {
  sub: string;
  email: string;
  tenantId: string;
  sid: string;
}

export interface AuthenticatedUser {
  id: string;
  email: string;
  tenantId: string | null;
  role: UserRole;
  name: string;
  emailVerified: boolean;
  sessionId: string;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    @Optional() private readonly sessionCache?: AuthSessionCacheService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.getOrThrow<string>('JWT_SECRET'),
    });
  }

  async validate(payload: JwtPayload): Promise<AuthenticatedUser> {
    if (!payload.sid) throw new UnauthorizedException('Sesión inválida');

    const cached = this.sessionCache?.get(payload.sub, payload.sid);
    if (cached) {
      setRequestContextUser(cached.tenantId, cached.id);
      return cached;
    }

    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        email: true,
        tenantId: true,
        role: true,
        active: true,
        name: true,
        emailVerified: true,
        refreshTokens: {
          where: { tokenHash: payload.sid, revokedAt: null, expiresAt: { gt: new Date() } },
          select: { id: true },
        },
      },
    });

    if (!user) throw new UnauthorizedException('Credenciales inválidas');
    if (!user.active) throw new UnauthorizedException('Cuenta inactiva');
    if (user.refreshTokens.length !== 1) throw new UnauthorizedException('Sesión revocada');

    const authenticatedUser: AuthenticatedUser = {
      id: user.id,
      email: user.email,
      tenantId: user.tenantId,
      role: user.role,
      name: user.name,
      emailVerified: user.emailVerified,
      sessionId: payload.sid,
    };

    this.sessionCache?.set(user.id, payload.sid, authenticatedUser);
    setRequestContextUser(authenticatedUser.tenantId, authenticatedUser.id);
    return authenticatedUser;
  }
}
