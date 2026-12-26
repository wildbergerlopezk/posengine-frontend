import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'
import { CashSessionStatus, PaymentMethod, PaymentStatus } from '../../generated/prisma/enums'
import { VoidPaymentDto } from './dto/void-payment.dto'

@Injectable()
export class CustomerPaymentVoidService {
  constructor(private readonly prisma: PrismaService) {}

  async voidPayment(id: string, tenantId: string, dto: VoidPaymentDto) {
    return this.prisma.$transaction(async (tx) => {
      const paymentRef = await tx.customerPayment.findFirst({
        where: { id, tenantId },
        select: { id: true, customerId: true, saleId: true, isVoided: true },
      })
      if (!paymentRef) {
        throw new NotFoundException(`Pago con id "${id}" no encontrado`)
      }
      if (paymentRef.isVoided) {
        throw new BadRequestException('Este pago ya fue anulado.')
      }

      // Canonical lock order matching create()/payToAccount(): customers -> sales -> customer_payments -> cash_sessions.
      const customerLock = await tx.customer.updateMany({
        where: { id: paymentRef.customerId, tenantId },
        data: { currentDebt: { increment: 0 } },
      })
      if (customerLock.count !== 1) throw new NotFoundException('Cliente asociado al pago no encontrado')

      if (paymentRef.saleId) {
        await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "sales" WHERE "id" = ${paymentRef.saleId} AND "tenantId" = ${tenantId} FOR UPDATE
        `
      }

      await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "customer_payments" WHERE "id" = ${id} AND "tenantId" = ${tenantId} FOR UPDATE
      `

      const payment = await tx.customerPayment.findFirst({
        where: { id, tenantId },
      })
      if (!payment) {
        throw new NotFoundException(`Pago con id "${id}" no encontrado`)
      }
      if (payment.isVoided) {
        throw new BadRequestException('Este pago ya fue anulado.')
      }

      let sale: Awaited<ReturnType<typeof tx.sale.findFirst>> | null = null
      if (payment.saleId) {
        sale = await tx.sale.findFirst({ where: { id: payment.saleId, tenantId } })
        if (!sale) throw new NotFoundException('Venta asociada al pago no encontrada')
        const priorReturns = await tx.saleReturn.count({
          where: { tenantId, saleId: payment.saleId, status: 'CONFIRMED' },
        })
        if (priorReturns > 0) {
          throw new ConflictException(
            'No se puede anular un pago de una venta devuelta; registrá una corrección financiera vinculada.',
          )
        }
      }

      const paymentSessions = await tx.cashSession.findMany({
        where: payment.cashSessionId
          ? { id: payment.cashSessionId, tenantId }
          : {
              tenantId,
              openedAt: { lte: payment.paymentDate },
              OR: [
                { closedAt: { gt: payment.paymentDate } },
                { closedAt: null, status: CashSessionStatus.OPEN },
              ],
            },
        select: { id: true, status: true },
        take: 2,
      })
      if (paymentSessions.length > 1) {
        throw new ConflictException(
          'No se puede anular este pago porque no se puede asociar a una única sesión de caja.',
        )
      }
      if (paymentSessions[0]?.status === CashSessionStatus.CLOSED) {
        throw new ConflictException(
          'No se puede anular este pago porque pertenece a una caja cerrada. Usá el procedimiento de corrección o devolución correspondiente.',
        )
      }
      if (
        paymentSessions.length === 0 &&
        (payment.paymentMethod === PaymentMethod.CASH || payment.paymentMethod === PaymentMethod.CREDIT)
      ) {
        throw new ConflictException(
          'No se puede determinar la sesión de caja de este cobro; conciliá el registro antes de anularlo.',
        )
      }
      if (paymentSessions[0]?.status === CashSessionStatus.OPEN) {
        const lockedSession = await tx.cashSession.updateMany({
          where: {
            id: paymentSessions[0].id,
            tenantId,
            status: CashSessionStatus.OPEN,
          },
          data: { totalSales: { increment: 0 } },
        })
        if (lockedSession.count !== 1) {
          throw new ConflictException(
            'No se puede anular el pago porque la sesión de caja se cerró durante la operación.',
          )
        }
      }

      const voided = await tx.customerPayment.updateMany({
        where: { id, tenantId, isVoided: false },
        data: {
          isVoided: true,
          voidedAt: new Date(),
          voidReason: dto.reason,
        },
      })
      if (voided.count !== 1) {
        throw new BadRequestException('Este pago ya fue anulado.')
      }

      await tx.customer.update({
        where: { id: payment.customerId },
        data: { currentDebt: { increment: payment.amount } },
      })

      if (sale) {
        const newRemaining = Number(sale.remainingBalance) + Number(payment.amount)
        await tx.sale.update({
          where: { id: sale.id },
          data: {
            remainingBalance: newRemaining,
            paymentStatus:
              newRemaining >= Number(sale.total) ? PaymentStatus.PENDING : PaymentStatus.PARTIAL,
          },
        })
      }

      return tx.customerPayment.findFirst({
        where: { id, tenantId },
        include: {
          customer: { select: { id: true, name: true } },
          sale: { select: { id: true, saleDate: true, total: true, remainingBalance: true } },
        },
      })
    })
  }
}
