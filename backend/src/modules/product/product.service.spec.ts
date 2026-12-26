jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}))
jest.mock('../../generated/prisma/client', () => ({
  Prisma: {},
}))

import { ConflictException, NotFoundException } from '@nestjs/common'
import { ProductService } from './product.service'
import { StockMovementType, UnitType } from '../../generated/prisma/enums'

describe('ProductService transactional SKU, create, and update', () => {
  const tx: any = {
    $executeRaw: jest.fn(),
    $queryRaw: jest.fn(),
    category: { findFirst: jest.fn(), findUnique: jest.fn() },
    subcategory: { findFirst: jest.fn() },
    supplier: { findFirst: jest.fn() },
    product: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
  }
  const prisma: any = {
    $transaction: jest.fn((callback: (client: any) => unknown) => callback(tx)),
  }
  const stockMovementService = {
    registerInitial: jest.fn(),
    registerManual: jest.fn(),
  }
  let service: ProductService

  beforeEach(() => {
    jest.resetAllMocks()
    prisma.$transaction.mockImplementation((callback: (client: any) => unknown) => callback(tx))
    service = new ProductService(prisma, stockMovementService as any)
    tx.$executeRaw.mockResolvedValue(1)
    tx.category.findFirst.mockResolvedValue({ id: 'cat-1', name: 'Bebidas' })
    tx.category.findUnique.mockResolvedValue({ id: 'cat-1', name: '123 !!!' })
    tx.product.findFirst.mockResolvedValue(null)
    tx.product.create.mockImplementation(async ({ data }: any) => ({ id: 'prod-1', ...data }))
    tx.product.findUnique.mockResolvedValue({ id: 'prod-1', stock: 5 })
    tx.$queryRaw.mockResolvedValue([{ max_seq: '42' }])
  })

  it('generates SKU inside transaction using advisory lock, MAX+1 suffix, and PRD fallback', async () => {
    const result = await service.create('tenant-1', {
      categoryId: 'cat-1',
      name: 'Agua Mineral',
      price: 5000,
      stock: 5,
    } as any)

    expect(result).toEqual({ id: 'prod-1', stock: 5 })
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1)
    expect(tx.product.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        sku: 'PRD-00043',
      }),
    })
    expect(stockMovementService.registerInitial).toHaveBeenCalledWith(
      'tenant-1',
      'prod-1',
      5,
      tx,
    )
  })

  it('never writes raw stock in update when stock matches locked row', async () => {
    tx.$queryRaw.mockResolvedValue([{ id: 'prod-1' }])
    tx.product.findFirst
      .mockResolvedValueOnce({
        id: 'prod-1',
        tenantId: 'tenant-1',
        name: 'Producto',
        unitType: UnitType.UNIT,
        stock: 10,
        stockMinimum: 1,
        imageUrl: null,
      })
      .mockResolvedValue(null)
    tx.product.update.mockResolvedValue({ id: 'prod-1' })

    await service.update('prod-1', 'tenant-1', { name: 'Nuevo Nombre', stock: 10 } as any)

    const updateArgs = tx.product.update.mock.calls[0][0]
    expect(updateArgs.data).not.toHaveProperty('stock')
    expect(stockMovementService.registerManual).not.toHaveBeenCalled()
  })

  it('updates metadata (including unitType) before calling registerManual inside transaction when stock changes', async () => {
    const order: string[] = []
    tx.$queryRaw.mockImplementation(async () => {
      order.push('lock_product')
      return [{ id: 'prod-1' }]
    })
    tx.product.findFirst.mockResolvedValue({
      id: 'prod-1',
      tenantId: 'tenant-1',
      name: 'Queso',
      unitType: UnitType.UNIT,
      stock: 10,
      stockMinimum: 0,
      imageUrl: null,
    })
    tx.product.update.mockImplementation(async () => {
      order.push('update_metadata')
      return { id: 'prod-1' }
    })
    stockMovementService.registerManual.mockImplementation(async () => {
      order.push('register_manual')
      return {}
    })

    await service.update(
      'prod-1',
      'tenant-1',
      { unitType: UnitType.KG, stock: 12.5 } as any,
      'Conteo físico',
    )

    expect(order).toEqual(['lock_product', 'update_metadata', 'register_manual'])
    expect(tx.product.update.mock.calls[0][0].data).not.toHaveProperty('stock')
    expect(stockMovementService.registerManual).toHaveBeenCalledWith(
      'tenant-1',
      {
        productId: 'prod-1',
        type: StockMovementType.MANUAL,
        quantity: 2.5,
        notes: 'Conteo físico',
      },
      tx,
    )
  })

  it('rejects cross-tenant categoryId in update()', async () => {
    tx.$queryRaw.mockResolvedValue([{ id: 'prod-1' }])
    tx.product.findFirst.mockResolvedValue({
      id: 'prod-1',
      tenantId: 'tenant-1',
      categoryId: 'cat-1',
      name: 'Producto',
      unitType: UnitType.UNIT,
      stock: 10,
      stockMinimum: 0,
      imageUrl: null,
    })
    tx.category.findFirst.mockResolvedValue(null)

    await expect(
      service.update('prod-1', 'tenant-1', { categoryId: 'cat-other-tenant' } as any),
    ).rejects.toBeInstanceOf(NotFoundException)

    expect(tx.category.findFirst).toHaveBeenCalledWith({
      where: { id: 'cat-other-tenant', tenantId: 'tenant-1' },
      select: { id: true },
    })
    expect(tx.product.update).not.toHaveBeenCalled()
  })

  it('rejects cross-tenant or mismatched subcategoryId in update()', async () => {
    tx.$queryRaw.mockResolvedValue([{ id: 'prod-1' }])
    tx.product.findFirst.mockResolvedValue({
      id: 'prod-1',
      tenantId: 'tenant-1',
      categoryId: 'cat-1',
      name: 'Producto',
      unitType: UnitType.UNIT,
      stock: 10,
      stockMinimum: 0,
      imageUrl: null,
    })
    tx.subcategory.findFirst.mockResolvedValue(null)

    await expect(
      service.update('prod-1', 'tenant-1', { subcategoryId: 'sub-other-tenant' } as any),
    ).rejects.toBeInstanceOf(NotFoundException)

    expect(tx.subcategory.findFirst).toHaveBeenCalledWith({
      where: { id: 'sub-other-tenant', categoryId: 'cat-1', tenantId: 'tenant-1' },
      select: { id: true },
    })
    expect(tx.product.update).not.toHaveBeenCalled()
  })

  it('rejects duplicate name, barcode, or sku on create()', async () => {
    tx.product.findFirst.mockResolvedValueOnce({ id: 'dup-name' })
    await expect(
      service.create('tenant-1', { categoryId: 'cat-1', name: 'Dup', price: 100 } as any),
    ).rejects.toBeInstanceOf(ConflictException)

    tx.product.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'dup-barcode' })
    await expect(
      service.create('tenant-1', { categoryId: 'cat-1', name: 'Ok', barcode: '123', price: 100 } as any),
    ).rejects.toBeInstanceOf(ConflictException)

    tx.product.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'dup-sku' })
    await expect(
      service.create('tenant-1', { categoryId: 'cat-1', name: 'Ok', sku: 'SKU-1', price: 100 } as any),
    ).rejects.toBeInstanceOf(ConflictException)
  })

  it('supports findOne, findByBarcode, findAll, activate, deactivate, and remove', async () => {
    prisma.product = {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    }

    prisma.product.findFirst.mockResolvedValueOnce(null)
    await expect(service.findOne('missing', 'tenant-1')).rejects.toBeInstanceOf(NotFoundException)

    prisma.product.findFirst.mockResolvedValueOnce({ id: 'p1', barcode: '789' })
    await expect(service.findByBarcode('789', 'tenant-1')).resolves.toEqual({ id: 'p1', barcode: '789' })

    prisma.product.findMany.mockResolvedValueOnce([{ id: 'p1' }])
    prisma.product.count.mockResolvedValueOnce(1)
    await expect(
      service.findAll('tenant-1', { page: 1, limit: 10, skip: 0 } as any),
    ).resolves.toEqual({ items: [{ id: 'p1' }], total: 1, page: 1, limit: 10 })

    prisma.product.findFirst.mockResolvedValueOnce({ id: 'p1' })
    prisma.product.update.mockResolvedValueOnce({ id: 'p1', isActive: false })
    await expect(service.deactivate('p1', 'tenant-1')).resolves.toEqual({ id: 'p1', isActive: false })

    prisma.product.findFirst.mockResolvedValueOnce({ id: 'p1' })
    prisma.product.update.mockResolvedValueOnce({ id: 'p1', isActive: true })
    await expect(service.activate('p1', 'tenant-1')).resolves.toEqual({ id: 'p1', isActive: true })

    prisma.product.findFirst.mockResolvedValueOnce({ id: 'p1' })
    prisma.product.update.mockResolvedValueOnce({ id: 'p1', isActive: false })
    await expect(service.remove('p1', 'tenant-1')).resolves.toEqual({
      message: 'Producto eliminado correctamente',
    })
    expect(prisma.product.update).toHaveBeenLastCalledWith({
      where: { id: 'p1' },
      data: { isActive: false },
    })
    expect(prisma.product.delete).not.toHaveBeenCalled()
  })
})
