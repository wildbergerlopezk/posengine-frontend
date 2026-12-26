jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}))
jest.mock('../../generated/prisma/client', () => ({
  Prisma: {},
}))

import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common'
import { CustomerPaymentService } from './customer-payment.service'
import { CashSessionStatus, PaymentMethod, PaymentStatus } from '../../generated/prisma/enums'

describe('CustomerPaymentService.voidPayment', () => {
  const payment = {
    id: 'pay-1',
    tenantId: 'tenant-1',
    customerId: 'cust-1',
    saleId: 'sale-1',
    amount: 50,
    paymentMethod: PaymentMethod.CASH,
    cashSessionId: 'cash-1',
    paymentDate: new Date('2026-12-01T10:00:00Z'),
    isVoided: false,
  }
  const tx: any = {
    $queryRaw: jest.fn(),
    customerPayment: {
      findFirst: jest.fn(),
      updateMany: jest.fn(),
    },
    customer: {
      updateMany: jest.fn(),
      update: jest.fn(),
    },
    sale: {
      findFirst: jest.fn(),
      update: jest.fn(),
    },
    saleReturn: {
      count: jest.fn(),
    },
    cashSession: {
      findMany: jest.fn(),
      updateMany: jest.fn(),
    },
  }
  const prisma: any = {
    $transaction: jest.fn((callback: (client: any) => unknown) => callback(tx)),
  }
  let service: CustomerPaymentService

  beforeEach(() => {
    jest.resetAllMocks()
    prisma.$transaction.mockImplementation((callback: (client: any) => unknown) => callback(tx))
    service = new CustomerPaymentService(prisma)
    tx.$queryRaw.mockResolvedValue([{ id: 'locked' }])
    tx.customerPayment.findFirst.mockResolvedValue(payment)
    tx.customer.updateMany.mockResolvedValue({ count: 1 })
    tx.sale.findFirst.mockResolvedValue({
      id: 'sale-1',
      total: 100,
      remainingBalance: 0,
    })
    tx.saleReturn.count.mockResolvedValue(0)
    tx.cashSession.findMany.mockResolvedValue([{ id: 'cash-1', status: CashSessionStatus.OPEN }])
    tx.cashSession.updateMany.mockResolvedValue({ count: 1 })
    tx.customerPayment.updateMany.mockResolvedValue({ count: 1 })
  })

  it('acquires locks in canonical order and consumes void atomically before reversing balances', async () => {
    const order: string[] = []
    tx.customer.updateMany.mockImplementation(async () => {
      order.push('customers')
      return { count: 1 }
    })
    tx.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
      const sql = strings.join(' ')
      if (sql.includes('"sales"')) order.push('sales')
      if (sql.includes('"customer_payments"')) order.push('customer_payments')
      return [{ id: 'locked' }]
    })
    tx.cashSession.updateMany.mockImplementation(async () => {
      order.push('cash_sessions')
      return { count: 1 }
    })
    tx.customerPayment.updateMany.mockImplementation(async () => {
      order.push('void_payment')
      return { count: 1 }
    })
    tx.customer.update.mockImplementation(async () => {
      order.push('revert_customer')
      return {}
    })
    tx.sale.update.mockImplementation(async () => {
      order.push('revert_sale')
      return {}
    })

    await service.voidPayment('pay-1', 'tenant-1', { reason: 'Error de cobro' } as any)

    expect(order).toEqual([
      'customers',
      'sales',
      'customer_payments',
      'cash_sessions',
      'void_payment',
      'revert_customer',
      'revert_sale',
    ])
    expect(tx.customerPayment.updateMany).toHaveBeenCalledWith({
      where: { id: 'pay-1', tenantId: 'tenant-1', isVoided: false },
      data: expect.objectContaining({ isVoided: true, voidReason: 'Error de cobro' }),
    })
    expect(tx.sale.update).toHaveBeenCalledWith({
      where: { id: 'sale-1' },
      data: { remainingBalance: 50, paymentStatus: PaymentStatus.PARTIAL },
    })
  })

  it('rejects concurrent double-void when atomic updateMany affects 0 rows without mutating balances', async () => {
    tx.customerPayment.updateMany.mockResolvedValue({ count: 0 })

    await expect(
      service.voidPayment('pay-1', 'tenant-1', { reason: 'Duplicado' } as any),
    ).rejects.toBeInstanceOf(BadRequestException)

    expect(tx.customer.update).not.toHaveBeenCalled()
    expect(tx.sale.update).not.toHaveBeenCalled()
  })

  it('rejects when payment becomes voided after acquiring row locks', async () => {
    tx.customerPayment.findFirst
      .mockResolvedValueOnce({ id: 'pay-1', customerId: 'cust-1', saleId: 'sale-1', isVoided: false })
      .mockResolvedValueOnce({ ...payment, isVoided: true })

    await expect(
      service.voidPayment('pay-1', 'tenant-1', { reason: 'Carrera' } as any),
    ).rejects.toBeInstanceOf(BadRequestException)

    expect(tx.customerPayment.updateMany).not.toHaveBeenCalled()
    expect(tx.customer.update).not.toHaveBeenCalled()
    expect(tx.sale.update).not.toHaveBeenCalled()
  })

  it('throws NotFoundException when payment does not exist', async () => {
    tx.customerPayment.findFirst.mockResolvedValue(null)
    await expect(
      service.voidPayment('missing', 'tenant-1', { reason: 'Nada' } as any),
    ).rejects.toBeInstanceOf(NotFoundException)
  })

  it('throws ConflictException when linked sale has confirmed returns', async () => {
    tx.saleReturn.count.mockResolvedValue(1)
    await expect(
      service.voidPayment('pay-1', 'tenant-1', { reason: 'Devuelta' } as any),
    ).rejects.toBeInstanceOf(ConflictException)
    expect(tx.customerPayment.updateMany).not.toHaveBeenCalled()
  })
})

