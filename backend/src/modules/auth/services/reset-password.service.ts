import { Injectable, Optional, UnauthorizedException } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../../../prisma/prisma.service';
import { ResetPasswordDto } from '../dto/reset-password.dto';
import { hashToken } from '../utils/hash-token.util';
import { BCRYPT_SALT_ROUNDS } from '../constants/auth.constants';
import { AuthSessionCacheService } from '../../../common/auth/auth-session-cache.service';

@Injectable()
export class ResetPasswordService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly sessionCache?: AuthSessionCacheService,
  ) {}

  async resetPassword(dto: ResetPasswordDto) {
    const tokenHash = hashToken(dto.token);

    const resetToken = await this.prisma.passwordResetToken.findUnique({
      where: {
        tokenHash,
      },
    });

    if (!resetToken) {
      throw new UnauthorizedException('Token inválido');
    }

    if (resetToken.usedAt) {
      throw new UnauthorizedException('Token utilizado');
    }

    if (resetToken.expiresAt < new Date()) {
      throw new UnauthorizedException('Token expirado');
    }

    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_SALT_ROUNDS);

    await this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const consumed = await tx.passwordResetToken.updateMany({
        where: {
          id: resetToken.id,
          usedAt: null,
          expiresAt: { gt: now },
        },
        data: {
          usedAt: now,
        },
      });

      if (consumed.count !== 1) {
        const current = await tx.passwordResetToken.findUnique({
          where: { id: resetToken.id },
          select: { usedAt: true, expiresAt: true },
        });
        if (!current) {
          throw new UnauthorizedException('Token inválido');
        }
        if (current.usedAt) {
          throw new UnauthorizedException('Token utilizado');
        }
        throw new UnauthorizedException('Token expirado');
      }

      await tx.user.update({
        where: {
          id: resetToken.userId,
        },
        data: {
          password: passwordHash,
        },
      });
      await tx.refreshToken.updateMany({
        where: {
          userId: resetToken.userId,
          revokedAt: null,
        },
        data: {
          revokedAt: now,
        },
      });
      await tx.quickPinDevice.updateMany({
        where: { userId: resetToken.userId, revokedAt: null },
        data: { revokedAt: now },
      });
    });

    this.sessionCache?.invalidateUser(resetToken.userId);

    return {
      message: 'Contraseña actualizada correctamente',
    };
  }
}
