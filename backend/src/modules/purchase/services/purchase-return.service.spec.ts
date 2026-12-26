jest.mock('../../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}))

import { ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common'
import { PurchaseReturnService } from './purchase-return.service'

describe('PurchaseReturnService temporary protection', () => {
  const originalValue = process.env.POSENGINE_ENABLE_PURCHASE_RETURNS
  const prisma = { $transaction: jest.fn() }
  const service = new PurchaseReturnService(prisma as any)

  beforeEach(() => {
    delete process.env.POSENGINE_ENABLE_PURCHASE_RETURNS
    jest.clearAllMocks()
  })

  afterAll(() => {
    if (originalValue === undefined) delete process.env.POSENGINE_ENABLE_PURCHASE_RETURNS
    else process.env.POSENGINE_ENABLE_PURCHASE_RETURNS = originalValue
  })

  it('blocks draft creation at the service boundary before any database call', async () => {
    await expect(service.create('tenant-1', {} as any)).rejects.toBeInstanceOf(ServiceUnavailableException)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('blocks confirmation at the service boundary before any database call', async () => {
    await expect(service.confirm('return-1', 'tenant-1')).rejects.toBeInstanceOf(ServiceUnavailableException)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('blocks cancellation at the service boundary before any database call', async () => {
    await expect(service.cancel('return-1', 'tenant-1')).rejects.toBeInstanceOf(ServiceUnavailableException)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })
})

describe('PurchaseReturnService lock ordering', () => {
  const originalReturns = process.env.POSENGINE_ENABLE_PURCHASE_RETURNS
  const originalCredits = process.env.POSENGINE_ENABLE_SUPPLIER_CREDIT_APPLICATIONS

  const tx: any = {
    $queryRaw: jest.fn(),
    purchaseReturn: { findFirst: jest.fn(), updateMany: jest.fn() },
    purchaseItem: { findMany: jest.fn() },
    stockMovement: { create: jest.fn() },
    purchaseDebt: { findFirst: jest.fn(), update: jest.fn() },
    purchaseDebtAdjustment: { create: jest.fn() },
    purchaseDebtInstallment: { update: jest.fn() },
    purchase: { findFirst: jest.fn(), updateMany: jest.fn() },
    purchaseReturnSettlement: { findFirst: jest.fn(), update: jest.fn() },
    purchaseReturnCreditApplication: { create: jest.fn() },
  }
  const prisma: any = {
    $transaction: jest.fn((callback: (client: any) => unknown) => callback(tx)),
  }
  const service = new PurchaseReturnService(prisma)

  beforeEach(() => {
    process.env.POSENGINE_ENABLE_PURCHASE_RETURNS = 'true'
    process.env.POSENGINE_ENABLE_SUPPLIER_CREDIT_APPLICATIONS = 'true'
    jest.resetAllMocks()
    prisma.$transaction.mockImplementation((callback: (client: any) => unknown) => callback(tx))
  })

  afterAll(() => {
    if (originalReturns === undefined) delete process.env.POSENGINE_ENABLE_PURCHASE_RETURNS
    else process.env.POSENGINE_ENABLE_PURCHASE_RETURNS = originalReturns
    if (originalCredits === undefined) delete process.env.POSENGINE_ENABLE_SUPPLIER_CREDIT_APPLICATIONS
    else process.env.POSENGINE_ENABLE_SUPPLIER_CREDIT_APPLICATIONS = originalCredits
  })

  it('locks purchase_debts FOR UPDATE before reading purchaseDebt in confirm()', async () => {
    const order: string[] = []
    tx.purchaseReturn.findFirst
      .mockResolvedValueOnce({ purchaseId: 'purchase-1' })
      .mockResolvedValueOnce({
        id: 'return-1',
        purchaseId: 'purchase-1',
        status: 'PENDING',
        total: 50,
        items: [{ purchaseItemId: 'pi-1', productId: 'prod-1', quantity: 1, product: { id: 'prod-1', name: 'Item' } }],
        purchase: { status: 'RECEIVED', invoiceNumber: '001' },
      })
      .mockResolvedValueOnce({ id: 'return-1', status: 'CONFIRMED' })
    tx.purchaseItem.findMany.mockResolvedValue([
      { id: 'pi-1', quantity: 2, returnItems: [] },
    ])
    tx.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
      const sql = strings.join(' ')
      if (sql.includes('FROM "purchases"')) {
        order.push('lock_purchase')
        return [{ id: 'purchase-1' }]
      }
      if (sql.includes('UPDATE "products"')) {
        order.push('update_stock')
        return [{ stock: 9 }]
      }
      if (sql.includes('FROM "purchase_debts"')) {
        order.push('lock_debt')
        return [{ id: 'debt-1' }]
      }
      return []
    })
    tx.purchaseDebt.findFirst.mockImplementation(async () => {
      order.push('read_debt')
      return { id: 'debt-1', balance: 100, installments: [] }
    })
    tx.purchaseReturn.updateMany.mockResolvedValue({ count: 1 })

    await service.confirm('return-1', 'tenant-1')

    expect(order).toEqual(['lock_purchase', 'update_stock', 'lock_debt', 'read_debt'])
  })

  it('locks purchase_debts FOR UPDATE before reading purchase.debt in applySupplierCredit()', async () => {
    const order: string[] = []
    tx.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
      const sql = strings.join(' ')
      if (sql.includes('FROM "purchase_return_settlements"')) {
        order.push('lock_settlement')
        return [{ id: 'settle-1' }]
      }
      if (sql.includes('FROM "purchases"')) {
        order.push('lock_purchase')
        return [{ id: 'purchase-2' }]
      }
      if (sql.includes('FROM "purchase_debts"')) {
        order.push('lock_debt')
        return [{ id: 'debt-2' }]
      }
      return []
    })
    tx.purchaseReturnSettlement.findFirst
      .mockResolvedValueOnce({
        id: 'settle-1',
        amount: 100,
        appliedAmount: 0,
        purchaseReturn: { status: 'CONFIRMED', purchase: { supplierId: 'sup-1' } },
      })
      .mockResolvedValueOnce({ id: 'settle-1', applications: [] })
    tx.purchase.findFirst.mockImplementation(async () => {
      order.push('read_purchase_and_debt')
      return {
        id: 'purchase-2',
        supplier: { id: 'sup-1' },
        debt: { id: 'debt-2', status: 'PENDING', balance: 80, installments: [] },
      }
    })

    await service.applySupplierCredit('settle-1', 'tenant-1', {
      purchaseId: 'purchase-2',
      amount: 50,
    } as any)

    expect(order).toEqual(['lock_settlement', 'lock_purchase', 'lock_debt', 'read_purchase_and_debt'])
    expect(tx.purchaseDebt.update).toHaveBeenCalledWith({
      where: { id: 'debt-2' },
      data: { balance: 30, status: 'PARTIAL' },
    })
  })

  it('paginates findAll() while preserving array response format', async () => {
    prisma.purchaseReturn = { findMany: jest.fn().mockResolvedValue([{ id: 'ret-1' }]) }

    const rows = await service.findAll('tenant-1', undefined, undefined, 2, 50)

    expect(rows).toEqual([{ id: 'ret-1' }])
    expect(prisma.purchaseReturn.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 50, take: 50 }),
    )
  })

  it('handles cancel() success, 404, and 409 when feature flag is enabled', async () => {
    prisma.purchaseReturn = {
      updateMany: jest.fn(),
      findFirst: jest.fn(),
    }

    prisma.purchaseReturn.updateMany.mockResolvedValueOnce({ count: 1 })
    prisma.purchaseReturn.findFirst.mockResolvedValueOnce({ id: 'ret-1', status: 'CANCELLED' })
    await expect(service.cancel('ret-1', 'tenant-1')).resolves.toEqual({
      id: 'ret-1',
      status: 'CANCELLED',
    })

    prisma.purchaseReturn.updateMany.mockResolvedValueOnce({ count: 0 })
    prisma.purchaseReturn.findFirst.mockResolvedValueOnce(null)
    await expect(service.cancel('missing', 'tenant-1')).rejects.toBeInstanceOf(NotFoundException)

    prisma.purchaseReturn.updateMany.mockResolvedValueOnce({ count: 0 })
    prisma.purchaseReturn.findFirst.mockResolvedValueOnce({ id: 'ret-1' })
    await expect(service.cancel('ret-1', 'tenant-1')).rejects.toBeInstanceOf(ConflictException)
  })
})
