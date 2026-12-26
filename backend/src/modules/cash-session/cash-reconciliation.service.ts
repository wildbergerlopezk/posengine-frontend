import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'
import { ClassifyCashPaymentDto } from './dto/classify-cash-payment.dto'
import { CashSessionStatus, PaymentMethod } from '../../generated/prisma/enums'

@Injectable()
export class CashReconciliationService {
  constructor(private readonly prisma: PrismaService) {}

  async getReconciliationItems(tenantId: string, page = 1, limit = 100) {
    const safePage = Math.max(1, page)
    const safeLimit = Math.min(200, Math.max(1, limit))
    const skip = (safePage - 1) * safeLimit

    const openSessions = await this.prisma.cashSession.findMany({
      where: { tenantId, status: CashSessionStatus.OPEN },
      take: 2,
      select: { id: true, openedAt: true, closedAt: true },
    })
    if (openSessions.length > 1) {
      throw new ConflictException('Hay más de una caja abierta; no se puede conciliar con seguridad.')
    }
    const session = openSessions[0]
    if (!session) throw new NotFoundException('No hay una caja abierta para conciliar.')

    const customerWhere = {
      tenantId,
      isVoided: false,
      paymentMethod: PaymentMethod.CREDIT,
      OR: [
        { cashSessionId: session.id },
        { cashSessionId: null, paymentDate: { gte: session.openedAt } },
      ],
    }
    const supplierWhere = {
      tenantId,
      OR: [
        { paymentMethod: null },
        { paymentMethod: { notIn: [PaymentMethod.CASH, PaymentMethod.TRANSFER] } },
      ],
      AND: [{
        OR: [
          { cashSessionId: session.id },
          { cashSessionId: null, paymentDate: { gte: session.openedAt } },
        ],
      }],
    }

    const [
      sessions,
      customerPayments,
      totalCustomers,
      supplierPayments,
      totalSuppliers,
    ] = await Promise.all([
      this.prisma.cashSession.findMany({
        where: {
          tenantId,
          OR: [
            { status: CashSessionStatus.OPEN },
            { closedAt: { gte: session.openedAt } },
            { openedAt: { gte: session.openedAt } },
          ],
        },
        select: { id: true, openedAt: true, closedAt: true, status: true },
      }),
      this.prisma.customerPayment.findMany({
        where: customerWhere,
        include: {
          customer: { select: { id: true, name: true } },
          sale: {
            select: {
              id: true,
              saleDate: true,
              total: true,
              internalReceipt: { select: { docNumber: true } },
            },
          },
        },
        orderBy: [{ paymentDate: 'asc' }, { id: 'asc' }],
        skip,
        take: safeLimit,
      }),
      this.prisma.customerPayment.count({ where: customerWhere }),
      this.prisma.purchaseDebtPayment.findMany({
        where: supplierWhere,
        include: {
          purchaseDebt: {
            include: {
              purchase: {
                select: {
                  id: true,
                  invoiceNumber: true,
                  supplier: { select: { id: true, name: true } },
                },
              },
            },
          },
        },
        orderBy: [{ paymentDate: 'asc' }, { id: 'asc' }],
        skip,
        take: safeLimit,
      }),
      this.prisma.purchaseDebtPayment.count({ where: supplierWhere }),
    ])

    const canBelongToSession = (paymentDate: Date, explicitSessionId: string | null) => {
      if (explicitSessionId) {
        return explicitSessionId === session.id
          ? { canClassify: true, reason: null }
          : { canClassify: false, reason: 'El pago está asociado a otra sesión de caja.' }
      }
      const candidates = sessions.filter((candidate) =>
        candidate.openedAt <= paymentDate &&
        (candidate.closedAt === null || paymentDate <= candidate.closedAt),
      )
      if (candidates.length !== 1) {
        return {
          canClassify: false,
          reason: candidates.length === 0
            ? 'No se pudo asociar el pago a una sesión de caja.'
            : 'La fecha coincide con más de una sesión; requiere revisión administrativa.',
        }
      }
      if (candidates[0].id !== session.id || candidates[0].status !== CashSessionStatus.OPEN) {
        return { canClassify: false, reason: 'El pago no pertenece a la sesión abierta actual.' }
      }
      return { canClassify: true, reason: null }
    }

    return {
      sessionId: session.id,
      customers: customerPayments.map((payment) => ({
        id: payment.id,
        type: 'CUSTOMER' as const,
        customer: payment.customer,
        date: payment.paymentDate,
        amount: payment.amount,
        reference: payment.sale
          ? payment.sale.internalReceipt
            ? `Comprobante CI-${String(payment.sale.internalReceipt.docNumber).padStart(7, '0')}`
            : `Venta ${payment.sale.id.slice(0, 8).toUpperCase()}`
          : 'Pago a cuenta',
        paymentMethod: payment.paymentMethod,
        ...canBelongToSession(payment.paymentDate, payment.cashSessionId),
      })),
      suppliers: supplierPayments.map((payment) => ({
        id: payment.id,
        type: 'SUPPLIER' as const,
        supplier: payment.purchaseDebt.purchase.supplier,
        date: payment.paymentDate,
        amount: payment.amount,
        reference: `Compra ${payment.purchaseDebt.purchase.invoiceNumber}`,
        paymentMethod: payment.paymentMethod,
        ...canBelongToSession(payment.paymentDate, payment.cashSessionId),
      })),
      pagination: {
        page: safePage,
        limit: safeLimit,
        totalCustomers,
        totalSuppliers,
      },
    }
  }

