jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('../../generated/prisma/client', () => ({
  Prisma: {},
}));

import { ConflictException, NotFoundException } from '@nestjs/common';
import { SupplierService } from './supplier.service';

describe('SupplierService', () => {
  const prisma: any = {
    supplier: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
  };
  const service = new SupplierService(prisma);

  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('creates supplier and rejects duplicate name', async () => {
    prisma.supplier.findFirst.mockResolvedValueOnce({ id: 'sup-1' });
    await expect(service.create('t1', { name: 'Distribuidora A' } as any)).rejects.toBeInstanceOf(
      ConflictException,
    );

    prisma.supplier.findFirst.mockResolvedValueOnce(null);
    prisma.supplier.create.mockResolvedValue({ id: 'sup-2', name: 'Distribuidora B' });
    await expect(service.create('t1', { name: 'Distribuidora B' } as any)).resolves.toEqual({
      id: 'sup-2',
      name: 'Distribuidora B',
    });
  });

  it('searches and paginates suppliers in findAll()', async () => {
    prisma.supplier.findMany.mockResolvedValue([{ id: 'sup-1' }]);
    prisma.supplier.count.mockResolvedValue(1);

    const res = await service.findAll('t1', { page: 1, limit: 20, skip: 0, search: '800' } as any);

    expect(res).toEqual({ items: [{ id: 'sup-1' }], total: 1, page: 1, limit: 20 });
    expect(prisma.supplier.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ tenantId: 't1', isActive: true, OR: expect.any(Array) }),
      }),
    );
  });

  it('handles findOne 404, update conflict/success, and remove', async () => {
    prisma.supplier.findFirst.mockResolvedValueOnce(null);
    await expect(service.findOne('missing', 't1')).rejects.toBeInstanceOf(NotFoundException);

    prisma.supplier.findFirst
      .mockResolvedValueOnce({ id: 'sup-1' })
      .mockResolvedValueOnce({ id: 'sup-2' });
    await expect(service.update('sup-1', 't1', { name: 'Dup' } as any)).rejects.toBeInstanceOf(
      ConflictException,
    );

    prisma.supplier.findFirst
      .mockResolvedValueOnce({ id: 'sup-1' })
      .mockResolvedValueOnce(null);
    prisma.supplier.update.mockResolvedValue({ id: 'sup-1', name: 'Updated' });
    await expect(service.update('sup-1', 't1', { name: 'Updated' } as any)).resolves.toEqual({
      id: 'sup-1',
      name: 'Updated',
    });

    prisma.supplier.findFirst.mockResolvedValueOnce({ id: 'sup-1' });
    prisma.supplier.update.mockResolvedValue({ id: 'sup-1', isActive: false });
    await expect(service.remove('sup-1', 't1')).resolves.toEqual({
      message: 'Proveedor eliminado correctamente',
    });
    expect(prisma.supplier.update).toHaveBeenLastCalledWith({
      where: { id: 'sup-1' },
      data: { isActive: false },
    });
    expect(prisma.supplier.delete).not.toHaveBeenCalled();
  });
});
