// src/sales/sale.service.ts
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common'
import { performance } from 'node:perf_hooks'
import { PrismaService } from '../../../prisma/prisma.service'
import { StockMovementService } from '../../stock-movement/stock-movement.service'
import { SaleValidationService } from './sale-validation.service'
import { SaleCreditService } from './sale-credit.service'
import { SaleLifecycleService } from './sale-lifecycle.service'
import { CreateSaleDto } from './../dto/create-sale.dto'
import { SaleFilterDto } from './../dto/sale-filter.dto'
import { CashSessionStatus, PriceType, PaymentStatus, PaymentMethod, UserRole } from '../../../generated/prisma/enums'
import type { Prisma } from '../../../generated/prisma/client'
import { executeIdempotentTransaction, requireIdempotencyResource } from '../../../common/idempotency'
import { buildBusinessDateRange } from '../../dashboard/services/business-time'

@Injectable()
export class SaleService {
  private readonly logger = new Logger(SaleService.name)
  private readonly lifecycleService: SaleLifecycleService

  constructor(
    private readonly prisma: PrismaService,
    private readonly stockMovementService: StockMovementService,
    private readonly saleValidationService: SaleValidationService,
    private readonly saleCreditService: SaleCreditService,
    @Optional() lifecycleService?: SaleLifecycleService,
  ) {
    this.lifecycleService =
      lifecycleService ??
      new SaleLifecycleService(prisma, stockMovementService, saleValidationService, saleCreditService)
  }

