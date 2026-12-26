import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'
import { CashSessionStatus, PaymentStatus, PaymentMethod } from '../../generated/prisma/enums'
import { Prisma } from '../../generated/prisma/client'
import { CreateCustomerPaymentDto } from './dto/create-customer-payment.dto'
import { CustomerPaymentFilterDto } from './dto/customer-payment-filter.dto'
import { PayToAccountDto } from './dto/pay-to-account.dto'
import { VoidPaymentDto } from './dto/void-payment.dto'
import { executeIdempotentTransaction, type IdempotencyClaim, requireIdempotencyResource } from '../../common/idempotency'
import { buildBusinessDateRange } from '../dashboard/services/business-time'
import { CustomerPaymentVoidService } from './customer-payment-void.service'

@Injectable()
export class CustomerPaymentService {
  private readonly voidService: CustomerPaymentVoidService

  constructor(
    private readonly prisma: PrismaService,
    @Optional() voidService?: CustomerPaymentVoidService,
  ) {
    this.voidService = voidService ?? new CustomerPaymentVoidService(prisma)
  }

  private async lockOpenCashSession(
    tx: Prisma.TransactionClient,
    tenantId: string,
    required: boolean,
  ): Promise<string | null> {
    const sessions = await tx.cashSession.findMany({
      where: { tenantId, status: CashSessionStatus.OPEN },
      select: { id: true },
      take: 2,
    })
    if (sessions.length > 1) {
      throw new ConflictException('Hay más de una caja abierta; no se puede atribuir el cobro con seguridad.')
    }
    if (required && sessions.length === 0) {
      throw new BadRequestException('Abrí una caja antes de registrar un cobro en efectivo.')
    }
    if (sessions.length === 0) return null
    const sessionId = sessions[0].id
    const locked = await tx.cashSession.updateMany({
      where: { id: sessionId, tenantId, status: CashSessionStatus.OPEN },
      data: { totalSales: { increment: 0 } },
    })
    if (locked.count !== 1) {
      throw new ConflictException('La sesión de caja se cerró antes de registrar el pago.')
    }
    return sessionId
  }

