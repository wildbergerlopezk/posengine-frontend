jest.mock('../../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('../../product/product.service', () => ({
  ProductService: class ProductService {},
}));

import { SaleService } from './sale.service';
import { BadRequestException, ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import {
  CashSessionStatus,
  PaymentMethod,
  PaymentStatus,
  PriceType,
  SaleStatus,
  UserRole,
} from '../../../generated/prisma/enums';

describe('SaleService.create payment accounting', () => {
  const tx = {
    $queryRaw: jest.fn(),
    customer: { updateMany: jest.fn(), findFirst: jest.fn() },
    sale: {
      create: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      updateMany: jest.fn(),
    },
    saleItem: { create: jest.fn() },
    salePayment: { createMany: jest.fn() },
    saleLifecycleEvent: { create: jest.fn(), findFirst: jest.fn() },
    cashSession: { findUnique: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
  };
  const prisma = { $transaction: jest.fn() };
  const stockMovementService = { registerSale: jest.fn(), registerSaleCancellation: jest.fn() };
  const saleValidationService = {
    validateAndFetchProducts: jest.fn(),
    validateStockAndActiveState: jest.fn(),
    revalidatePrices: jest.fn(),
  };
  const saleCreditService = {
    validateCreditLimit: jest.fn(),
    processCreditDebtAndPayments: jest.fn(),
    revertCreditDebtAndPayments: jest.fn(),
    restoreCreditDebtAndPayments: jest.fn(),
  };
  const transactionOptions: any[] = [];
  let service: SaleService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new SaleService(
      prisma as any,
      stockMovementService as any,
      saleValidationService as any,
      saleCreditService as any,
    );
    saleValidationService.validateAndFetchProducts.mockResolvedValue([]);
    saleValidationService.revalidatePrices.mockResolvedValue(undefined);
    saleCreditService.validateCreditLimit.mockImplementation(
      async (_tenant, dto) => (dto.customerId ? {
        id: dto.customerId, currentDebt: 0, creditLimit: 1_000, isActive: true, creditEnabled: true,
      } : null),
    );
    tx.sale.create.mockResolvedValue({ id: 'sale-1' });
    tx.saleItem.create.mockResolvedValue({ id: 'item-1' });
    tx.sale.findUnique.mockResolvedValue({ id: 'sale-1' });
    tx.cashSession.updateMany.mockResolvedValue({ count: 1 });
    tx.customer.updateMany.mockResolvedValue({ count: 1 });
    tx.customer.findFirst.mockImplementation(async ({ where }: any) => ({
      id: where.id, currentDebt: 0, creditLimit: 1_000, isActive: true, creditEnabled: true,
    }));
    transactionOptions.length = 0;
    prisma.$transaction.mockImplementation(
      (callback: (client: typeof tx) => unknown, options: unknown) => {
        transactionOptions.push(options);
        return callback(tx);
      },
    );
  });

  async function create(
    paymentMethod: PaymentMethod,
    customerId?: string,
    amountPaid?: number,
  ) {
    await service.create('tenant-1', 'cash-session-1', {
      paymentMethod,
      customerId,
      amountPaid,
      ...(paymentMethod === PaymentMethod.CREDIT && amountPaid && amountPaid > 0
        ? { initialPaymentMethod: PaymentMethod.CASH }
        : {}),
      items: [
        {
          productId: 'product-1',
          quantity: 2,
          unitPrice: 50,
          priceType: PriceType.PUBLIC,
        },
      ],
    } as any);
    return tx.sale.create.mock.calls[0][0].data;
  }

  it.each([PaymentMethod.CASH, PaymentMethod.CARD, PaymentMethod.TRANSFER])(
    'records a collected %s sale as paid with no outstanding debt or customer-payment record',
    async (method) => {
      const sale = await create(method, 'customer-1');

      expect(sale).toMatchObject({
        paymentMethod: method,
        paymentStatus: PaymentStatus.PAID,
        remainingBalance: 0,
      });
      expect(tx.cashSession.update).toHaveBeenCalledWith({
        where: { id: 'cash-session-1' },
        data: { totalSales: { increment: 100 } },
      });
      expect(saleValidationService.revalidatePrices).toHaveBeenCalledWith(
        tx,
        'tenant-1',
        expect.any(Array),
      );
      expect(
        saleCreditService.processCreditDebtAndPayments,
      ).toHaveBeenCalledWith(
        tx,
        'tenant-1',
        'sale-1',
        { id: 'customer-1', currentDebt: 0, creditLimit: 1_000, isActive: true, creditEnabled: true },
        0,
        100,
        method,
        'cash-session-1',
        undefined,
      );
    },
  );

  it('does not log a routine successful sale unless performance logging is opted in', async () => {
    const previousSetting = process.env.POSENGINE_LOG_SALE_PERFORMANCE;
    delete process.env.POSENGINE_LOG_SALE_PERFORMANCE;
    const log = jest.spyOn((service as any).logger, 'log');

    try {
      await create(PaymentMethod.CASH);
      expect(log).not.toHaveBeenCalledWith(expect.stringContaining('sale.transaction.completed'));
    } finally {
      log.mockRestore();
      if (previousSetting === undefined) delete process.env.POSENGINE_LOG_SALE_PERFORMANCE;
      else process.env.POSENGINE_LOG_SALE_PERFORMANCE = previousSetting;
    }
  });

  it('records a CASH sale without a customer as paid', async () => {
    const sale = await create(PaymentMethod.CASH);
    expect(sale).toMatchObject({
      paymentStatus: PaymentStatus.PAID,
      remainingBalance: 0,
    });
    expect(tx.cashSession.update).toHaveBeenCalledWith({
      where: { id: 'cash-session-1' },
      data: { totalSales: { increment: 100 } },
    });
    expect(saleCreditService.processCreditDebtAndPayments).toHaveBeenCalledWith(
      tx,
      'tenant-1',
      'sale-1',
      null,
      0,
      100,
      PaymentMethod.CASH,
      'cash-session-1',
      undefined,
    );
  });

  it('does not log successful sales when performance logging is disabled', async () => {
    const previousFlag = process.env.POSENGINE_LOG_SALE_PERFORMANCE;
    delete process.env.POSENGINE_LOG_SALE_PERFORMANCE;
    const log = jest.spyOn((service as any).logger, 'log');

    try {
      await create(PaymentMethod.CASH);
      expect(log).not.toHaveBeenCalled();
    } finally {
      if (previousFlag === undefined) delete process.env.POSENGINE_LOG_SALE_PERFORMANCE;
      else process.env.POSENGINE_LOG_SALE_PERFORMANCE = previousFlag;
    }
  });

  it('retains pending and partial CREDIT balances', async () => {
    const pending = await create(PaymentMethod.CREDIT, 'customer-1', 0);
    expect(pending).toMatchObject({
      paymentStatus: PaymentStatus.PENDING,
      remainingBalance: 100,
    });

    jest.clearAllMocks();
    tx.sale.create.mockResolvedValue({ id: 'sale-1' });
    tx.saleItem.create.mockResolvedValue({ id: 'item-1' });
    tx.sale.findUnique.mockResolvedValue({ id: 'sale-1' });
    prisma.$transaction.mockImplementation(
      (callback: (client: typeof tx) => unknown, options: unknown) => {
        transactionOptions.push(options);
        return callback(tx);
      },
    );
    saleValidationService.validateAndFetchProducts.mockResolvedValue([]);
    saleValidationService.revalidatePrices.mockResolvedValue(undefined);
    saleCreditService.validateCreditLimit.mockResolvedValue({
      id: 'customer-1', currentDebt: 0, creditLimit: 1_000, isActive: true, creditEnabled: true,
    });

    const partial = await create(PaymentMethod.CREDIT, 'customer-1', 30);
    expect(partial).toMatchObject({
      paymentStatus: PaymentStatus.PARTIAL,
      remainingBalance: 70,
    });
    expect(tx.cashSession.update).toHaveBeenCalledWith({
      where: { id: 'cash-session-1' },
      data: { totalSales: { increment: 30 } },
    });
  });

  it.each([PaymentMethod.CASH, PaymentMethod.TRANSFER])(
    'requires an explicit permitted initial tender for a CREDIT deposit (%s)',
    async (initialPaymentMethod) => {
      saleValidationService.validateAndFetchProducts.mockResolvedValue([]);
    saleValidationService.revalidatePrices.mockResolvedValue(undefined);
      saleCreditService.validateCreditLimit.mockResolvedValue({
        id: 'customer-1', currentDebt: 0, creditLimit: 1_000, isActive: true, creditEnabled: true,
      });

      const sale = await service.create('tenant-1', 'cash-session-1', {
        paymentMethod: PaymentMethod.CREDIT,
        customerId: 'customer-1',
        amountPaid: 30,
        initialPaymentMethod,
        items: [{ productId: 'product-1', quantity: 2, unitPrice: 50 }],
      } as any);

      expect(sale).toEqual({ id: 'sale-1' });
      expect(saleCreditService.processCreditDebtAndPayments).toHaveBeenCalledWith(
        tx,
        'tenant-1',
        'sale-1',
        { id: 'customer-1', currentDebt: 0, creditLimit: 1_000, isActive: true, creditEnabled: true },
        70,
        30,
        PaymentMethod.CREDIT,
        'cash-session-1',
        initialPaymentMethod,
      );
    },
  );

  it('rejects a positive CREDIT deposit without a real tender method', async () => {
    saleValidationService.validateAndFetchProducts.mockResolvedValue([]);
    saleValidationService.revalidatePrices.mockResolvedValue(undefined);
    await expect(service.create('tenant-1', 'cash-session-1', {
      paymentMethod: PaymentMethod.CREDIT,
      customerId: 'customer-1',
      amountPaid: 30,
      items: [{ productId: 'product-1', quantity: 2, unitPrice: 50 }],
    } as any)).rejects.toThrow('El abono inicial requiere seleccionar efectivo o transferencia.');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([1, 5, 10, 20])(
    'processes %i sale items in the sale transaction',
    async (count) => {
      saleValidationService.validateAndFetchProducts.mockResolvedValue([]);
    saleValidationService.revalidatePrices.mockResolvedValue(undefined);
      saleCreditService.validateCreditLimit.mockResolvedValue(null);
      tx.saleItem.create.mockImplementation(async ({ data }: any) => ({
        id: `item-${data.productId}`,
      }));
      await service.create('tenant-1', 'cash-session-1', {
        paymentMethod: PaymentMethod.CASH,
        items: Array.from({ length: count }, (_, index) => ({
          productId: `product-${String(index).padStart(2, '0')}`,
          quantity: 1,
          unitPrice: 50,
        })),
      } as any);

      expect(tx.saleItem.create).toHaveBeenCalledTimes(count);
      expect(stockMovementService.registerSale).toHaveBeenCalledTimes(count);
      expect(transactionOptions.at(-1)).toEqual({ timeout: 15_000 });
    },
  );

  it('stops cash and credit writes when a stock operation fails inside the transaction callback', async () => {
    const errorLog = jest.spyOn((service as any).logger, 'error').mockImplementation(() => undefined);
    stockMovementService.registerSale.mockRejectedValue(
      new Error('intermediate stock failure'),
    );

    await expect(
      service.create('tenant-1', 'cash-session-1', {
        paymentMethod: PaymentMethod.CASH,
        items: [{ productId: 'product-1', quantity: 1, unitPrice: 50 }],
      } as any),
    ).rejects.toThrow('intermediate stock failure');

    expect(tx.cashSession.update).not.toHaveBeenCalled();
    expect(
      saleCreditService.processCreditDebtAndPayments,
    ).not.toHaveBeenCalled();
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('sale.transaction.failed'));
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('"errorType":"Error"'));
  });

  it('aborts cash and credit writes when revalidatePrices fails inside the transaction', async () => {
    stockMovementService.registerSale.mockResolvedValue(undefined);
    saleValidationService.revalidatePrices.mockRejectedValue(
      new Error('price changed'),
    );

    await expect(
      service.create('tenant-1', 'cash-session-1', {
        paymentMethod: PaymentMethod.CASH,
        items: [{ productId: 'product-1', quantity: 1, unitPrice: 50 }],
      } as any),
    ).rejects.toThrow('price changed');

    expect(tx.cashSession.update).not.toHaveBeenCalled();
    expect(saleCreditService.processCreditDebtAndPayments).not.toHaveBeenCalled();
  });

  it('blocks cancellation and restoration at the service boundary by default', async () => {
    const originalCancel = process.env.POSENGINE_ENABLE_SALE_CANCELLATIONS;
    const originalRestore = process.env.POSENGINE_ENABLE_SALE_RESTORATIONS;
    delete process.env.POSENGINE_ENABLE_SALE_CANCELLATIONS;
    delete process.env.POSENGINE_ENABLE_SALE_RESTORATIONS;
    try {
      await expect(service.cancel('sale-1', 'tenant-1')).rejects.toBeInstanceOf(ServiceUnavailableException);
      await expect(service.uncancel('sale-1', 'tenant-1')).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    } finally {
      if (originalCancel === undefined) delete process.env.POSENGINE_ENABLE_SALE_CANCELLATIONS;
      else process.env.POSENGINE_ENABLE_SALE_CANCELLATIONS = originalCancel;
      if (originalRestore === undefined) delete process.env.POSENGINE_ENABLE_SALE_RESTORATIONS;
      else process.env.POSENGINE_ENABLE_SALE_RESTORATIONS = originalRestore;
    }
  });

  it('uses atomic decrement/increment or skips totalSales write in cancel and uncancel', async () => {
    const originalCancel = process.env.POSENGINE_ENABLE_SALE_CANCELLATIONS;
    const originalRestore = process.env.POSENGINE_ENABLE_SALE_RESTORATIONS;
    process.env.POSENGINE_ENABLE_SALE_CANCELLATIONS = 'true';
    process.env.POSENGINE_ENABLE_SALE_RESTORATIONS = 'true';

    try {
      stockMovementService.registerSale.mockResolvedValue(undefined);
      tx.$queryRaw.mockResolvedValue([{ id: 'sale-1' }]);
      tx.sale.findFirst
        .mockResolvedValueOnce({ customerId: null })
        .mockResolvedValueOnce({
          id: 'sale-1',
          tenantId: 'tenant-1',
          cashSessionId: 'cash-1',
          status: SaleStatus.COMPLETED,
          total: 100,
          remainingBalance: 100,
          cashSession: { id: 'cash-1', status: CashSessionStatus.OPEN, totalSales: 500, closingAmount: null },
          items: [{ id: 'item-1', productId: 'prod-1', quantity: 2 }],
          customerPayments: [],
          returns: [],
        });
      tx.sale.updateMany.mockResolvedValue({ count: 1 });
      tx.cashSession.updateMany.mockResolvedValue({ count: 1 });

      await service.cancel('sale-1', 'tenant-1', 'actor-1', 'Error de carga');
      expect(tx.cashSession.update).not.toHaveBeenCalled();

      jest.clearAllMocks();
      prisma.$transaction.mockImplementation((callback: (client: typeof tx) => unknown) => callback(tx));
      tx.$queryRaw.mockResolvedValue([{ id: 'sale-1' }]);
      tx.sale.findFirst
        .mockResolvedValueOnce({ customerId: null })
        .mockResolvedValueOnce({
          id: 'sale-1',
          tenantId: 'tenant-1',
          cashSessionId: 'cash-1',
          status: SaleStatus.CANCELLED,
          total: 100,
          remainingBalance: 40,
          cashSession: { id: 'cash-1', status: CashSessionStatus.OPEN, totalSales: 999, closingAmount: null },
          items: [{ id: 'item-1', productId: 'prod-1', quantity: 2, product: { id: 'prod-1', stock: 10, isActive: true } }],
          returns: [],
        });
      tx.saleLifecycleEvent.findFirst.mockResolvedValue({ action: 'CANCEL' });
      tx.sale.updateMany.mockResolvedValue({ count: 1 });
      tx.cashSession.updateMany.mockResolvedValue({ count: 1 });

      await service.uncancel('sale-1', 'tenant-1', 'actor-1', 'Restaurar venta');
      expect(tx.cashSession.update).toHaveBeenCalledWith({
        where: { id: 'cash-1' },
        data: { totalSales: { increment: 60 } },
      });
    } finally {
      if (originalCancel === undefined) delete process.env.POSENGINE_ENABLE_SALE_CANCELLATIONS;
      else process.env.POSENGINE_ENABLE_SALE_CANCELLATIONS = originalCancel;
      if (originalRestore === undefined) delete process.env.POSENGINE_ENABLE_SALE_RESTORATIONS;
      else process.env.POSENGINE_ENABLE_SALE_RESTORATIONS = originalRestore;
    }
  });

  it('enforces audited discounts, cashier discount cap, and mixed payments with change calculation', async () => {
    await expect(
      service.create('tenant-1', 'cash-session-1', {
        paymentMethod: PaymentMethod.CASH,
        discountAmount: 10,
        items: [{ productId: 'product-1', quantity: 2, unitPrice: 50 }],
      } as any, undefined, 'cashier-1', UserRole.CASHIER),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.create('tenant-1', 'cash-session-1', {
        paymentMethod: PaymentMethod.CASH,
        discountAmount: 25,
        discountReason: 'Promo excesiva',
        items: [{ productId: 'product-1', quantity: 2, unitPrice: 50 }],
      } as any, undefined, 'cashier-1', UserRole.CASHIER),
    ).rejects.toBeInstanceOf(ForbiddenException);

    await expect(
      service.create('tenant-1', 'cash-session-1', {
        payments: [{ method: 'CASH', amount: 80 }],
        items: [{ productId: 'product-1', quantity: 2, unitPrice: 50 }],
      } as any, undefined, 'cashier-1', UserRole.CASHIER),
    ).rejects.toBeInstanceOf(BadRequestException);

    await service.create('tenant-1', 'cash-session-1', {
      discountAmount: 10,
      discountReason: 'Cliente frecuente',
      payments: [
        { method: 'CASH', amount: 40, receivedAmount: 50 },
        { method: 'TRANSFER', amount: 50, reference: 'TRF-001' },
      ],
      items: [{ productId: 'product-1', quantity: 2, unitPrice: 50 }],
    } as any, undefined, 'cashier-1', UserRole.CASHIER);

    expect(tx.sale.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        createdByUserId: 'cashier-1',
        discountAmount: 10,
        discountReason: 'Cliente frecuente',
        total: 90,
      }),
    });
    expect(tx.salePayment.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ method: PaymentMethod.CASH, amount: 40, receivedAmount: 50, changeAmount: 10 }),
        expect.objectContaining({ method: PaymentMethod.TRANSFER, amount: 50, changeAmount: 0, reference: 'TRF-001' }),
      ],
    });
  });
});
