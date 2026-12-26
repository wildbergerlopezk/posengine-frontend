jest.mock('../../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}))
jest.mock('../../../generated/prisma/client', () => ({
  Prisma: {},
}))
jest.mock('../../product/product.service', () => ({
  ProductService: class ProductService {},
}))

import { ConflictException } from '@nestjs/common'
import { PurchaseService } from './purchase.service'

describe('PurchaseService.create server total and cash session sync', () => {
  const tx: any = {
    cashSession: { updateMany: jest.fn(), update: jest.fn() },
    purchase: { create: jest.fn(), findFirst: jest.fn() },
    purchaseItem: { create: jest.fn() },
  }
  const prisma: any = {
    purchase: { findFirst: jest.fn(), findUnique: jest.fn() },
    $transaction: jest.fn((callback: (client: any) => unknown) => callback(tx)),
  }
  const stockMovementService = { registerPurchase: jest.fn() }
  const purchaseValidationService = { validateCreatePurchase: jest.fn() }
  const purchaseDebtService = { createForPurchase: jest.fn() }
  const service = new PurchaseService(
    prisma,
    stockMovementService as any,
    purchaseValidationService as any,
    purchaseDebtService as any,
  )

  beforeEach(() => {
    jest.resetAllMocks()
    prisma.$transaction.mockImplementation((callback: (client: any) => unknown) => callback(tx))
    tx.cashSession.updateMany.mockResolvedValue({ count: 1 })
    tx.purchase.create.mockImplementation(async ({ data }: any) => ({ id: 'pur-1', ...data }))
    tx.purchaseItem.create.mockResolvedValue({ id: 'item-1' })
    tx.purchase.findFirst.mockResolvedValue({ id: 'pur-1' })
    purchaseValidationService.validateCreatePurchase.mockResolvedValue({
      productIds: ['prod-1'],
      calculatedTotal: 10000,
    })
  })

  it('persists server-calculated total and increments cashSession.totalPurchases for CASH purchases', async () => {
    await service.create('tenant-1', 'cash-1', {
      supplierId: 'sup-1',
      invoiceNumber: '001-001-0000001',
      purchaseDate: '2026-12-26',
      paymentType: 'CASH',
      total: 10000.9,
      items: [{ productId: 'prod-1', quantity: 2, unitCost: 5000 }],
    } as any)

    expect(tx.purchase.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ total: 10000 }),
    })
    expect(tx.cashSession.update).toHaveBeenCalledWith({
      where: { id: 'cash-1' },
      data: { totalPurchases: { increment: 10000 } },
    })
  })

  it('uses server total for debt and does not increment cashSession.totalPurchases for CREDIT purchases', async () => {
    await service.create('tenant-1', 'cash-1', {
      supplierId: 'sup-1',
      invoiceNumber: '001-001-0000002',
      purchaseDate: '2026-12-26',
      paymentType: 'CREDIT',
      total: 9999.5,
      debt: { scheduleType: 'NONE', dueDate: '2027-01-26' },
      items: [{ productId: 'prod-1', quantity: 2, unitCost: 5000 }],
    } as any)

    expect(purchaseDebtService.createForPurchase).toHaveBeenCalledWith(
      tx,
      'tenant-1',
      'pur-1',
      10000,
      { scheduleType: 'NONE', dueDate: '2027-01-26' },
    )
    expect(tx.cashSession.update).not.toHaveBeenCalled()
  })

  it('generates sequential invoice numbers and enforces a retry cap on collisions', async () => {
    prisma.purchase.findFirst.mockResolvedValueOnce({ invoiceNumber: '001-001-0000041' })
    prisma.purchase.findUnique.mockResolvedValueOnce(null)

    await expect(service.generateInvoiceNumber('tenant-1')).resolves.toEqual({
      invoiceNumber: '001-001-0000042',
    })

    prisma.purchase.findFirst.mockResolvedValueOnce({ invoiceNumber: '001-001-9999999' })
    prisma.purchase.findUnique.mockResolvedValue({ id: 'always-collides' })

    await expect(service.generateInvoiceNumber('tenant-1')).rejects.toBeInstanceOf(ConflictException)
    expect(prisma.purchase.findUnique).toHaveBeenCalledTimes(26)
  })
})