describe('CustomerPaymentService.create balance clamping', () => {
  const tx: any = {
    $queryRaw: jest.fn(),
    customer: { findFirst: jest.fn(), updateMany: jest.fn(), update: jest.fn() },
    sale: { findFirst: jest.fn(), update: jest.fn() },
    cashSession: { findMany: jest.fn(), updateMany: jest.fn() },
    customerPayment: { create: jest.fn(), findFirst: jest.fn() },
  }
  const prisma: any = {
    customer: { findFirst: jest.fn() },
    sale: { findFirst: jest.fn() },
    $transaction: jest.fn((callback: (client: any) => unknown) => callback(tx)),
  }
  const service = new CustomerPaymentService(prisma)

  beforeEach(() => {
    jest.resetAllMocks()
    prisma.$transaction.mockImplementation((callback: (client: any) => unknown) => callback(tx))
    prisma.customer.findFirst.mockResolvedValue({ id: 'cust-1', currentDebt: 100.0005 })
    prisma.sale.findFirst.mockResolvedValue({ id: 'sale-1', remainingBalance: 100.0005 })
    tx.customer.updateMany.mockResolvedValue({ count: 1 })
    tx.customer.findFirst.mockResolvedValue({ id: 'cust-1', currentDebt: 100 })
    tx.$queryRaw.mockResolvedValue([{ id: 'sale-1' }])
    tx.sale.findFirst.mockResolvedValue({ id: 'sale-1', remainingBalance: 100 })
    tx.cashSession.findMany.mockResolvedValue([{ id: 'cash-1' }])
    tx.cashSession.updateMany.mockResolvedValue({ count: 1 })
    tx.customerPayment.create.mockResolvedValue({ id: 'pay-1' })
    tx.customerPayment.findFirst.mockResolvedValue({ id: 'pay-1' })
  })

  it('clamps customer decrement and sale remainingBalance >= 0 within 0.001 tolerance', async () => {
    await service.create('tenant-1', {
      customerId: 'cust-1',
      saleId: 'sale-1',
      amount: 100.0005,
      paymentMethod: PaymentMethod.CASH,
    } as any)

    expect(tx.customer.update).toHaveBeenCalledWith({
      where: { id: 'cust-1' },
      data: { currentDebt: { decrement: 100 } },
    })
    expect(tx.sale.update).toHaveBeenCalledWith({
      where: { id: 'sale-1' },
      data: { remainingBalance: 0, paymentStatus: PaymentStatus.PAID },
    })
  })

  it('batch-locks pending sales in a single FOR UPDATE query without discarded pre-tx reads in payToAccount()', async () => {
    prisma.sale.findMany = jest.fn()
    tx.sale.findMany = jest.fn().mockResolvedValue([
      { id: 'sale-1', remainingBalance: 60 },
      { id: 'sale-2', remainingBalance: 40 },
    ])
    tx.$queryRaw.mockResolvedValue([{ id: 'sale-1' }, { id: 'sale-2' }])
    prisma.customer.findFirst.mockResolvedValue({ id: 'cust-1', currentDebt: 100 })
    tx.customer.findFirst.mockResolvedValue({ id: 'cust-1', currentDebt: 100 })

    await service.payToAccount('tenant-1', {
      customerId: 'cust-1',
      amount: 80,
      paymentMethod: PaymentMethod.CASH,
    } as any)

    expect(prisma.sale.findMany).not.toHaveBeenCalled()
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1)
    expect(tx.sale.findMany).toHaveBeenCalledTimes(1)
  })
})
