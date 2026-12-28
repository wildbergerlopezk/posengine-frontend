import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'
import { OpenCashSessionDto } from './dto/open-cash-session.dto'
import { CloseCashSessionDto } from './dto/close-cash-session.dto'
import { CashSessionFilterDto } from './dto/cash-session-filter.dto'
import { CreateCashMovementDto } from './dto/create-cash-movement.dto'
import { ClassifyCashPaymentDto } from './dto/classify-cash-payment.dto'
import { CashSessionStatus } from '../../generated/prisma/enums'
import { buildBusinessDateRange, getBusinessMonthRange } from '../dashboard/services/business-time'
import { CashSessionTotalsService } from './cash-session-totals.service'
import { CashReconciliationService } from './cash-reconciliation.service'

@Injectable()
export class CashSessionService {
  private readonly totalsService: CashSessionTotalsService
  private readonly reconciliationService: CashReconciliationService

  constructor(
    private readonly prisma: PrismaService,
    @Optional() totalsService?: CashSessionTotalsService,
    @Optional() reconciliationService?: CashReconciliationService,
  ) {
    this.totalsService = totalsService ?? new CashSessionTotalsService(prisma)
    this.reconciliationService = reconciliationService ?? new CashReconciliationService(prisma)
  }

  // ── Open ────────────────────────────────────────────────────────────────────
  async open(tenantId: string, userId: string, dto: OpenCashSessionDto) {
    const session = await this.prisma.$transaction(async (tx) => {
      // Serialize concurrent opens per tenant without adding a schema constraint.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(1, hashtext(${tenantId}))::text AS locked`
      const existingOpen = await tx.cashSession.findFirst({
        where: { tenantId, status: CashSessionStatus.OPEN },
      })

      if (existingOpen) {
        throw new ConflictException(
          'Ya hay una caja abierta. Cerrála antes de abrir una nueva.',
        )
      }

      return tx.cashSession.create({
        data: {
          tenantId,
          openedBy: userId,
          openingAmount: dto.openingAmount,
          status: CashSessionStatus.OPEN,
        },
      })
    })

    // Return the same calculated fields as GET /current so the client can render
    // the opening balance immediately without treating missing totals as pending.
    const totals = await this.calculateTotals(tenantId, session.id)
    return { ...session, ...totals }
  }

  // ── Current ─────────────────────────────────────────────────────────────────
  async getCurrent(tenantId: string) {
    const session = await this.prisma.cashSession.findFirst({
      where: { tenantId, status: CashSessionStatus.OPEN },
    })

    if (!session) {
      return { session: null }
    }

    const totals = await this.calculateTotals(tenantId, session.id)

    return {
      session: { ...session, ...totals },
    }
  }

  async getCurrentSummary(tenantId: string) {
    const sessions = await this.prisma.cashSession.findMany({
      where: { tenantId, status: CashSessionStatus.OPEN },
      take: 2,
      select: { id: true },
    })
    if (sessions.length > 1) {
      throw new ConflictException('Hay más de una caja abierta; no se puede resumir con seguridad.')
    }
    if (!sessions[0]) return { session: null }

    const totals = await this.calculateTotals(tenantId, sessions[0].id, this.prisma, false)
    return {
      session: {
        id: sessions[0].id,
        status: CashSessionStatus.OPEN,
        expectedCashAmount: totals.expectedCashAmount,
        cashReconciliationRequired: totals.cashReconciliationRequired,
      },
    }
  }

  // ── Reconciliation (delegated to CashReconciliationService) ─────────────────
  getReconciliationItems(tenantId: string, page = 1, limit = 100) {
    return this.reconciliationService.getReconciliationItems(tenantId, page, limit)
  }

  classifyPayment(
    tenantId: string,
    actorId: string,
    type: string,
    paymentId: string,
    dto: ClassifyCashPaymentDto,
  ) {
    return this.reconciliationService.classifyPayment(tenantId, actorId, type, paymentId, dto)
  }

