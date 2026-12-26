import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'

const DAY_MS = 24 * 60 * 60 * 1000
const MINUTE_MS = 60 * 1000

export interface TokenCleanupCounts {
  idempotencyRecords: number
  refreshTokens: number
  quickPinDevices: number
  passwordResetTokens: number
  emailVerificationTokens: number
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback
  const parsed = Number(raw)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback
}

function parseNonNegativeInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === '') return fallback
  const parsed = Number(raw)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback
}

@Injectable()
export class TokenCleanupService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TokenCleanupService.name)
  private timer: NodeJS.Timeout | null = null

  constructor(private readonly prisma: PrismaService) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test' || process.env.EXPORT_SWAGGER === 'true') {
      return
    }

    const intervalMinutes = parseNonNegativeInt(
      process.env.TOKEN_CLEANUP_INTERVAL_MINUTES,
      360,
    )
    if (intervalMinutes === 0) return

    this.timer = setInterval(() => {
      void this.pruneSafely()
    }, intervalMinutes * MINUTE_MS)
    this.timer.unref()
  }

  onModuleDestroy() {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  private async pruneSafely() {
    try {
      await this.pruneExpiredRecords()
    } catch (error) {
      this.logger.error(
        JSON.stringify({
          event: 'token_cleanup.failed',
          errorType: error instanceof Error ? error.name : 'UnknownError',
        }),
      )
    }
  }

  async pruneExpiredRecords(now = new Date()): Promise<TokenCleanupCounts> {
    const idempotencyTtlDays = parsePositiveInt(process.env.IDEMPOTENCY_TTL_DAYS, 7)
    const revokedRetentionDays = parsePositiveInt(process.env.REVOKED_TOKEN_RETENTION_DAYS, 7)

    const idempotencyCutoff = new Date(now.getTime() - idempotencyTtlDays * DAY_MS)
    const revokedCutoff = new Date(now.getTime() - revokedRetentionDays * DAY_MS)
    const usedOneTimeCutoff = new Date(now.getTime() - DAY_MS)

    const [
      idempotencyRecords,
      refreshTokens,
      quickPinDevices,
      passwordResetTokens,
      emailVerificationTokens,
    ] = await Promise.all([
      this.prisma.idempotencyRecord.deleteMany({
        where: { createdAt: { lt: idempotencyCutoff } },
      }),
      this.prisma.refreshToken.deleteMany({
        where: {
          OR: [
            { expiresAt: { lt: now } },
            { revokedAt: { lt: revokedCutoff } },
          ],
        },
      }),
      this.prisma.quickPinDevice.deleteMany({
        where: {
          OR: [
            { expiresAt: { lt: now } },
            { revokedAt: { lt: revokedCutoff } },
          ],
        },
      }),
      this.prisma.passwordResetToken.deleteMany({
        where: {
          OR: [
            { expiresAt: { lt: now } },
            { usedAt: { lt: usedOneTimeCutoff } },
          ],
        },
      }),
      this.prisma.emailVerificationToken.deleteMany({
        where: {
          OR: [
            { expiresAt: { lt: now } },
            { usedAt: { lt: usedOneTimeCutoff } },
          ],
        },
      }),
    ])

    const counts: TokenCleanupCounts = {
      idempotencyRecords: idempotencyRecords.count,
      refreshTokens: refreshTokens.count,
      quickPinDevices: quickPinDevices.count,
      passwordResetTokens: passwordResetTokens.count,
      emailVerificationTokens: emailVerificationTokens.count,
    }

    const total =
      counts.idempotencyRecords +
      counts.refreshTokens +
      counts.quickPinDevices +
      counts.passwordResetTokens +
      counts.emailVerificationTokens

    if (total > 0) {
      this.logger.log(JSON.stringify({ event: 'token_cleanup.completed', total, ...counts }))
    }

    return counts
  }
}