  // ── Create ──────────────────────────────────────────────────────────────────
  async create(
    tenantId: string,
    dto: CreateCustomerPaymentDto,
    idempotencyKey?: string,
    createdByUserId?: string,
  ) {
    const payload = { customerPayment: dto }
    let sale: Awaited<ReturnType<typeof this.prisma.sale.findFirst>> | null = null
    const paymentMethod = dto.paymentMethod ?? PaymentMethod.CASH

    return executeIdempotentTransaction({
      prisma: this.prisma,
      tenantId,
      operation: 'CUSTOMER_PAYMENT_CREATE',
      resourceType: 'CUSTOMER_PAYMENT',
      key: idempotencyKey,
      payload,
      loadReplay: async (client, claim) => {
        const id = requireIdempotencyResource(claim, 'CUSTOMER_PAYMENT')
        const existing = await this.findPaymentResult(client, tenantId, id)
        if (!existing) throw new NotFoundException('El pago original ya no está disponible.')
        return existing
      },
      beforeTransaction: async () => {
        const customer = await this.prisma.customer.findFirst({
          where: { id: dto.customerId, tenantId },
        })
        if (!customer) {
          throw new NotFoundException(`Cliente con id "${dto.customerId}" no encontrado`)
        }

        if (Number(customer.currentDebt) <= 0) {
          throw new BadRequestException('Este cliente no tiene deuda pendiente.')
        }

        if (dto.amount > Number(customer.currentDebt)) {
          throw new BadRequestException(
            `El pago (Gs. ${dto.amount.toLocaleString('es-PY')}) supera la deuda actual del cliente (Gs. ${Number(customer.currentDebt).toLocaleString('es-PY')}).`,
          )
        }

        if (dto.saleId) {
          sale = await this.prisma.sale.findFirst({
            where: { id: dto.saleId, tenantId, customerId: dto.customerId },
          })
          if (!sale) {
            throw new NotFoundException(
              `Venta "${dto.saleId}" no encontrada o no pertenece a este cliente`,
            )
          }
          if (Number(sale.remainingBalance) <= 0) {
            throw new BadRequestException('Esta venta ya está totalmente paga.')
          }
          if (dto.amount > Number(sale.remainingBalance)) {
            throw new BadRequestException(
              `El pago (Gs. ${dto.amount.toLocaleString('es-PY')}) supera el saldo pendiente de esta venta (Gs. ${Number(sale.remainingBalance).toLocaleString('es-PY')}).`,
            )
          }
        }
      },
      runTransaction: async (tx) => {
        const customerLock = await tx.customer.updateMany({
          where: { id: dto.customerId, tenantId }, data: { currentDebt: { increment: 0 } },
        })
        if (customerLock.count !== 1) throw new NotFoundException(`Cliente con id "${dto.customerId}" no encontrado`)
        const lockedCustomer = await tx.customer.findFirst({ where: { id: dto.customerId, tenantId } })
        if (!lockedCustomer || dto.amount > Number(lockedCustomer.currentDebt) + 0.001) {
          throw new ConflictException('La deuda del cliente cambió antes de registrar el pago.')
        }

        if (dto.saleId) {
          await tx.$queryRaw<Array<{ id: string }>>`
            SELECT "id" FROM "sales" WHERE "id" = ${dto.saleId} AND "tenantId" = ${tenantId} FOR UPDATE
          `
          sale = await tx.sale.findFirst({ where: { id: dto.saleId, tenantId, customerId: dto.customerId, status: 'COMPLETED' } })
          if (!sale || Number(sale.remainingBalance) <= 0 || dto.amount > Number(sale.remainingBalance) + 0.001) {
            throw new ConflictException('El saldo de la venta cambió antes de registrar el pago.')
          }
        }

        const cashSessionId = await this.lockOpenCashSession(tx, tenantId, paymentMethod === PaymentMethod.CASH)
        const paymentDate = new Date()
        const payment = await tx.customerPayment.create({
          data: {
            tenantId,
            customerId: dto.customerId,
            saleId: dto.saleId,
            amount: dto.amount,
            paymentMethod,
            cashSessionId,
            paymentDate,
            notes: dto.notes,
            ...(createdByUserId ? { createdByUserId } : {}),
          },
        })

        const customerDecrement = Math.min(Number(lockedCustomer.currentDebt), dto.amount)
        await tx.customer.update({
          where: { id: dto.customerId },
          data: { currentDebt: { decrement: customerDecrement } },
        })

        if (sale) {
          const rawRemaining = Math.max(0, Number(sale.remainingBalance) - dto.amount)
          const newRemaining = rawRemaining <= 0.001 ? 0 : rawRemaining
          await tx.sale.update({
            where: { id: sale.id },
            data: {
              remainingBalance: newRemaining,
              paymentStatus: newRemaining === 0 ? PaymentStatus.PAID : PaymentStatus.PARTIAL,
            },
          })
        }

        const result = await tx.customerPayment.findFirst({
          where: { id: payment.id, tenantId },
          include: {
            customer: { select: { id: true, name: true } },
            sale: { select: { id: true, saleDate: true, total: true, remainingBalance: true } },
          },
        })
        return { result, resourceIds: [payment.id] }
      },
    })
  }

  private findPaymentResult(client: Prisma.TransactionClient | PrismaService, tenantId: string, id: string) {
    return client.customerPayment.findFirst({
      where: { id, tenantId },
      include: {
        customer: { select: { id: true, name: true } },
        sale: { select: { id: true, saleDate: true, total: true, remainingBalance: true } },
      },
    })
  }

