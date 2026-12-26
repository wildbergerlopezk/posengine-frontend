import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { PrismaService } from '../../../prisma/prisma.service'
import { StockMovementService } from '../../stock-movement/stock-movement.service'
import { SaleValidationService } from './sale-validation.service'
import { SaleCreditService } from './sale-credit.service'
import { CommercialOperationPolicy } from '../../../common/commercial-operation-policy'
import { CashSessionStatus, SaleStatus } from '../../../generated/prisma/enums'

@Injectable()
export class SaleLifecycleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stockMovementService: StockMovementService,
    private readonly saleValidationService: SaleValidationService,
    private readonly saleCreditService: SaleCreditService,
  ) {}

  async cancel(id: string, tenantId: string, actorId: string, reason: string) {
    CommercialOperationPolicy.assertEnabled('SALE_CANCELLATIONS')
    if (!reason?.trim() || reason.trim().length < 5) {
      throw new BadRequestException('Indicá un motivo de corrección de al menos cinco caracteres.')
    }
    return this.prisma.$transaction(async (tx) => {
      const reference = await tx.sale.findFirst({ where: { id, tenantId }, select: { customerId: true } })
      if (!reference) throw new NotFoundException(`Venta con id "${id}" no encontrada`)
      if (reference.customerId) {
        const customerLock = await tx.customer.updateMany({
          where: { id: reference.customerId, tenantId }, data: { currentDebt: { increment: 0 } },
        })
        if (customerLock.count !== 1) throw new NotFoundException('Cliente asociado a la venta no encontrado')
      }
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "sales" WHERE "id" = ${id} AND "tenantId" = ${tenantId} FOR UPDATE
      `
      if (locked.length !== 1) throw new NotFoundException(`Venta con id "${id}" no encontrada`)
      const sale = await tx.sale.findFirst({
        where: { id, tenantId },
        include: { cashSession: true, items: true, customerPayments: true, returns: true },
      })

      if (!sale) {
        throw new NotFoundException(`Venta con id "${id}" no encontrada`)
      }

      if (sale.status === SaleStatus.CANCELLED) {
        throw new ConflictException('La venta ya está anulada')
      }

      if (sale.cashSession.status === CashSessionStatus.CLOSED) {
        throw new BadRequestException('No se puede anular una venta de una sesión de caja ya cerrada.')
      }
      if (sale.returns.length > 0) throw new ConflictException('Una venta con devoluciones debe corregirse mediante el flujo de devoluciones.')
      if (sale.customerPayments.length > 0) {
        throw new ConflictException('No se puede anular una venta con historial de pagos; registrá una devolución y su liquidación financiera.')
      }
      if (Number(sale.total) - Number(sale.remainingBalance) > 0.01) {
        throw new ConflictException('La venta registra dinero recibido. Usá una devolución con su liquidación financiera.')
      }
      const sessionLock = await tx.cashSession.updateMany({
        where: { id: sale.cashSessionId, tenantId, status: CashSessionStatus.OPEN },
        data: { totalSales: { increment: 0 } },
      })
      if (sessionLock.count !== 1) throw new ConflictException('La sesión de caja se cerró durante la anulación.')

      const statusUpdate = await tx.sale.updateMany({
        where: { id, tenantId, status: SaleStatus.COMPLETED },
        data: { status: SaleStatus.CANCELLED },
      })

      if (statusUpdate.count === 0) {
        throw new ConflictException('La venta ya está anulada')
      }
      await tx.saleLifecycleEvent.create({
        data: { tenantId, saleId: id, actorId, action: 'CANCEL', reason: reason.trim() },
      })

      const sortedItems = [...sale.items].sort((a, b) => a.productId.localeCompare(b.productId))
      for (const item of sortedItems) {
        await this.stockMovementService.registerSaleCancellation(
          tenantId,
          item.productId,
          item.quantity,
          item.id,
          tx,
        )
      }

      await this.saleCreditService.revertCreditDebtAndPayments(tx, tenantId, sale)

      const collectedAmount = Math.max(0, Number(sale.total) - Number(sale.remainingBalance))
      if (collectedAmount > 0) {
        const currentSession = await tx.cashSession.findUnique({
          where: { id: sale.cashSessionId },
          select: { totalSales: true },
        })
        const decrementAmount = Math.min(Number(currentSession?.totalSales ?? 0), collectedAmount)
        if (decrementAmount > 0) {
          await tx.cashSession.update({
            where: { id: sale.cashSessionId },
            data: { totalSales: { decrement: decrementAmount } },
          })
        }
      }

      return tx.sale.findUnique({
        where: { id },
        include: {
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
    })
  }

  async uncancel(id: string, tenantId: string, actorId: string, reason: string) {
    CommercialOperationPolicy.assertEnabled('SALE_RESTORATIONS')
    if (!reason?.trim() || reason.trim().length < 5) {
      throw new BadRequestException('Indicá un motivo de restauración de al menos cinco caracteres.')
    }
    return this.prisma.$transaction(async (tx) => {
      const reference = await tx.sale.findFirst({ where: { id, tenantId }, select: { customerId: true } })
      if (!reference) throw new NotFoundException(`Venta con id "${id}" no encontrada`)
      if (reference.customerId) {
        const customerLock = await tx.customer.updateMany({
          where: { id: reference.customerId, tenantId }, data: { currentDebt: { increment: 0 } },
        })
        if (customerLock.count !== 1) throw new NotFoundException('Cliente asociado a la venta no encontrado')
      }
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "sales" WHERE "id" = ${id} AND "tenantId" = ${tenantId} FOR UPDATE
      `
      if (locked.length !== 1) throw new NotFoundException(`Venta con id "${id}" no encontrada`)
      const sale = await tx.sale.findFirst({
        where: { id, tenantId },
        include: {
          cashSession: true,
          returns: true,
          items: {
            include: {
              product: true,
            },
          },
        },
      })

      if (!sale) {
        throw new NotFoundException(`Venta con id "${id}" no encontrada`)
      }

      if (sale.status !== SaleStatus.CANCELLED) {
        throw new ConflictException('La venta no está anulada')
      }
      const latestEvent = await tx.saleLifecycleEvent.findFirst({
        where: { saleId: id, tenantId }, orderBy: { createdAt: 'desc' },
      })
      if (!latestEvent || latestEvent.action !== 'CANCEL') {
        throw new ConflictException('La venta no tiene una anulación auditable compatible con restauración directa.')
      }

      if (sale.cashSession.status === CashSessionStatus.CLOSED) {
        throw new BadRequestException('No se puede restaurar una venta de una sesión de caja ya cerrada.')
      }
      if (sale.returns.length > 0) throw new ConflictException('Una venta con devoluciones no puede restaurarse directamente.')
      const sessionLock = await tx.cashSession.updateMany({
        where: { id: sale.cashSessionId, tenantId, status: CashSessionStatus.OPEN },
        data: { totalSales: { increment: 0 } },
      })
      if (sessionLock.count !== 1) throw new ConflictException('La sesión de caja se cerró durante la restauración.')

      this.saleValidationService.validateStockAndActiveState(sale.items)
      await this.saleCreditService.restoreCreditDebtAndPayments(tx, tenantId, sale)

      const statusUpdate = await tx.sale.updateMany({
        where: { id, tenantId, status: SaleStatus.CANCELLED },
        data: { status: SaleStatus.COMPLETED },
      })

      if (statusUpdate.count === 0) {
        throw new ConflictException('La venta no está anulada o ya fue modificada')
      }
      await tx.saleLifecycleEvent.create({
        data: { tenantId, saleId: id, actorId, action: 'RESTORE', reason: reason.trim() },
      })

      const sortedItems = [...sale.items].sort((a, b) => a.productId.localeCompare(b.productId))
      for (const item of sortedItems) {
        await this.stockMovementService.registerSale(
          tenantId,
          item.productId,
          item.quantity,
          item.id,
          tx,
        )
      }

      const collectedAmount = Math.max(0, Number(sale.total) - Number(sale.remainingBalance))
      if (collectedAmount > 0) {
        await tx.cashSession.update({
          where: { id: sale.cashSessionId },
          data: { totalSales: { increment: collectedAmount } },
        })
      }

      return tx.sale.findUnique({
        where: { id },
        include: {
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
    })
  }
}
