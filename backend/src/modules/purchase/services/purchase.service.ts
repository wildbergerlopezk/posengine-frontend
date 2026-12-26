import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common'
import { randomInt } from 'node:crypto'

import { PrismaService } from '../../../prisma/prisma.service'
import { CreatePurchaseDto } from '../dto/create-purchase.dto'
import { PurchaseFilterDto } from '../dto/purchase-filter.dto'
import { PurchaseStatus } from '../../../generated/prisma/enums'
import { Prisma } from '../../../generated/prisma/client'
import { StockMovementService } from '../../stock-movement/stock-movement.service'
import { PurchaseValidationService } from './purchase-validation.service'
import { PurchaseDebtService } from './purchase-debt.service'
import { CommercialOperationPolicy } from '../../../common/commercial-operation-policy'
import { CancelPurchaseDto } from '../dto/cancel-purchase.dto'
import { executeIdempotentTransaction, requireIdempotencyResource } from '../../../common/idempotency'
import { buildBusinessDateRange } from '../../dashboard/services/business-time'

@Injectable()
export class PurchaseService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stockMovementService: StockMovementService,
    private readonly purchaseValidationService: PurchaseValidationService,
    private readonly purchaseDebtService: PurchaseDebtService,
  ) {}

  async generateInvoiceNumber(tenantId: string): Promise<{ invoiceNumber: string }> {
    const prefix = '001-001-'
    const maxAttempts = 25

    const latest = await this.prisma.purchase.findFirst({
      where: {
        tenantId,
        invoiceNumber: { startsWith: prefix },
      },
      orderBy: { invoiceNumber: 'desc' },
      select: { invoiceNumber: true },
    })

    const match = latest?.invoiceNumber.match(/^001-001-(\d{7})$/)
    const candidateSeq = match ? Number(match[1]) + 1 : 1
    if (Number.isInteger(candidateSeq) && candidateSeq >= 1 && candidateSeq <= 9_999_999) {
      const sequentialNumber = `${prefix}${String(candidateSeq).padStart(7, '0')}`
      const existing = await this.prisma.purchase.findUnique({
        where: {
          invoiceNumber_tenantId: {
            invoiceNumber: sequentialNumber,
            tenantId,
          },
        },
        select: { id: true },
      })
      if (!existing) {
        return { invoiceNumber: sequentialNumber }
      }
    }

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const randomNumber = randomInt(1, 10_000_000)
      const candidate = `${prefix}${String(randomNumber).padStart(7, '0')}`
      const existing = await this.prisma.purchase.findUnique({
        where: {
          invoiceNumber_tenantId: {
            invoiceNumber: candidate,
            tenantId,
          },
        },
        select: { id: true },
      })
      if (!existing) {
        return { invoiceNumber: candidate }
      }
    }

    throw new ConflictException(
      'No se pudo generar un número de factura único tras varios intentos. Intentá nuevamente.',
    )
  }

  async create(
    tenantId: string,
    cashSessionId: string,
    dto: CreatePurchaseDto,
    idempotencyKey?: string,
    createdByUserId?: string,
  ) {
    const idempotencyPayload = { cashSessionId, purchase: dto }
    let validatedTotal: number | undefined
    const sortedItems = [...dto.items].sort((a, b) => a.productId.localeCompare(b.productId))

    return executeIdempotentTransaction({
      prisma: this.prisma,
      tenantId,
      operation: 'PURCHASE_CREATE',
      resourceType: 'PURCHASE',
      key: idempotencyKey,
      payload: idempotencyPayload,
      loadReplay: async (client, claim) => {
        const id = requireIdempotencyResource(claim, 'PURCHASE')
        const existing = await this.findCreateResult(client, tenantId, id)
        if (!existing) throw new NotFoundException('La compra original ya no está disponible.')
        return existing
      },
      beforeTransaction: async () => {
        // A concurrent winner can make a later validation fail (for example, an
        // invoice-number uniqueness check). executeIdempotentTransaction recovers its committed result by key.
        const validation = await this.purchaseValidationService.validateCreatePurchase(tenantId, dto)
        validatedTotal = validation?.calculatedTotal
      },
      runTransaction: async (tx) => {
        const serverTotal = validatedTotal ?? Math.round(
          dto.items.reduce((sum, item) => sum + item.quantity * item.unitCost, 0) * 100,
        ) / 100

        const openSession = await tx.cashSession.updateMany({
          where: { id: cashSessionId, tenantId, status: 'OPEN' },
          data: { totalSales: { increment: 0 } },
        })
        if (openSession.count !== 1) {
          throw new ConflictException('La sesión de caja indicada no existe, no pertenece a este negocio o ya está cerrada.')
        }

        const purchase = await tx.purchase.create({
          data: {
            tenantId,
            cashSessionId,
            supplierId: dto.supplierId,
            invoiceNumber: dto.invoiceNumber,
            purchaseDate: new Date(dto.purchaseDate),
            paymentType: dto.paymentType,
            total: serverTotal,
            notes: dto.notes,
            status: PurchaseStatus.RECEIVED,
            ...(createdByUserId ? { createdByUserId } : {}),
          },
        })

        if (dto.paymentType === 'CASH' && serverTotal > 0) {
          await tx.cashSession.update({
            where: { id: cashSessionId },
            data: { totalPurchases: { increment: serverTotal } },
          })
        }

        if (dto.paymentType === 'CREDIT') {
          await this.purchaseDebtService.createForPurchase(tx, tenantId, purchase.id, serverTotal, dto.debt!)
        }

        // Process items sequentially to ensure deterministic execution order
        for (const item of sortedItems) {
          const purchaseItem = await tx.purchaseItem.create({
            data: {
              purchaseId: purchase.id,
              productId: item.productId,
              quantity: item.quantity,
              unitCost: item.unitCost,
              total: item.quantity * item.unitCost,
            },
          })

          await this.stockMovementService.registerPurchase(
            tenantId,
            item.productId,
            item.quantity,
            purchaseItem.id,
            tx,
          )
        }

        const result = await this.findCreateResult(tx, tenantId, purchase.id)
        return { result, resourceIds: [purchase.id] }
      },
      transactionOptions: {
        timeout: 30_000,
        maxWait: 5_000,
      },
    })
  }

  private findCreateResult(client: Prisma.TransactionClient | PrismaService, tenantId: string, id: string) {
    return client.purchase.findFirst({
      where: { id, tenantId },
      include: { supplier: true, items: true, debt: true },
    })
  }

  async findAll(tenantId: string, query: PurchaseFilterDto) {
    const { limit, skip, search, status, paymentType, dateFrom, dateTo, supplierId } = query

    const purchaseDateRange = buildBusinessDateRange(dateFrom, dateTo)
    const where: Prisma.PurchaseWhereInput = {
      tenantId,
      ...(status && { status }),
      ...(paymentType && { paymentType }),
      ...(supplierId && { supplierId }),
      ...(search && {
        OR: [
          {
            invoiceNumber: {
              contains: search,
              mode: Prisma.QueryMode.insensitive,
            },
          },
          {
            supplier: {
              name: { contains: search, mode: Prisma.QueryMode.insensitive },
            },
          },
          {
            supplier: {
              RUC: { contains: search, mode: Prisma.QueryMode.insensitive },
            },
          },
        ],
      }),
      ...(purchaseDateRange && { purchaseDate: purchaseDateRange }),
    }

    const [items, total] = await Promise.all([
      this.prisma.purchase.findMany({
        where,
        include: { supplier: true },
        orderBy: { purchaseDate: 'desc' },
        take: limit,
        skip,
      }),
      this.prisma.purchase.count({ where }),
    ])

    return { items, total, page: query.page, limit: query.limit }
  }

  async findOne(id: string, tenantId: string) {
    const purchase = await this.prisma.purchase.findFirst({
      where: { id, tenantId },
      include: {
        supplier: true,
        items: {
          include: {
            returnItems: {
              select: { quantity: true },
              where: { purchaseReturn: { status: 'CONFIRMED' } }
            },
            product: {
              select: { id: true, name: true, barcode: true, sku: true, stock: true }
            }
          }
        },
        debt: {
          include: {
            installments: {
              orderBy: { number: 'asc' },
              include: {
                adjustments: { select: { amount: true } },
                creditApplications: { select: { amount: true } },
              },
            },
            payments: { orderBy: { paymentDate: 'desc' } },
          },
        },
      },
    })

    if (!purchase) {
      throw new NotFoundException(`Compra con id "${id}" no encontrada`)
    }

    return purchase
  }
  
  async cancel(id: string, tenantId: string, actorId: string, dto: CancelPurchaseDto) {
    CommercialOperationPolicy.assertEnabled('PURCHASE_CANCELLATIONS')
    if (dto.supplierReceivedNothing !== true) {
      throw new BadRequestException('Solo se puede cancelar una compra errónea cuando el proveedor confirma que no recibió el pago.')
    }
    if (!dto.reason?.trim() || dto.reason.trim().length < 5) {
      throw new BadRequestException('Indicá un motivo de corrección de al menos cinco caracteres.')
    }
    return this.prisma.$transaction(async (tx) => {
      const lockedPurchase = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id"
        FROM "purchases"
        WHERE "id" = ${id} AND "tenantId" = ${tenantId}
        FOR UPDATE
      `
      if (lockedPurchase.length === 0) {
        throw new NotFoundException(`Compra con id "${id}" no encontrada`)
      }

      const purchase = await tx.purchase.findFirst({
        where: { id, tenantId },
        include: {
          items: true,
          returns: true,
          cashSession: true,
          debt: { include: { payments: true, adjustments: true, installments: true } },
        },
      })
      if (!purchase) throw new NotFoundException(`Compra con id "${id}" no encontrada`)
      if (purchase.status === PurchaseStatus.CANCELLED) {
        throw new ConflictException('La compra ya está cancelada')
      }
      if (purchase.status !== PurchaseStatus.RECEIVED) {
        throw new BadRequestException('Solo se pueden cancelar compras en estado RECEIVED')
      }
      if (purchase.paymentType === 'CASH') {
        throw new ConflictException('Una compra al contado representa efectivo ya entregado; registrá el reembolso mediante una devolución del proveedor.')
      }
      if (!purchase.debt) {
        throw new ConflictException('No se puede cancelar una compra a crédito sin su registro de deuda vinculado.')
      }
      if (purchase.cashSession.status !== 'OPEN') {
        throw new ConflictException('No se puede modificar una compra vinculada a una sesión de caja cerrada.')
      }
      const sessionLock = await tx.cashSession.updateMany({
        where: { id: purchase.cashSessionId, tenantId, status: 'OPEN' },
        data: { totalPurchases: { increment: 0 } },
      })
      if (sessionLock.count !== 1) throw new ConflictException('La sesión de caja se cerró durante la anulación.')
      if (purchase.debt) {
        const debtLock = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "purchase_debts" WHERE "id" = ${purchase.debt.id} AND "tenantId" = ${tenantId} FOR UPDATE
        `
        if (debtLock.length !== 1) throw new ConflictException('La deuda de la compra cambió durante la anulación.')
      }
      const currentDebt = purchase.debt
        ? await tx.purchaseDebt.findFirst({
            where: { id: purchase.debt.id, tenantId },
            include: { payments: true, adjustments: true, installments: true },
          })
        : null
      if (purchase.returns.length > 0) {
        throw new BadRequestException('No se puede cancelar una compra que tiene devoluciones registradas')
      }
      if (currentDebt && (Number(currentDebt.paidAmount) > 0 || currentDebt.payments.length > 0)) {
        throw new BadRequestException('No se puede cancelar una compra a crédito que ya tiene pagos registrados')
      }
      if (currentDebt?.adjustments.length) {
        throw new BadRequestException('No se puede cancelar una compra cuyo saldo ya fue ajustado; corregila con una operación vinculada.')
      }
      if (currentDebt?.installments.length) {
        throw new BadRequestException('No se puede cancelar una compra con cuotas programadas; el calendario requiere una corrección específica.')
      }

      const sortedItems = [...purchase.items].sort((a, b) => a.productId.localeCompare(b.productId))
      // Validate stock availability using the validation service
      await this.purchaseValidationService.validateCancelStockAvailability(tx, purchase, tenantId)

      // Revert stock for each item sequentially in sorted order
      for (const item of sortedItems) {
        await this.stockMovementService.registerPurchaseCancellation(
          tenantId,
          item.productId,
          item.quantity,
          item.id,
          tx,
        )
      }

      const statusUpdate = await tx.purchase.updateMany({
        where: { id, tenantId, status: PurchaseStatus.RECEIVED },
        data: { status: PurchaseStatus.CANCELLED },
      })
      if (statusUpdate.count !== 1) {
        throw new ConflictException('La compra cambió durante la anulación')
      }
      if (currentDebt) {
        await tx.purchaseDebt.update({
          where: { purchaseId: purchase.id },
          data: { balance: 0, status: 'CANCELLED' },
        })
      }
      await tx.purchaseLifecycleEvent.create({
        data: { tenantId, purchaseId: id, actorId, action: 'CANCEL', reason: dto.reason.trim() },
      })

      return tx.purchase.findFirst({
        where: { id, tenantId },
        include: { supplier: true },
      })
    }, { timeout: 15_000 })
  }
}
