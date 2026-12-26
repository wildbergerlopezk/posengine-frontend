jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { StockMovementService } from './stock-movement.service';
import {
  StockMovementSourceType,
  StockMovementType,
  UnitType,
} from '../../generated/prisma/enums';

describe('StockMovementService.registerSale', () => {
  const prisma = {};
  const tx = {
    $queryRaw: jest.fn(),
    product: { findFirst: jest.fn() },
    stockMovement: { create: jest.fn() },
  };
  let service: StockMovementService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new StockMovementService(prisma as any);
    tx.stockMovement.create.mockResolvedValue({ id: 'movement-1' });
  });

  it('decrements stock atomically and records matching before/after values', async () => {
    tx.$queryRaw.mockResolvedValue([{ stock: 3 }]);

    await service.registerSale(
      'tenant-1',
      'product-1',
      2,
      'sale-item-1',
      tx as any,
    );

    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.stockMovement.create).toHaveBeenCalledWith({
      data: {
        tenantId: 'tenant-1',
        productId: 'product-1',
        type: StockMovementType.SALE,
        quantity: -2,
        before: 5,
        after: 3,
        referenceId: 'sale-item-1',
        notes: 'Venta',
        sourceType: StockMovementSourceType.SALE,
      },
    });
    expect(tx.product.findFirst).not.toHaveBeenCalled();
  });

  it('rejects when the atomic decrement finds insufficient stock', async () => {
    tx.$queryRaw.mockResolvedValue([]);
    tx.product.findFirst.mockResolvedValue({ stock: 1, isActive: true });

    await expect(
      service.registerSale(
        'tenant-1',
        'product-1',
        2,
        'sale-item-1',
        tx as any,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.stockMovement.create).not.toHaveBeenCalled();
  });

  it('rejects products missing from the authorized tenant', async () => {
    tx.$queryRaw.mockResolvedValue([]);
    tx.product.findFirst.mockResolvedValue(null);

    await expect(
      service.registerSale(
        'tenant-1',
        'product-1',
        2,
        'sale-item-1',
        tx as any,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(tx.stockMovement.create).not.toHaveBeenCalled();
  });

  it('allows only one concurrent sale when one unit is available', async () => {
    let remainingStock = 1;
    tx.$queryRaw.mockImplementation(
      async (_strings: TemplateStringsArray, ...values: unknown[]) => {
        const quantity = Number(values[0]);
        if (remainingStock < quantity) return [];
        remainingStock -= quantity;
        return [{ stock: remainingStock }];
      },
    );
    tx.product.findFirst.mockResolvedValue({
      stock: 0,
      isActive: true,
      name: 'Producto',
    });

    const results = await Promise.allSettled([
      service.registerSale(
        'tenant-1',
        'product-1',
        1,
        'sale-item-1',
        tx as any,
      ),
      service.registerSale(
        'tenant-1',
        'product-1',
        1,
        'sale-item-2',
        tx as any,
      ),
    ]);

    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(
      1,
    );
    expect(results.filter(({ status }) => status === 'rejected')).toHaveLength(
      1,
    );
    expect(remainingStock).toBe(0);
    expect(tx.stockMovement.create).toHaveBeenCalledTimes(1);
  });

  it('propagates a movement-write failure after updating stock so the caller can roll back its transaction', async () => {
    tx.$queryRaw.mockResolvedValue([{ stock: 3 }]);
    tx.stockMovement.create.mockRejectedValue(
      new Error('movement insert failed'),
    );

    await expect(
      service.registerSale(
        'tenant-1',
        'product-1',
        2,
        'sale-item-1',
        tx as any,
      ),
    ).rejects.toThrow('movement insert failed');
  });
});

describe('StockMovementService purchase inventory updates', () => {
  const prisma = {};
  const tx = {
    $queryRaw: jest.fn(),
    product: { findFirst: jest.fn() },
    stockMovement: { create: jest.fn() },
  };
  let service: StockMovementService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new StockMovementService(prisma as any);
    tx.stockMovement.create.mockResolvedValue({ id: 'movement-1' });
  });

  it('adds received purchase stock atomically and records the returned values', async () => {
    tx.$queryRaw.mockResolvedValue([{ stock: 7.5 }]);
    await service.registerPurchase('tenant-1', 'product-1', 2.5, 'purchase-item-1', tx as any);
    expect(tx.stockMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: 'tenant-1', productId: 'product-1', quantity: 2.5,
        before: 5, after: 7.5, referenceId: 'purchase-item-1',
      }),
    });
  });

  it('rejects purchase stock updates for products outside the tenant', async () => {
    tx.$queryRaw.mockResolvedValue([]);

    await expect(service.registerPurchase(
      'tenant-a',
      'product-b',
      2,
      'purchase-item-1',
      tx as any,
    )).rejects.toBeInstanceOf(NotFoundException);

    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.stockMovement.create).not.toHaveBeenCalled();
  });

  it('subtracts purchase cancellation stock conditionally and records the actual before/after', async () => {
    tx.$queryRaw.mockResolvedValue([{ stock: 2.5 }]);
    await service.registerPurchaseCancellation('tenant-1', 'product-1', 2.5, 'purchase-item-1', tx as any);
    expect(tx.stockMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: 'tenant-1', productId: 'product-1', quantity: -2.5,
        before: 5, after: 2.5, referenceId: 'purchase-item-1',
      }),
    });
  });

  it('rejects purchase cancellation when the conditional decrement cannot preserve nonnegative stock', async () => {
    tx.$queryRaw.mockResolvedValue([]);
    tx.product.findFirst.mockResolvedValue({ stock: 1 });
    await expect(service.registerPurchaseCancellation('tenant-1', 'product-1', 2, 'purchase-item-1', tx as any))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(tx.stockMovement.create).not.toHaveBeenCalled();
  });
});

