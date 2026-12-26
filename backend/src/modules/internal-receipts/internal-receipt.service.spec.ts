jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}))
jest.mock('../sale/services/sale.service', () => ({
  SaleService: class SaleService {},
}))

import { ConflictException, NotFoundException } from '@nestjs/common'
import { InternalReceiptService } from './internal-receipt.service'

describe('InternalReceiptService concurrency and audit safety', () => {
  const tx: any = {
    $queryRaw: jest.fn(),
    company: {
      findFirst: jest.fn(),
    },
    internalReceipt: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
    },
  }
  const prisma: any = {
    $transaction: jest.fn((callback: (client: any) => unknown) => callback(tx)),
    internalReceipt: {
      findFirst: jest.fn(),
      updateMany: jest.fn(),
      delete: jest.fn(),
    },
  }
  const companyService = { findOne: jest.fn() }
  const customerService = { findOne: jest.fn() }
  const saleService = { findOne: jest.fn() }
  let service: InternalReceiptService

  beforeEach(() => {
    jest.resetAllMocks()
    prisma.$transaction.mockImplementation((callback: (client: any) => unknown) => callback(tx))
    service = new InternalReceiptService(
      prisma,
      companyService as any,
      customerService as any,
      saleService as any,
    )
    companyService.findOne.mockResolvedValue({
      id: 'comp-1',
      legalName: 'Empresa SA',
      address: 'Calle 1',
      city: 'Asunción',
      taxId: '80000000-1',
    })
    saleService.findOne.mockResolvedValue({
      id: 'sale-1',
      saleDate: new Date('2026-12-01T10:00:00Z'),
      status: 'COMPLETED',
      total: 10000,
      items: [],
    })
    tx.$queryRaw.mockResolvedValue([{ id: 'comp-1' }])
    tx.company.findFirst.mockResolvedValue({ id: 'comp-1' })
    tx.internalReceipt.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ docNumber: 7 })
    tx.internalReceipt.create.mockImplementation(async ({ data }: any) => ({ id: 'rec-1', ...data }))
  })

  it('locks companies FOR UPDATE and checks existing receipt inside transaction before assigning docNumber', async () => {
    const order: string[] = []
    tx.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
      const sql = Array.from(strings).join('?')
      expect(sql).not.toContain('"tenantId"')
      order.push('lock_company')
      return [{ id: 'comp-1' }]
    })
    tx.company.findFirst.mockImplementation(async () => {
      order.push('verify_company_tenant')
      return { id: 'comp-1' }
    })
    tx.internalReceipt.findFirst
      .mockReset()
      .mockImplementationOnce(async () => {
        order.push('check_existing')
        return null
      })
      .mockImplementationOnce(async () => {
        order.push('find_last')
        return { docNumber: 7 }
      })
    tx.internalReceipt.create.mockImplementation(async ({ data }: any) => {
      order.push('create')
      return { id: 'rec-1', ...data }
    })

    const created = await service.create('tenant-1', {
      companyId: 'comp-1',
      saleId: 'sale-1',
    } as any)

    expect(order).toEqual(['lock_company', 'verify_company_tenant', 'check_existing', 'find_last', 'create'])
    expect(tx.company.findFirst).toHaveBeenCalledWith({
      where: { id: 'comp-1', tenants: { some: { id: 'tenant-1' } } },
      select: { id: true },
    })
    expect(created.docNumber).toBe(8)
    expect(tx.internalReceipt.findFirst).toHaveBeenNthCalledWith(1, {
      where: { saleId: 'sale-1', tenantId: 'tenant-1' },
      select: { id: true, docNumber: true },
    })
    expect(tx.internalReceipt.findFirst).toHaveBeenNthCalledWith(2, {
      where: { companyId: 'comp-1', tenantId: 'tenant-1' },
      orderBy: { docNumber: 'desc' },
      select: { docNumber: true },
    })
  })

  it('rejects cross-tenant sale with NotFoundException before querying internalReceipt', async () => {
    saleService.findOne.mockRejectedValue(new NotFoundException('Venta no encontrada'))

    await expect(
      service.create('tenant-a', { companyId: 'comp-a', saleId: 'sale-b' } as any),
    ).rejects.toBeInstanceOf(NotFoundException)

    expect(tx.internalReceipt.findFirst).not.toHaveBeenCalled()
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('uses conditional updateMany when voiding a receipt', async () => {
    prisma.internalReceipt.updateMany.mockResolvedValue({ count: 0 })
    prisma.internalReceipt.findFirst.mockResolvedValue({ id: 'rec-1', voided: true })

    await expect(service.void('rec-1', 'tenant-1', 'Error')).rejects.toBeInstanceOf(ConflictException)
    expect(prisma.internalReceipt.updateMany).toHaveBeenCalledWith({
      where: { id: 'rec-1', tenantId: 'tenant-1', voided: false },
      data: expect.objectContaining({ voided: true, voidedReason: 'Error' }),
    })
  })

  it('forbids hard-deleting receipts to preserve numbering continuity', async () => {
    prisma.internalReceipt.findFirst.mockResolvedValue({ id: 'rec-1', voided: false })

    await expect(service.remove('rec-1', 'tenant-1')).rejects.toBeInstanceOf(ConflictException)
    expect(prisma.internalReceipt.delete).not.toHaveBeenCalled()
  })

  it('supports findAll pagination and throws NotFoundException on missing findOne', async () => {
    prisma.internalReceipt.findMany = jest.fn().mockResolvedValue([{ id: 'rec-1' }])
    prisma.internalReceipt.count = jest.fn().mockResolvedValue(1)

    await expect(
      service.findAll('tenant-1', { page: 2, limit: 10, voided: false } as any),
    ).resolves.toEqual({ items: [{ id: 'rec-1' }], total: 1, page: 2, limit: 10 })

    prisma.internalReceipt.findFirst.mockResolvedValueOnce(null)
    await expect(service.findOne('missing', 'tenant-1')).rejects.toBeInstanceOf(NotFoundException)
  })
})
