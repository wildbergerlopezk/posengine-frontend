jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}))
jest.mock('../../generated/prisma/client', () => ({
  Prisma: { QueryMode: { insensitive: 'insensitive' } },
}))

import { NotFoundException } from '@nestjs/common'
import { ProductRequestStatus } from '../../generated/prisma/enums'
import {
  ProductRequestService,
  normalizeProductRequestName,
} from './product-request.service'

describe('ProductRequestService', () => {
  const prisma = {
    productRequest: {
      findMany: jest.fn(),
      count: jest.fn(),
      groupBy: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
  }
  const service = new ProductRequestService(prisma as any)

  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('normalizes product names consistently', () => {
    expect(normalizeProductRequestName('  Aceite   20W50  1L ')).toBe('aceite 20w50 1l')
  })

  it('lists requests ordered by count with status totals', async () => {
    prisma.productRequest.findMany.mockResolvedValue([{ id: 'r1', name: 'Aceite', requestCount: 4 }])
    prisma.productRequest.count.mockResolvedValue(1)
    prisma.productRequest.groupBy.mockResolvedValue([
      { status: ProductRequestStatus.PENDING, _count: { _all: 3 } },
      { status: ProductRequestStatus.PURCHASED, _count: { _all: 2 } },
    ])

    const result = await service.findAll('tenant-a', {
      status: ProductRequestStatus.PENDING,
      page: 1,
      limit: 20,
    })

    expect(result.counts).toEqual({ pending: 3, purchased: 2, dismissed: 0 })
    expect(prisma.productRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: 'tenant-a', status: ProductRequestStatus.PENDING },
        orderBy: [{ requestCount: 'desc' }, { lastRequestedAt: 'desc' }, { id: 'desc' }],
      }),
    )
  })

  it('creates a new pending request when no matching pending request exists', async () => {
    prisma.productRequest.findFirst.mockResolvedValue(null)
    prisma.productRequest.create.mockResolvedValue({
      id: 'r1',
      name: 'Filtro de aire CG',
      normalizedName: 'filtro de aire cg',
      requestCount: 1,
      status: ProductRequestStatus.PENDING,
    })

    const result = await service.create('tenant-a', 'user-1', {
      name: '  Filtro de aire CG  ',
      notes: 'Modelo 2024',
    })

    expect(result.merged).toBe(false)
    expect(prisma.productRequest.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: 'tenant-a',
          name: 'Filtro de aire CG',
          normalizedName: 'filtro de aire cg',
          notes: 'Modelo 2024',
          requestCount: 1,
          createdByUserId: 'user-1',
        }),
      }),
    )
  })

  it('increments existing pending request when normalized name matches', async () => {
    prisma.productRequest.findFirst.mockResolvedValue({
      id: 'r-existing',
      notes: 'Cliente Juan',
    })
    prisma.productRequest.update.mockResolvedValue({
      id: 'r-existing',
      requestCount: 2,
      notes: 'Cliente Juan · Cliente Ana',
    })

    const result = await service.create('tenant-a', 'user-2', {
      name: 'filtro  de  aire cg',
      notes: 'Cliente Ana',
    })

    expect(result.merged).toBe(true)
    expect(prisma.productRequest.create).not.toHaveBeenCalled()
    expect(prisma.productRequest.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'r-existing' },
        data: expect.objectContaining({
          requestCount: { increment: 1 },
          notes: 'Cliente Juan · Cliente Ana',
        }),
      }),
    )
  })

  it('enforces tenant ownership on increment, update and delete', async () => {
    prisma.productRequest.findFirst.mockResolvedValue(null)

    await expect(service.increment('r-other', 'tenant-a')).rejects.toBeInstanceOf(NotFoundException)
    await expect(
      service.update('r-other', 'tenant-a', { status: ProductRequestStatus.PURCHASED }),
    ).rejects.toBeInstanceOf(NotFoundException)
    await expect(service.remove('r-other', 'tenant-a')).rejects.toBeInstanceOf(NotFoundException)
  })

  it('updates status and deletes owned request', async () => {
    prisma.productRequest.findFirst.mockResolvedValue({ id: 'r-1' })
    prisma.productRequest.update.mockResolvedValue({
      id: 'r-1',
      status: ProductRequestStatus.PURCHASED,
    })
    prisma.productRequest.delete.mockResolvedValue({ id: 'r-1' })

    const updated = await service.update('r-1', 'tenant-a', {
      status: ProductRequestStatus.PURCHASED,
    })
    expect(updated.status).toBe(ProductRequestStatus.PURCHASED)

    const removed = await service.remove('r-1', 'tenant-a')
    expect(removed).toEqual({ deleted: true, id: 'r-1' })
  })
})