  async classifyPayment(
    tenantId: string,
    actorId: string,
    type: string,
    paymentId: string,
    dto: ClassifyCashPaymentDto,
  ) {
    if (type !== 'CUSTOMER' && type !== 'SUPPLIER') {
      throw new BadRequestException('Tipo de pago inválido.')
    }
    const paymentMethod = dto.paymentMethod
    if (type === 'SUPPLIER' && paymentMethod === PaymentMethod.CARD) {
      throw new BadRequestException('Los pagos a proveedores solo permiten CASH o TRANSFER.')
    }
    const reason = dto.reason.trim()
    if (reason.length < 3 || reason.length > 500) {
      throw new BadRequestException('El motivo debe tener entre 3 y 500 caracteres.')
    }

    return this.prisma.$transaction(async (tx) => {
      const openSessions = await tx.cashSession.findMany({
        where: { tenantId, status: CashSessionStatus.OPEN },
        take: 2,
        select: { id: true },
      })
      if (openSessions.length !== 1) {
        throw new ConflictException(openSessions.length > 1
          ? 'Hay más de una caja abierta; no se puede conciliar con seguridad.'
          : 'No hay una caja abierta para conciliar.')
      }
      const session = openSessions[0]

      // Acquire the same row lock as close() before touching either payment.
      const lock = await tx.cashSession.updateMany({
        where: { id: session.id, tenantId, status: CashSessionStatus.OPEN },
        data: { totalSales: { increment: 0 } },
      })
      if (lock.count !== 1) {
        throw new ConflictException('La caja se cerró antes de completar la conciliación.')
      }

      const actor = await tx.user.findFirst({ where: { id: actorId, tenantId }, select: { id: true } })
      if (!actor) throw new ForbiddenException('El usuario autenticado no pertenece al negocio de esta caja.')

      const payment: any = type === 'CUSTOMER'
        ? await tx.customerPayment.findFirst({ where: { id: paymentId, tenantId } })
        : await tx.purchaseDebtPayment.findFirst({ where: { id: paymentId, tenantId } })
      if (!payment) throw new NotFoundException('No se encontró el pago para este negocio.')
      if (type === 'CUSTOMER' && payment.isVoided) {
        throw new ConflictException('No se puede clasificar un pago anulado.')
      }

      const pending = type === 'CUSTOMER'
        ? payment.paymentMethod === PaymentMethod.CREDIT
        : payment.paymentMethod !== PaymentMethod.CASH && payment.paymentMethod !== PaymentMethod.TRANSFER
      if (!pending) throw new ConflictException('El pago ya fue clasificado o ya no está pendiente.')

      if (payment.cashSessionId && payment.cashSessionId !== session.id) {
        throw new ConflictException('El pago pertenece a otra sesión de caja.')
      }
      if (!payment.cashSessionId) {
        const candidates = await tx.cashSession.findMany({
          where: {
            tenantId,
            openedAt: { lte: payment.paymentDate },
            OR: [
              { closedAt: null, status: CashSessionStatus.OPEN },
              { closedAt: { gte: payment.paymentDate } },
            ],
          },
          select: { id: true, status: true },
          take: 2,
        })
        if (candidates.length !== 1 || candidates[0].id !== session.id || candidates[0].status !== CashSessionStatus.OPEN) {
          throw new ConflictException(
            candidates.length > 1
              ? 'La fecha del pago coincide con varias cajas; requiere revisión administrativa.'
              : 'No se pudo atribuir inequívocamente el pago a la caja abierta.',
          )
        }
      }

      const updated = type === 'CUSTOMER'
        ? await tx.customerPayment.updateMany({
            where: {
              id: paymentId,
              tenantId,
              isVoided: false,
              paymentMethod: PaymentMethod.CREDIT,
              ...(payment.cashSessionId ? { cashSessionId: session.id } : { cashSessionId: null }),
            },
            data: { paymentMethod, cashSessionId: session.id },
          })
        : await tx.purchaseDebtPayment.updateMany({
            where: {
              id: paymentId,
              tenantId,
              paymentMethod: payment.paymentMethod,
              ...(payment.cashSessionId ? { cashSessionId: session.id } : { cashSessionId: null }),
            },
            data: { paymentMethod, cashSessionId: session.id },
          })
      if (updated.count !== 1) {
        throw new ConflictException('El pago cambió durante la conciliación; actualizá la lista.')
      }

      await tx.cashPaymentClassificationAudit.create({
        data: {
          tenantId,
          cashSessionId: session.id,
          actorId,
          type,
          customerPaymentId: type === 'CUSTOMER' ? paymentId : null,
          supplierPaymentId: type === 'SUPPLIER' ? paymentId : null,
          previousMethod: payment.paymentMethod,
          newMethod: paymentMethod,
          reason,
        },
      })

      return { id: paymentId, type, paymentMethod, cashSessionId: session.id }
    })
  }
}
