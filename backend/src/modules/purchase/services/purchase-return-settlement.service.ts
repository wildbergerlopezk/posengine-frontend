import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { CommercialOperationPolicy } from '../../../common/commercial-operation-policy'
import { PrismaService } from '../../../prisma/prisma.service'
import type { Prisma } from '../../../generated/prisma/client'
import {
  executeIdempotentTransaction,
  type IdempotencyClaim,
  requireIdempotencyResource,
} from '../../../common/idempotency'
import {
  ApplyPurchaseReturnCreditDto,
  SettlePurchaseReturnRefundDto,
} from '../dto/create-purchase-return.dto'

@Injectable()
export class PurchaseReturnSettlementService {
  constructor(private readonly prisma: PrismaService) {}

  async settleRefund(
    settlementId: string,
    tenantId: string,
    dto: SettlePurchaseReturnRefundDto,
    actorId?: string,
    idempotencyKey?: string,
  ) {
    CommercialOperationPolicy.assertEnabled('PURCHASE_RETURN_SETTLEMENTS')
    const payload = { settlementId, refundReceipt: dto }
    return executeIdempotentTransaction({
      prisma: this.prisma,
      tenantId,
      operation: 'PURCHASE_RETURN_REFUND',
      resourceType: 'PURCHASE_RETURN_SETTLEMENT',
      key: idempotencyKey,
      payload,
      loadReplay: (client, claim) => this.replayRefundSettlement(client, tenantId, settlementId, claim),
      beforeTransaction: async () => {
        if (dto.paymentMethod !== 'CASH' && dto.paymentMethod !== 'TRANSFER') {
          throw new BadRequestException('El medio del reembolso debe ser CASH o TRANSFER.')
        }
        const amount = Math.round(dto.amount * 100) / 100
        if (!Number.isFinite(amount) || amount <= 0) {
          throw new BadRequestException('El importe recibido debe ser positivo.')
        }
      },
      runTransaction: async (tx) => {
        const amount = Math.round(dto.amount * 100) / 100
        await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "purchase_return_settlements" WHERE "id" = ${settlementId} AND "tenantId" = ${tenantId} FOR UPDATE
        `
        const settlement = await tx.purchaseReturnSettlement.findFirst({
          where: { id: settlementId, tenantId },
          include: {
            purchaseReturn: { select: { status: true } },
            receipts: { select: { amount: true } },
          },
        })
        if (!settlement) throw new NotFoundException('Liquidación de devolución no encontrada')
        if (
          settlement.type !== 'REFUND' ||
          !['PENDING', 'PARTIALLY_SETTLED'].includes(settlement.status) ||
          settlement.purchaseReturn.status !== 'CONFIRMED'
        ) {
          throw new ConflictException('Solo se pueden liquidar reembolsos pendientes de devoluciones confirmadas.')
        }
        const alreadyReceived = settlement.receipts.reduce((sum, receipt) => sum + Number(receipt.amount), 0)
        const remaining = Math.round((Number(settlement.amount) - alreadyReceived) * 100) / 100
        if (amount > remaining + 0.001) {
          throw new BadRequestException(`El abono supera el saldo pendiente de Gs. ${remaining.toLocaleString('es-PY')}.`)
        }
        const effectiveAt = dto.effectiveAt ? new Date(dto.effectiveAt) : new Date()
        if (!Number.isFinite(effectiveAt.getTime()) || effectiveAt.getTime() > Date.now()) {
          throw new BadRequestException('La fecha efectiva del reembolso no es válida o es futura.')
        }

        let cashSessionId: string | undefined
        if (dto.paymentMethod === 'CASH') {
          const openSessions = await tx.cashSession.findMany({
            where: { tenantId, status: 'OPEN' }, orderBy: { openedAt: 'desc' }, take: 2, select: { id: true },
          })
          if (openSessions.length !== 1) {
            throw new ConflictException('Para registrar un reembolso en efectivo debe existir exactamente una caja abierta.')
          }
          cashSessionId = openSessions[0].id
          const openSession = await tx.cashSession.findFirst({
            where: { id: cashSessionId, tenantId, status: 'OPEN' },
            select: { openedAt: true },
          })
          if (!openSession || effectiveAt < openSession.openedAt) {
            throw new ConflictException('El reembolso en efectivo debe registrarse dentro de la caja abierta actual.')
          }
          const sessionLock = await tx.cashSession.updateMany({
            where: { id: cashSessionId, tenantId, status: 'OPEN' },
            data: { totalSales: { increment: 0 } },
          })
          if (sessionLock.count !== 1) {
            throw new ConflictException('La caja se cerró antes de registrar el reembolso.')
          }
        }

        await tx.purchaseReturnRefundReceipt.create({
          data: {
            tenantId,
            settlementId,
            createdByUserId: actorId,
            amount,
            paymentMethod: dto.paymentMethod,
            effectiveAt,
            cashSessionId,
            reference: dto.reference?.trim() || undefined,
            notes: dto.notes?.trim() || undefined,
          },
        })
        const fullReceived = amount >= remaining - 0.001
        await tx.purchaseReturnSettlement.update({
          where: { id: settlementId },
          data: {
            status: fullReceived ? 'SETTLED' : 'PARTIALLY_SETTLED',
            ...(fullReceived ? { settledAt: effectiveAt } : {}),
          },
        })
        if (dto.paymentMethod === 'CASH') {
          await tx.cashMovement.create({
            data: {
              tenantId,
              cashSessionId: cashSessionId!,
              amount,
              type: 'IN',
              description: `Reembolso de proveedor — liquidación ${settlementId}`,
            },
          })
        }
        const result = await tx.purchaseReturnSettlement.findFirst({
          where: { id: settlementId, tenantId },
          include: { receipts: { orderBy: { effectiveAt: 'asc' } } },
        })
        return { result, resourceIds: [settlementId] }
      },
    })
  }

  private async replayRefundSettlement(
    client: Prisma.TransactionClient | PrismaService,
    tenantId: string,
    settlementId: string,
    claim: IdempotencyClaim,
  ) {
    requireIdempotencyResource(claim, 'PURCHASE_RETURN_SETTLEMENT')
    const settlement = await client.purchaseReturnSettlement.findFirst({
      where: { id: settlementId, tenantId },
      include: { receipts: { orderBy: { effectiveAt: 'asc' } } },
    })
    if (!settlement) throw new NotFoundException('El reembolso original ya no está disponible.')
    return settlement
  }

  async applySupplierCredit(
    settlementId: string,
    tenantId: string,
    dto: ApplyPurchaseReturnCreditDto,
    actorId?: string,
    idempotencyKey?: string,
  ) {
    CommercialOperationPolicy.assertEnabled('SUPPLIER_CREDIT_APPLICATIONS')
    const payload = { settlementId, supplierCreditApplication: dto }
    return executeIdempotentTransaction({
      prisma: this.prisma,
      tenantId,
      operation: 'SUPPLIER_CREDIT_APPLICATION',
      resourceType: 'PURCHASE_RETURN_SETTLEMENT',
      key: idempotencyKey,
      payload,
      loadReplay: (client, claim) => this.replayCreditApplication(client, tenantId, settlementId, claim),
      beforeTransaction: async () => {
        if (!Number.isFinite(dto.amount) || dto.amount <= 0) {
          throw new BadRequestException('El importe del crédito debe ser positivo.')
        }
      },
      runTransaction: async (tx) => {
        await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "purchase_return_settlements" WHERE "id" = ${settlementId} AND "tenantId" = ${tenantId} FOR UPDATE
        `
        const settlement = await tx.purchaseReturnSettlement.findFirst({
          where: { id: settlementId, tenantId, type: 'SUPPLIER_CREDIT' },
          include: { purchaseReturn: { include: { purchase: { select: { supplierId: true } } } } },
        })
        if (!settlement) throw new NotFoundException('Crédito de proveedor no encontrado')
        if (settlement.purchaseReturn.status !== 'CONFIRMED') {
          throw new ConflictException('El crédito solo se puede usar después de confirmar la devolución.')
        }
        const purchaseLock = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "purchases" WHERE "id" = ${dto.purchaseId} AND "tenantId" = ${tenantId} FOR UPDATE
        `
        if (purchaseLock.length === 0) throw new NotFoundException('Compra destino no encontrada')
        await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id"
          FROM "purchase_debts"
          WHERE "purchaseId" = ${dto.purchaseId} AND "tenantId" = ${tenantId}
          FOR UPDATE
        `
        const purchase = await tx.purchase.findFirst({
          where: { id: dto.purchaseId, tenantId },
          include: {
            supplier: { select: { id: true } },
            debt: {
              include: {
                installments: {
                  orderBy: [{ dueDate: 'asc' }, { number: 'asc' }],
                  include: {
                    adjustments: { select: { amount: true } },
                    creditApplications: { select: { amount: true } },
                  },
                },
              },
            },
          },
        })
        if (!purchase) throw new NotFoundException('Compra destino no encontrada')
        if (purchase.supplier.id !== settlement.purchaseReturn.purchase.supplierId) {
          throw new BadRequestException('El crédito solo puede aplicarse a una compra del mismo proveedor.')
        }
        if (!purchase.debt || !['PENDING', 'PARTIAL'].includes(purchase.debt.status)) {
          throw new ConflictException('El crédito solo se puede aplicar a una compra que todavía tenga deuda pendiente.')
        }

        const availableCredit = Number(settlement.amount) - Number(settlement.appliedAmount)
        const amount = Math.round(dto.amount * 100) / 100
        if (amount > availableCredit + 0.01 || amount > Number(purchase.debt.balance) + 0.01) {
          throw new BadRequestException('El monto supera el crédito disponible o la deuda pendiente de la compra.')
        }

        let remaining = amount
        for (const installment of purchase.debt.installments) {
          if (remaining <= 0.01) break
          const offsets =
            installment.adjustments.reduce((sum, row) => sum + Number(row.amount), 0) +
            installment.creditApplications.reduce((sum, row) => sum + Number(row.amount), 0)
          const due = Math.max(0, Number(installment.amount) - Number(installment.paidAmount) - offsets)
          const applied = Math.min(due, remaining)
          if (applied <= 0.01) continue
          await tx.purchaseReturnCreditApplication.create({
            data: { tenantId, settlementId, purchaseId: purchase.id, installmentId: installment.id, createdByUserId: actorId, amount: applied },
          })
          const remainingDue = due - applied
          await tx.purchaseDebtInstallment.update({
            where: { id: installment.id },
            data: { status: remainingDue <= 0.01 ? 'PAID' : Number(installment.paidAmount) > 0 ? 'PARTIAL' : 'PENDING' },
          })
          remaining -= applied
        }
        if (remaining > 0.01) {
          await tx.purchaseReturnCreditApplication.create({
            data: { tenantId, settlementId, purchaseId: purchase.id, createdByUserId: actorId, amount: remaining },
          })
        }
        const newBalance = Math.max(0, Number(purchase.debt.balance) - amount)
        await tx.purchaseDebt.update({
          where: { id: purchase.debt.id },
          data: { balance: newBalance, status: newBalance <= 0.01 ? 'PAID' : 'PARTIAL' },
        })
        const newAppliedAmount = Number(settlement.appliedAmount) + amount
        await tx.purchaseReturnSettlement.update({
          where: { id: settlementId },
          data: {
            appliedAmount: newAppliedAmount,
            status: newAppliedAmount >= Number(settlement.amount) - 0.01 ? 'APPLIED' : 'PARTIALLY_APPLIED',
          },
        })
        const result = await tx.purchaseReturnSettlement.findFirst({
          where: { id: settlementId, tenantId }, include: { applications: true },
        })
        return { result, resourceIds: [settlementId] }
      },
      transactionOptions: { timeout: 15_000 },
    })
  }

  private async replayCreditApplication(
    client: Prisma.TransactionClient | PrismaService,
    tenantId: string,
    settlementId: string,
    claim: IdempotencyClaim,
  ) {
    requireIdempotencyResource(claim, 'PURCHASE_RETURN_SETTLEMENT')
    const settlement = await client.purchaseReturnSettlement.findFirst({
      where: { id: settlementId, tenantId }, include: { applications: true },
    })
    if (!settlement) throw new NotFoundException('La aplicación de crédito original ya no está disponible.')
    return settlement
  }
}
