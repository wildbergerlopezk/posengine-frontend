jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}))

import { ConflictException } from '@nestjs/common'
import { CategoryService } from './category.service'

describe('CategoryService _count optimization', () => {
  const prisma: any = {
    category: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
  }
  const service = new CategoryService(prisma)

  beforeEach(() => {
    jest.resetAllMocks()
  })

  it('uses _count instead of loading all products in findOne()', async () => {
    prisma.category.findFirst.mockResolvedValue({
      id: 'cat-1',
      name: 'Bebidas',
      subcategories: [],
      _count: { products: 0, subcategories: 0 },
    })

    await service.findOne('cat-1', 'tenant-1')

    expect(prisma.category.findFirst).toHaveBeenCalledWith({
      where: { id: 'cat-1', tenantId: 'tenant-1' },
      include: {
        subcategories: true,
        _count: { select: { products: true, subcategories: true } },
      },
    })
  })

  it('blocks remove() using _count without loading products', async () => {
    prisma.category.findFirst.mockResolvedValue({
      id: 'cat-1',
      subcategories: [],
      _count: { products: 5, subcategories: 0 },
    })

    await expect(service.remove('cat-1', 'tenant-1')).rejects.toBeInstanceOf(ConflictException)
    expect(prisma.category.delete).not.toHaveBeenCalled()
  })

  it('supports create, findAll, update, and remove when empty', async () => {
    prisma.category.findUnique.mockResolvedValueOnce({ id: 'dup' })
    await expect(service.create('tenant-1', { name: 'Dup' })).rejects.toBeInstanceOf(ConflictException)

    prisma.category.findUnique.mockResolvedValueOnce(null)
    prisma.category.create.mockResolvedValueOnce({ id: 'cat-2', name: 'Snacks' })
    await expect(service.create('tenant-1', { name: 'Snacks' })).resolves.toEqual({
      id: 'cat-2',
      name: 'Snacks',
    })

    prisma.category.findMany.mockResolvedValueOnce([{ id: 'cat-2' }])
    prisma.category.count.mockResolvedValueOnce(1)
    await expect(
      service.findAll('tenant-1', { page: 1, limit: 10, skip: 0 } as any),
    ).resolves.toEqual({ items: [{ id: 'cat-2' }], total: 1, page: 1, limit: 10 })

    prisma.category.findFirst
      .mockResolvedValueOnce({ id: 'cat-2', _count: { products: 0, subcategories: 0 } })
      .mockResolvedValueOnce({ id: 'other' })
    await expect(service.update('cat-2', 'tenant-1', { name: 'Dup' })).rejects.toBeInstanceOf(
      ConflictException,
    )

    prisma.category.findFirst
      .mockResolvedValueOnce({ id: 'cat-2', _count: { products: 0, subcategories: 0 } })
      .mockResolvedValueOnce(null)
    prisma.category.update.mockResolvedValueOnce({ id: 'cat-2', name: 'Snacks 2' })
    await expect(service.update('cat-2', 'tenant-1', { name: 'Snacks 2' })).resolves.toEqual({
      id: 'cat-2',
      name: 'Snacks 2',
    })

    prisma.category.findFirst.mockResolvedValueOnce({
      id: 'cat-2',
      _count: { products: 0, subcategories: 0 },
    })
    prisma.category.delete.mockResolvedValueOnce({ id: 'cat-2' })
    await expect(service.remove('cat-2', 'tenant-1')).resolves.toEqual({
      message: 'Categoría eliminada correctamente',
    })
  })
})