  // ── Create ───────────────────────────────────────────────────────────────
  async create(
    tenantId: string,
    cashSessionId: string,
    dto: CreateSaleDto,
    idempotencyKey?: string,
    createdByUserId?: string,
    actorRole?: UserRole,
  ) {
    const idempotencyPayload = { cashSessionId, sale: dto }
    let prepared!: {
      customer: any
      total: number
      discountAmount: number
      discountReason?: string
      normalizedPayments?: Array<{
        method: PaymentMethod
        amount: number
        receivedAmount: number | null
        changeAmount: number
        reference: string | null
      }>
      paymentMethod: PaymentMethod
      amountPaid: number
      remainingBalance: number
      paymentStatus: PaymentStatus
      sortedItems: CreateSaleDto['items']
    }

    const sortedItems = [...dto.items].sort((a, b) => a.productId.localeCompare(b.productId))
    const logPerformance = process.env.POSENGINE_LOG_SALE_PERFORMANCE === 'true'
    const startedAt = logPerformance ? performance.now() : 0
    const stagesMs: Record<string, number> = {}

    try {
      const result = await executeIdempotentTransaction({
        prisma: this.prisma,
        tenantId,
        operation: 'SALE_CREATE',
        resourceType: 'SALE',
        key: idempotencyKey,
        payload: idempotencyPayload,
        loadReplay: async (client, claim) => {
          const id = requireIdempotencyResource(claim, 'SALE')
          const existing = await this.findCreateResult(client, tenantId, id)
          if (!existing) throw new NotFoundException('La venta original ya no está disponible.')
          return existing
        },
        beforeTransaction: async () => {
          const hasMixedPayments = Array.isArray(dto.payments) && dto.payments.length > 0
          const salePaymentMethod =
            dto.paymentMethod ??
            (hasMixedPayments ? (dto.payments![0].method as PaymentMethod) : PaymentMethod.CASH)
          const hasInitialPayment = (dto.amountPaid ?? 0) > 0
          const initialMethod = dto.initialPaymentMethod
          if (hasMixedPayments && salePaymentMethod === PaymentMethod.CREDIT) {
            throw new BadRequestException('Los pagos mixtos no se pueden combinar con ventas a crédito.')
          }
          if (
            salePaymentMethod === PaymentMethod.CREDIT &&
            hasInitialPayment &&
            initialMethod !== PaymentMethod.CASH &&
            initialMethod !== PaymentMethod.TRANSFER
          ) {
            throw new BadRequestException('El abono inicial requiere seleccionar efectivo o transferencia.')
          }
          if (salePaymentMethod === PaymentMethod.CREDIT && !hasInitialPayment && initialMethod) {
            throw new BadRequestException('No se puede indicar un medio de cobro sin un abono inicial.')
          }
          if (salePaymentMethod !== PaymentMethod.CREDIT && initialMethod) {
            throw new BadRequestException('El medio del abono inicial solo aplica a ventas a crédito.')
          }

          // 1. Validar que no haya productId duplicado en el mismo request
          const productIds = dto.items.map((i) => i.productId)
          const uniqueIds = new Set(productIds)
          if (uniqueIds.size !== productIds.length) {
            throw new BadRequestException(
              'No puede haber productos duplicados en la misma venta. Sumá las cantidades en un solo item.',
            )
          }

          // 2. Cargar todos los productos de una sola consulta y validar
          await this.saleValidationService.validateAndFetchProducts(tenantId, dto.items)

          // 3. Calcular subtotal, validar descuento auditado por rol y total neto
          const grossTotal = dto.items.reduce(
            (sum, item) => sum + item.quantity * item.unitPrice,
            0,
          )
          const discountAmount = Number(dto.discountAmount ?? 0)
          const discountReason = dto.discountReason?.trim() || undefined
          if (discountAmount < 0 || !Number.isFinite(discountAmount)) {
            throw new BadRequestException('El descuento debe ser un monto válido mayor o igual a 0.')
          }
          if (discountAmount > grossTotal) {
            throw new BadRequestException('El descuento no puede superar el subtotal de la venta.')
          }
          if (discountAmount > 0) {
            if (!discountReason) {
              throw new BadRequestException('Debés indicar un motivo para aplicar un descuento.')
            }
            if (actorRole === UserRole.CASHIER) {
              const parsedLimit = Number(process.env.POSENGINE_CASHIER_MAX_DISCOUNT_PERCENT)
              const maxPercent =
                Number.isFinite(parsedLimit) && parsedLimit >= 0 && parsedLimit <= 100
                  ? parsedLimit
                  : 10
              const maxAllowed = Math.round(grossTotal * (maxPercent / 100) * 100) / 100
              if (discountAmount > maxAllowed + 0.001) {
                throw new ForbiddenException(
                  `Un cajero solo puede aplicar descuentos de hasta ${maxPercent}% del subtotal.`,
                )
              }
            }
          }
          const total = Math.round((grossTotal - discountAmount) * 100) / 100

          // Validar pagos mixtos (1:N) si se informaron
          const normalizedPayments = hasMixedPayments
            ? dto.payments!.map((payment) => {
                const amount = Math.round(Number(payment.amount) * 100) / 100
                const receivedAmount =
                  payment.receivedAmount !== undefined
                    ? Math.round(Number(payment.receivedAmount) * 100) / 100
                    : undefined
                if (receivedAmount !== undefined && receivedAmount < amount) {
                  throw new BadRequestException(
                    'El monto recibido no puede ser menor al monto aplicado del pago.',
                  )
                }
                const changeAmount =
                  payment.method === PaymentMethod.CASH && receivedAmount !== undefined
                    ? Math.round((receivedAmount - amount) * 100) / 100
                    : 0
                return {
                  method: payment.method as PaymentMethod,
                  amount,
                  receivedAmount: receivedAmount ?? null,
                  changeAmount,
                  reference: payment.reference?.trim() || null,
                }
              })
            : undefined

          if (normalizedPayments) {
            const paymentsTotal =
              Math.round(normalizedPayments.reduce((sum, p) => sum + p.amount, 0) * 100) / 100
            if (Math.abs(paymentsTotal - total) > 0.01) {
              throw new BadRequestException(
                `La suma de los pagos (${paymentsTotal}) debe coincidir con el total neto de la venta (${total}).`,
              )
            }
          }

          // 4. Validar crédito si corresponde
          const customer = await this.saleCreditService.validateCreditLimit(tenantId, dto, total)
          const paymentMethod =
            dto.paymentMethod ??
            (normalizedPayments?.length ? normalizedPayments[0].method : PaymentMethod.CASH)
          const isCreditSale = paymentMethod === PaymentMethod.CREDIT
          const amountPaid = isCreditSale ? (dto.amountPaid ?? 0) : total
          const remainingBalance = isCreditSale ? Math.max(0, total - amountPaid) : 0
          const paymentStatus =
            remainingBalance <= 0
              ? PaymentStatus.PAID
              : amountPaid > 0
                ? PaymentStatus.PARTIAL
                : PaymentStatus.PENDING

          prepared = {
            customer,
            total,
            discountAmount,
            discountReason,
            normalizedPayments,
            paymentMethod,
            amountPaid,
            remainingBalance,
            paymentStatus,
            sortedItems,
          }
        },
        runTransaction: async (tx) => {
          const {
            customer,
            total,
            discountAmount,
            discountReason,
            normalizedPayments,
            paymentMethod,
            amountPaid,
            remainingBalance,
            paymentStatus,
          } = prepared
          const isCreditSale = paymentMethod === PaymentMethod.CREDIT

          let transactionCustomer = customer
          if (isCreditSale && customer?.id) {
            const customerLock = await tx.customer.updateMany({
              where: { id: customer.id, tenantId },
              data: { currentDebt: { increment: 0 } },
            })
            if (customerLock.count !== 1) throw new ConflictException('El cliente ya no está disponible para crédito.')
            transactionCustomer = await tx.customer.findFirst({ where: { id: customer.id, tenantId } })
            if (!transactionCustomer || !transactionCustomer.isActive || !transactionCustomer.creditEnabled) {
              throw new ConflictException('El cliente ya no está habilitado para crédito.')
            }
            if (Number(transactionCustomer.currentDebt) + remainingBalance > Number(transactionCustomer.creditLimit)) {
              throw new ConflictException('El límite de crédito disponible cambió; revisá el saldo del cliente antes de confirmar.')
            }
          }
          const activeSession = await tx.cashSession.updateMany({
            where: {
              id: cashSessionId,
              tenantId,
              status: CashSessionStatus.OPEN,
            },
            data: { totalSales: { increment: 0 } },
          })
          if (activeSession.count !== 1) {
            throw new ConflictException('La caja ya está cerrada o no pertenece al negocio actual.')
          }

          let stageStartedAt = logPerformance ? performance.now() : 0
          const sale = await tx.sale.create({
            data: {
              tenantId,
              cashSessionId,
              customerId: customer?.id,
              ...(createdByUserId ? { createdByUserId } : {}),
              ...(discountAmount > 0 ? { discountAmount, discountReason } : {}),
              total,
              paymentMethod,
              paymentStatus,
              remainingBalance,
            },
          })
          if (normalizedPayments?.length) {
            await tx.salePayment.createMany({
              data: normalizedPayments.map((payment) => ({
                tenantId,
                saleId: sale.id,
                method: payment.method,
                amount: payment.amount,
                receivedAmount: payment.receivedAmount,
                changeAmount: payment.changeAmount,
                reference: payment.reference,
              })),
            })
          }
          if (logPerformance) stagesMs.saleCreate = performance.now() - stageStartedAt

          if (logPerformance) stageStartedAt = performance.now()
          for (const item of sortedItems) {
            const saleItem = await tx.saleItem.create({
              data: {
                saleId: sale.id,
                productId: item.productId,
                quantity: item.quantity,
                unitPrice: item.unitPrice,
                priceType: item.priceType ?? PriceType.PUBLIC,
                total: item.quantity * item.unitPrice,
              },
            })

            // Descontar stock y registrar movimiento
            await this.stockMovementService.registerSale(
              tenantId,
              item.productId,
              item.quantity,
              saleItem.id,
              tx,
            )
          }
          // Revalidate unit prices after registerSale holds the product row locks.
          await this.saleValidationService.revalidatePrices(tx, tenantId, sortedItems)
          if (logPerformance) stagesMs.itemsAndStock = performance.now() - stageStartedAt

          // Solo lo cobrado en el momento entra a totalSales de la caja
          if (logPerformance) stageStartedAt = performance.now()
          await tx.cashSession.update({
            where: { id: cashSessionId },
            data: { totalSales: { increment: total - remainingBalance } },
          })
          if (logPerformance) stagesMs.cashUpdate = performance.now() - stageStartedAt

          // Registrar deuda y señas/entregas del cliente
          if (logPerformance) stageStartedAt = performance.now()
          await this.saleCreditService.processCreditDebtAndPayments(
            tx,
            tenantId,
            sale.id,
            transactionCustomer,
            remainingBalance,
            amountPaid,
            paymentMethod,
            cashSessionId,
            dto.initialPaymentMethod,
          )
          if (logPerformance) stagesMs.creditAccounting = performance.now() - stageStartedAt

          if (logPerformance) stageStartedAt = performance.now()
          const createdSale = await tx.sale.findUnique({
            where: { id: sale.id },
            include: {
              customer: { select: { id: true, name: true } },
              items: {
                include: {
                  product: { select: { id: true, name: true, sku: true, unitType: true } },
                },
              },
            },
          })
          if (logPerformance) stagesMs.resultRead = performance.now() - stageStartedAt
          return { result: createdSale, resourceIds: [sale.id] }
        },
        transactionOptions: { timeout: 15_000 },
      })
      if (logPerformance && prepared) {
        this.logger.log(JSON.stringify({
          event: 'sale.transaction.completed',
          outcome: 'success',
          itemCount: sortedItems.length,
          durationMs: Math.round(performance.now() - startedAt),
          stagesMs: Object.fromEntries(
            Object.entries(stagesMs).map(([stage, duration]) => [stage, Math.round(duration)]),
          ),
        }))
      }
      return result
    } catch (error) {
      if (prepared) {
        this.logger.error(JSON.stringify({
          event: 'sale.transaction.failed',
          itemCount: sortedItems.length,
          errorType: error instanceof Error ? error.name : 'UnknownError',
        }))
      }
      throw error
    }
  }