  // ── FindAll ─────────────────────────────────────────────────────────────────
  async findAll(tenantId: string, filters: CustomerPaymentFilterDto) {
    const { customerId, saleId, dateFrom, dateTo, isVoided, page = 1, limit = 20 } = filters
    const skip = (page - 1) * limit

    const paymentDateRange = buildBusinessDateRange(dateFrom, dateTo)
    const where: Prisma.CustomerPaymentWhereInput = {
      tenantId,
      isVoided: isVoided !== undefined ? isVoided : false,
      ...(customerId && { customerId }),
      ...(saleId && { saleId }),
      ...(paymentDateRange && { paymentDate: paymentDateRange }),
    }

    const [items, total] = await Promise.all([
      this.prisma.customerPayment.findMany({
        where,
        include: {
          customer: { select: { id: true, name: true } },
          sale: { select: { id: true, saleDate: true, total: true } },
        },
        orderBy: { paymentDate: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.customerPayment.count({ where }),
    ])

    return { items, total, page, limit }
  }

  // ── FindOne ─────────────────────────────────────────────────────────────────
  async findOne(id: string, tenantId: string) {
    const payment = await this.prisma.customerPayment.findFirst({
      where: { id, tenantId },
      include: {
        customer: { select: { id: true, name: true } },
        sale: { select: { id: true, saleDate: true, total: true, remainingBalance: true } },
      },
    })
    if (!payment) {
      throw new NotFoundException(`Pago con id "${id}" no encontrado`)
    }
    return payment
  }

  // ── FindByCustomer (estado de cuenta) ────────────────────────────────────────
  async findByCustomer(customerId: string, tenantId: string) {
    const customer = await this.prisma.customer.findFirst({
      where: { id: customerId, tenantId },
    })
    if (!customer) {
      throw new NotFoundException(`Cliente con id "${customerId}" no encontrado`)
    }

    const payments = await this.prisma.customerPayment.findMany({
      where: { customerId, tenantId },
      include: { sale: { select: { id: true, saleDate: true, total: true } } },
      orderBy: { paymentDate: 'desc' },
    })

    const pendingSales = await this.prisma.sale.findMany({
      where: { customerId, tenantId, remainingBalance: { gt: 0 } },
      orderBy: { saleDate: 'asc' },
    })

    return {
      customer: {
        id: customer.id,
        name: customer.name,
        creditLimit: customer.creditLimit,
        currentDebt: customer.currentDebt,
        creditAvailable: Math.max(0, Number(customer.creditLimit) - Number(customer.currentDebt)),
      },
      pendingSales,
      payments,
    }
  }

  // ── Pago a cuenta con distribución FIFO ─────────────────────────────────────
  async payToAccount(
    tenantId: string,
    dto: PayToAccountDto,
    idempotencyKey?: string,
    createdByUserId?: string,
  ) {
    const payload = { payToAccount: dto }
    return executeIdempotentTransaction({
      prisma: this.prisma,
      tenantId,
      operation: 'CUSTOMER_PAY_TO_ACCOUNT',
      resourceType: 'CUSTOMER_PAYMENT_BATCH',
      key: idempotencyKey,
      payload,
      loadReplay: (client, claim) => this.replayAccountPayment(client, tenantId, dto.amount, claim),
      beforeTransaction: async () => {
        const customer = await this.prisma.customer.findFirst({
          where: { id: dto.customerId, tenantId },
        })
        if (!customer) {
          throw new NotFoundException(`Cliente con id "${dto.customerId}" no encontrado`)
        }
        if (Number(customer.currentDebt) <= 0) {
          throw new BadRequestException('Este cliente no tiene deuda pendiente.')
        }
        if (dto.amount > Number(customer.currentDebt)) {
          throw new BadRequestException(
            `El pago (Gs. ${dto.amount.toLocaleString('es-PY')}) supera la deuda actual del cliente (Gs. ${Number(customer.currentDebt).toLocaleString('es-PY')}).`,
          )
        }
      },
      runTransaction: async (tx) => {
        const customerLock = await tx.customer.updateMany({
          where: { id: dto.customerId, tenantId }, data: { currentDebt: { increment: 0 } },
        })
        if (customerLock.count !== 1) throw new NotFoundException(`Cliente con id "${dto.customerId}" no encontrado`)
        const lockedCustomer = await tx.customer.findFirst({ where: { id: dto.customerId, tenantId } })
        if (!lockedCustomer || dto.amount > Number(lockedCustomer.currentDebt) + 0.001) {
          throw new ConflictException('La deuda del cliente cambió antes de registrar el pago.')
        }
        // Batch-lock all pending sales for this customer in deterministic ID order (avoids N+1 FOR UPDATE).
        await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id"
          FROM "sales"
          WHERE "tenantId" = ${tenantId}
            AND "customerId" = ${dto.customerId}
            AND "status" = 'COMPLETED'
            AND "remainingBalance" > 0
          ORDER BY "id" ASC
          FOR UPDATE
        `
        const currentPendingSales = await tx.sale.findMany({
          where: { tenantId, customerId: dto.customerId, status: 'COMPLETED', remainingBalance: { gt: 0 } },
          orderBy: [{ saleDate: 'asc' }, { id: 'asc' }],
        })
        const cashSessionId = await this.lockOpenCashSession(tx, tenantId, dto.paymentMethod === PaymentMethod.CASH)
        const paymentDate = new Date()
        let remainingToDistribute = dto.amount
        const paymentsCreated: any[] = []

        for (const sale of currentPendingSales) {
          if (remainingToDistribute <= 0) break

          const appliedAmount = Math.min(Number(sale.remainingBalance), remainingToDistribute)

          const payment = await tx.customerPayment.create({
            data: {
              tenantId,
              customerId: dto.customerId,
              saleId: sale.id,
              amount: appliedAmount,
              paymentMethod: dto.paymentMethod,
              cashSessionId,
              paymentDate,
              notes: dto.notes,
              ...(createdByUserId ? { createdByUserId } : {}),
            },
          })
          paymentsCreated.push(payment)

          const rawRemaining = Math.max(0, Number(sale.remainingBalance) - appliedAmount)
          const newRemaining = rawRemaining <= 0.001 ? 0 : rawRemaining
          await tx.sale.update({
            where: { id: sale.id },
            data: {
              remainingBalance: newRemaining,
              paymentStatus: newRemaining === 0 ? PaymentStatus.PAID : PaymentStatus.PARTIAL,
            },
          })

          remainingToDistribute -= appliedAmount
        }

        // Caso borde: excedente sin venta asociada
        if (remainingToDistribute > 0) {
          const payment = await tx.customerPayment.create({
            data: {
              tenantId,
              customerId: dto.customerId,
              saleId: null,
              amount: remainingToDistribute,
              paymentMethod: dto.paymentMethod,
              cashSessionId,
              paymentDate,
              notes: dto.notes ? `${dto.notes} (excedente sin venta asociada)` : 'Excedente sin venta asociada',
            },
          })
          paymentsCreated.push(payment)
        }

        const customerDecrement = Math.min(Number(lockedCustomer.currentDebt), dto.amount)
        await tx.customer.update({
          where: { id: dto.customerId },
          data: { currentDebt: { decrement: customerDecrement } },
        })

        const result = {
          totalApplied: dto.amount,
          salesAffected: paymentsCreated.length,
          payments: paymentsCreated,
        }
        return { result, resourceIds: paymentsCreated.map((payment) => payment.id) }
      },
    })
  }

  private async replayAccountPayment(
    client: Prisma.TransactionClient | PrismaService,
    tenantId: string,
    amount: number,
    claim: IdempotencyClaim,
  ) {
    if (claim.resourceType !== 'CUSTOMER_PAYMENT_BATCH' || !claim.resourceIds.length) {
      throw new ConflictException('El resultado original del pago a cuenta no está disponible.')
    }
    const rows = await client.customerPayment.findMany({
      where: { id: { in: claim.resourceIds }, tenantId },
    })
    const byId = new Map(rows.map((row) => [row.id, row]))
    const payments = claim.resourceIds.map((id) => byId.get(id))
    if (payments.some((payment) => !payment)) throw new NotFoundException('El pago original ya no está disponible.')
    return { totalApplied: amount, salesAffected: payments.length, payments }
  }

  // ── Anular un pago (delegated to CustomerPaymentVoidService) ─────────────────
  voidPayment(id: string, tenantId: string, dto: VoidPaymentDto) {
    return this.voidService.voidPayment(id, tenantId, dto)
  }
}
