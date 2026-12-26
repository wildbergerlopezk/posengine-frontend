jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { ConflictException, NotFoundException } from '@nestjs/common';
import { SubcategoryService } from './subcategory.service';

describe('SubcategoryService', () => {
  const prisma: any = {
    category: { findFirst: jest.fn() },
    subcategory: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    product: { count: jest.fn() },
  };
  const service = new SubcategoryService(prisma);

  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('rejects create when category does not belong to tenant', async () => {
    prisma.category.findFirst.mockResolvedValue(null);
    await expect(
      service.create('t1', { name: 'Gaseosas', categoryId: 'cat-other' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects duplicate subcategory name within tenant', async () => {
    prisma.category.findFirst.mockResolvedValue({ id: 'cat-1' });
    prisma.subcategory.findUnique.mockResolvedValue({ id: 'sub-1' });
    await expect(
      service.create('t1', { name: 'Gaseosas', categoryId: 'cat-1' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('creates, lists, fetches, and updates subcategories', async () => {
    prisma.category.findFirst.mockResolvedValue({ id: 'cat-1' });
    prisma.subcategory.findUnique.mockResolvedValue(null);
    prisma.subcategory.create.mockResolvedValue({ id: 'sub-1', name: 'Gaseosas' });
    await expect(service.create('t1', { name: 'Gaseosas', categoryId: 'cat-1' })).resolves.toEqual({
      id: 'sub-1',
      name: 'Gaseosas',
    });

    prisma.subcategory.findMany.mockResolvedValue([{ id: 'sub-1' }]);
    prisma.subcategory.count.mockResolvedValue(1);
    await expect(
      service.findAll('t1', { page: 1, limit: 10, skip: 0 } as any),
    ).resolves.toEqual({ items: [{ id: 'sub-1' }], total: 1, page: 1, limit: 10 });

    prisma.subcategory.findFirst.mockResolvedValueOnce(null);
    await expect(service.findOne('missing', 't1')).rejects.toBeInstanceOf(NotFoundException);

    prisma.subcategory.findFirst
      .mockResolvedValueOnce({ id: 'sub-1' })
      .mockResolvedValueOnce({ id: 'sub-2' });
    await expect(service.update('sub-1', 't1', { name: 'Dup' })).rejects.toBeInstanceOf(
      ConflictException,
    );

    prisma.subcategory.findFirst.mockResolvedValueOnce({ id: 'sub-1' });
    prisma.category.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.update('sub-1', 't1', { categoryId: 'cat-other' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('blocks remove when products exist and deletes when empty', async () => {
    prisma.subcategory.findFirst.mockResolvedValue({ id: 'sub-1' });
    prisma.product.count.mockResolvedValueOnce(2);
    await expect(service.remove('sub-1', 't1')).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.subcategory.delete).not.toHaveBeenCalled();

    prisma.product.count.mockResolvedValueOnce(0);
    prisma.subcategory.delete.mockResolvedValue({ id: 'sub-1' });
    await expect(service.remove('sub-1', 't1')).resolves.toEqual({
      message: 'Subcategoría eliminada correctamente',
    });
  });
});