  private findCreateResult(client: Prisma.TransactionClient | PrismaService, tenantId: string, id: string) {
    return client.sale.findFirst({
      where: { id, tenantId },
      include: {
        customer: { select: { id: true, name: true } },
        items: { include: { product: { select: { id: true, name: true, sku: true, unitType: true } } } },
      },
    })
  }

  // ── FindAll ──────────────────────────────────────────────────────────────
  async findAll(tenantId: string, query: SaleFilterDto) {
    const { search, status, dateFrom, dateTo, cashSessionId, page = 1, limit = 20 } = query
    const skip = (page - 1) * limit

    const saleDateRange = buildBusinessDateRange(dateFrom, dateTo)
    const where: Prisma.SaleWhereInput = {
      tenantId,
      ...(status && { status }),
      ...(cashSessionId && { cashSessionId }),
      ...(search && {
        OR: [
          { id: { contains: search, mode: 'insensitive' } },
          { customer: { is: { name: { contains: search, mode: 'insensitive' } } } },
        ],
      }),
      ...(saleDateRange && { saleDate: saleDateRange }),
    }

    const [items, total] = await Promise.all([
      this.prisma.sale.findMany({
        where,
        include: {
          customer: { select: { id: true, name: true, documentNumber: true, taxId: true } },
          items: {
            include: {
              product: { select: { id: true, name: true, sku: true, unitType: true } },
            },
          },
        },
        orderBy: { saleDate: 'desc' },
        take: limit,
        skip,
      }),
      this.prisma.sale.count({ where }),
    ])

    return { items, total, page, limit }
  }