describe('StockMovementService atomic initial, cancellation, and manual updates', () => {
  const tx = {
    $queryRaw: jest.fn(),
    product: { findFirst: jest.fn(), update: jest.fn() },
    stockMovement: { create: jest.fn() },
  };
  const prisma = {
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) => callback(tx)),
  };
  let service: StockMovementService;

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.$transaction.mockImplementation((callback: (client: typeof tx) => unknown) => callback(tx));
    service = new StockMovementService(prisma as any);
    tx.stockMovement.create.mockImplementation(async ({ data }: any) => ({ id: 'movement-1', ...data }));
  });

  it('uses the provided transaction client in registerInitial', async () => {
    await service.registerInitial('tenant-1', 'product-1', 10, tx as any);
    expect(tx.stockMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: 'tenant-1',
        productId: 'product-1',
        type: StockMovementType.INITIAL,
        quantity: 10,
        before: 0,
        after: 10,
      }),
    });
  });

  it('restores sale cancellation stock atomically without reading or overwriting absolute stock', async () => {
    tx.$queryRaw.mockResolvedValue([{ stock: 12 }]);

    await service.registerSaleCancellation('tenant-1', 'product-1', 3, 'sale-item-1', tx as any);

    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.product.findFirst).not.toHaveBeenCalled();
    expect(tx.product.update).not.toHaveBeenCalled();
    expect(tx.stockMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        before: 9,
        after: 12,
        quantity: 3,
        referenceId: 'sale-item-1',
      }),
    });
  });

  it('rejects non-positive quantities and missing products in registerSaleCancellation', async () => {
    await expect(
      service.registerSaleCancellation('tenant-1', 'product-1', 0, 'sale-item-1', tx as any),
    ).rejects.toBeInstanceOf(BadRequestException);

    tx.$queryRaw.mockResolvedValue([]);
    await expect(
      service.registerSaleCancellation('tenant-1', 'product-1', 2, 'sale-item-1', tx as any),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(tx.stockMovement.create).not.toHaveBeenCalled();
  });

  it('rejects zero quantity and decimals for UNIT products in registerManual', async () => {
    await expect(
      service.registerManual('tenant-1', {
        productId: 'product-1',
        type: StockMovementType.MANUAL,
        quantity: 0,
      } as any),
    ).rejects.toBeInstanceOf(BadRequestException);

    tx.product.findFirst.mockResolvedValue({
      id: 'product-1',
      name: 'Coca Cola',
      unitType: UnitType.UNIT,
    });
    await expect(
      service.registerManual('tenant-1', {
        productId: 'product-1',
        type: StockMovementType.MANUAL,
        quantity: 1.5,
      } as any),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it('allows decimals for KG products and records atomic positive/negative adjustments', async () => {
    tx.product.findFirst.mockResolvedValue({
      id: 'product-kg',
      name: 'Queso',
      unitType: UnitType.KG,
    });
    tx.$queryRaw.mockResolvedValue([{ stock: 7.5 }]);

    const pos = await service.registerManual('tenant-1', {
      productId: 'product-kg',
      type: StockMovementType.MANUAL,
      quantity: 2.5,
    } as any);
    expect(pos).toMatchObject({ before: 5, after: 7.5, product: { id: 'product-kg', name: 'Queso' } });

    tx.$queryRaw.mockResolvedValue([{ stock: 6 }]);
    const neg = await service.registerManual('tenant-1', {
      productId: 'product-kg',
      type: StockMovementType.MANUAL,
      quantity: -1.5,
    } as any);
    expect(neg).toMatchObject({ before: 7.5, after: 6 });
    expect(tx.product.update).not.toHaveBeenCalled();
  });

  it('rejects manual negative adjustment when atomic update finds insufficient stock', async () => {
    tx.product.findFirst
      .mockResolvedValueOnce({ id: 'product-1', name: 'Item', unitType: UnitType.UNIT })
      .mockResolvedValueOnce({ stock: 2 });
    tx.$queryRaw.mockResolvedValue([]);

    await expect(
      service.registerManual('tenant-1', {
        productId: 'product-1',
        type: StockMovementType.MANUAL,
        quantity: -5,
      } as any),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.stockMovement.create).not.toHaveBeenCalled();
  });
});
