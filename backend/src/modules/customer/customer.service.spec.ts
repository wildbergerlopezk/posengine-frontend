jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}))

import { ConflictException } from '@nestjs/common'
import { CustomerService } from './customer.service'

describe('CustomerService list ordering, credit count, and soft delete', () => {
  const prisma: any = {
    customer: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      count: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
  }
  const service = new CustomerService(prisma)

  beforeEach(() => {
    jest.resetAllMocks()
  })

  it('returns deterministic ordering and global creditEnabledCount in findAll()', async () => {
    prisma.customer.findMany.mockResolvedValue([{ id: 'c1', name: 'Ana' }])
    prisma.customer.count
      .mockResolvedValueOnce(19367)
      .mockResolvedValueOnce(4120)

    const result = await service.findAll('tenant-1', { page: 2, limit: 15 } as any)

    expect(prisma.customer.findMany).toHaveBeenCalledWith({
      where: { tenantId: 'tenant-1', isActive: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      skip: 15,
      take: 15,
    })
    expect(prisma.customer.count).toHaveBeenNthCalledWith(2, {
      where: { tenantId: 'tenant-1', isActive: true, creditEnabled: true },
    })
    expect(result).toEqual({
      items: [{ id: 'c1', name: 'Ana' }],
      total: 19367,
      page: 2,
      limit: 15,
      creditEnabledCount: 4120,
    })
  })

  it('filters checkDuplicates() by isActive: true so soft-deleted customers do not block recreation', async () => {
    prisma.customer.findFirst.mockResolvedValue(null)
    prisma.customer.create.mockResolvedValue({ id: 'c2', name: 'Ana' })

    await service.create('tenant-1', {
      name: 'Ana',
      documentNumber: '1234567',
      taxId: '1234567-8',
      email: 'ana@example.com',
      phone: '0981123456',
    } as any)

    expect(prisma.customer.findFirst).toHaveBeenCalledTimes(4)
    for (const [args] of prisma.customer.findFirst.mock.calls) {
      expect(args.where).toMatchObject({ tenantId: 'tenant-1', isActive: true })
    }
  })

  it('performs soft delete instead of hard delete in remove() when debt is zero', async () => {
    prisma.customer.findFirst.mockResolvedValue({ id: 'c1', isActive: true, currentDebt: 0 })
    prisma.customer.update.mockResolvedValue({ id: 'c1', isActive: false })

    await expect(service.remove('c1', 'tenant-1')).resolves.toEqual({ id: 'c1', isActive: false })
    expect(prisma.customer.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: { isActive: false },
    })
    expect(prisma.customer.delete).not.toHaveBeenCalled()
  })

  it('blocks soft delete in remove() when customer still has pending currentDebt', async () => {
    prisma.customer.findFirst.mockResolvedValue({ id: 'c1', isActive: true, currentDebt: 150000 })

    await expect(service.remove('c1', 'tenant-1')).rejects.toBeInstanceOf(ConflictException)
    expect(prisma.customer.update).not.toHaveBeenCalled()
    expect(prisma.customer.delete).not.toHaveBeenCalled()
  })
})