  // ── FindOne ──────────────────────────────────────────────────────────────
  async findOne(id: string, tenantId: string) {
    const sale = await this.prisma.sale.findFirst({
      where: { id, tenantId },
      include: {
        customer: true,
        customerPayments: true,
        cashSession: {
          select: { id: true, openedAt: true, closedAt: true, status: true },
        },
        items: {
          include: {
            product: {
              select: { id: true, name: true, sku: true, barcode: true, unitType: true },
            },
          },
        },
      },
    })

    if (!sale) {
      throw new NotFoundException(`Venta con id "${id}" no encontrada`)
    }

    return sale
  }

  // ── Cancel / Uncancel (delegated to SaleLifecycleService) ────────────────
  cancel(id: string, tenantId: string, actorId: string, reason: string) {
    return this.lifecycleService.cancel(id, tenantId, actorId, reason)
  }

  uncancel(id: string, tenantId: string, actorId: string, reason: string) {
    return this.lifecycleService.uncancel(id, tenantId, actorId, reason)
  }

  // ── FindByCashSession ────────────────────────────────────────────────────
  // Útil para mostrar las ventas del día en el resumen de cierre
  async findByCashSession(cashSessionId: string, tenantId: string) {
    const session = await this.prisma.cashSession.findFirst({
      where: { id: cashSessionId, tenantId },
    })
    if (!session) {
      throw new NotFoundException(`Sesión de caja "${cashSessionId}" no encontrada`)
    }

    return this.prisma.sale.findMany({
      where: { cashSessionId, tenantId },
      include: {
        items: {
          include: {
            product: { select: { id: true, name: true, sku: true, unitType: true } },
          },
        },
      },
      orderBy: { saleDate: 'desc' },
    })
  }
}