  // ── Close ───────────────────────────────────────────────────────────────────
  async close(tenantId: string, sessionId: string, dto: CloseCashSessionDto) {
    if (!Number.isFinite(dto.closingAmount) || dto.closingAmount < 0) {
      throw new BadRequestException('El monto contado al cerrar la caja no puede ser negativo.')
    }

    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.cashSession.updateMany({
        where: { id: sessionId, tenantId, status: CashSessionStatus.OPEN },
        data: { totalSales: { increment: 0 } },
      })
      if (locked.count !== 1) {
        throw new NotFoundException('No se encontró una sesión de caja abierta con ese id.')
      }

      const session = await tx.cashSession.findFirst({ where: { id: sessionId, tenantId } })
      if (!session) {
        throw new NotFoundException(`Sesión de caja "${sessionId}" no encontrada`)
      }

      const totals = await this.calculateTotals(tenantId, sessionId, tx)
      if (totals.expectedCashAmount === null) {
        throw new ConflictException(
          'No se puede cerrar la caja: hay pagos cuyo medio de cobro o pago no está clasificado. Conciliá esos registros antes del cierre.',
        )
      }

      const expectedAmount = totals.expectedCashAmount
      return tx.cashSession.update({
        where: { id: sessionId },
        data: {
          status: CashSessionStatus.CLOSED,
          closedAt: new Date(),
          closingAmount: dto.closingAmount,
          expectedAmount,
          totalSales: totals.totalSales,
          totalPurchases: totals.totalPurchases,
          difference: dto.closingAmount - expectedAmount,
        },
      })
    })
  }

  // ── Manual Movements ────────────────────────────────────────────────────────
  async addMovement(tenantId: string, dto: CreateCashMovementDto) {
    return this.prisma.$transaction(async (tx) => {
      const activeSession = await tx.cashSession.findFirst({
        where: { tenantId, status: CashSessionStatus.OPEN },
      })
      if (!activeSession) {
        throw new BadRequestException('No hay una sesión de caja activa para registrar movimientos.')
      }

      const locked = await tx.cashSession.updateMany({
        where: { id: activeSession.id, tenantId, status: CashSessionStatus.OPEN },
        data: { totalSales: { increment: 0 } },
      })
      if (locked.count !== 1) {
        throw new ConflictException('La sesión de caja se cerró antes de registrar el movimiento.')
      }

      return tx.cashMovement.create({
        data: {
          tenantId,
          cashSessionId: activeSession.id,
          amount: dto.amount,
          type: dto.type,
          description: dto.description,
        },
      })
    })
  }

  // ── Arqueo/Closing Report ──────────────────────────────────────────────────
  async getReport(tenantId: string, id: string) {
    const session = await this.prisma.cashSession.findFirst({
      where: { id, tenantId },
    })
    if (!session) {
      throw new NotFoundException(`Sesión de caja "${id}" no encontrada`)
    }
    const totals = await this.calculateTotals(tenantId, id)

    const user = await this.prisma.user.findUnique({
      where: { id: session.openedBy },
      select: { name: true },
    })

    return {
      session: {
        ...session,
        openedByName: user?.name || 'Usuario desconocido',
      },
      totals,
    }
  }

  // ── FindAll ─────────────────────────────────────────────────────────────────
  async findAll(tenantId: string, filters: CashSessionFilterDto) {
    const { status, dateFrom, dateTo, page = 1, limit = 20 } = filters
    const skip = (page - 1) * limit

    const where: any = { tenantId }
    if (status) where.status = status
    const openedAtRange = buildBusinessDateRange(dateFrom, dateTo)
    if (openedAtRange) where.openedAt = openedAtRange

    const [items, total] = await Promise.all([
      this.prisma.cashSession.findMany({
        where,
        skip,
        take: limit,
        orderBy: { openedAt: 'desc' },
      }),
      this.prisma.cashSession.count({ where }),
    ])

    return { items, total, page, limit }
  }

  // ── GetHistory ─────────────────────────────────────────────────────────────
  async getHistory(tenantId: string, year: number, month: number) {
    const openedAt = getBusinessMonthRange(year, month)

    return this.prisma.cashSession.findMany({
      where: {
        tenantId,
        openedAt,
      },
      orderBy: { openedAt: 'desc' },
    })
  }

  // ── FindOne ─────────────────────────────────────────────────────────────────
  async findOne(tenantId: string, id: string) {
    const session = await this.prisma.cashSession.findFirst({
      where: { id, tenantId },
    })
    if (!session) {
      throw new NotFoundException(`Sesión de caja "${id}" no encontrada`)
    }
    const totals = await this.calculateTotals(tenantId, id)
    return { ...session, ...totals }
  }

  private calculateTotals(
    tenantId: string,
    sessionId: string,
    db: any = this.prisma,
    includeMovements = true,
  ) {
    return this.totalsService.calculateTotals(tenantId, sessionId, db, includeMovements)
  }
}
