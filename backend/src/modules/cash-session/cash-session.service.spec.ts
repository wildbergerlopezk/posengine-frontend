jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}))

import { BadRequestException, ConflictException } from '@nestjs/common'
import { CashSessionStatus } from '../../generated/prisma/enums'
import { CashSessionService } from './cash-session.service'

describe('CashSessionService physical cash totals', () => {
  const session = {
    id: 'cash-1',
    tenantId: 'tenant-1',
    openedAt: new Date('2026-11-11T10:00:00.000Z'),
    closedAt: null,
    openingAmount: 100,
    status: CashSessionStatus.OPEN,
  }
  const prisma: any = {
    $queryRaw: jest.fn(),
    $transaction: jest.fn(),
    cashSession: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      updateMany: jest.fn(),
      update: jest.fn(),
    },
    cashMovement: { findMany: jest.fn() },
  }
  let service: CashSessionService

  const mockSummaryQueries = ({
    sales = {},
    customers = {},
    purchases = {},
    suppliers = {},
    movements = [] as any[],
    movementTotals = { totalManualInflows: 0, totalManualOutflows: 0 },
  } = {}) => {
    prisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
      const sql = strings.join(' ')
      if (sql.includes('FROM "sales"')) return [sales]
      if (sql.includes('FROM "customer_payments"')) return [customers]
      if (sql.includes('FROM "purchases"')) return [purchases]
      if (sql.includes('FROM "purchase_debt_payments"')) return [suppliers]
      if (sql.includes('FROM "cash_movements"')) return [movementTotals]
      return []
    })
    prisma.cashMovement.findMany.mockResolvedValue(movements)
  }

  beforeEach(() => {
    jest.clearAllMocks()
    service = new CashSessionService(prisma)
    prisma.cashSession.findUnique.mockResolvedValue(session)
    prisma.cashSession.findFirst.mockResolvedValue(session)
    prisma.cashSession.updateMany.mockResolvedValue({ count: 1 })
    prisma.$transaction.mockImplementation((callback: (tx: any) => unknown) => callback(prisma))
    mockSummaryQueries()
  })

  it('keeps commercial totals and collapses aggregates into 5 queries with includeMovements=true', async () => {
    mockSummaryQueries({
      sales: {
        totalCashSales: 200,
        totalPhysicalCashSales: 100,
        totalElectronicSales: 100,
        totalCreditSales: 50,
      },
      customers: {
        totalDebtPayments: 80,
        totalCashDebtPayments: 30,
        totalElectronicDebtPayments: 50,
        unclassifiedCustomerPayments: 0,
      },
      purchases: {
        totalCashPurchases: 40,
        totalCreditPurchases: 0,
      },
      movements: [
        { id: 'm1', type: 'IN', amount: 20 },
        { id: 'm2', type: 'OUT', amount: 10 },
      ],
    })

    const totals = await (service as any).calculateTotals('tenant-1', 'cash-1')

    expect(prisma.$queryRaw).toHaveBeenCalledTimes(4)
    expect(prisma.cashMovement.findMany).toHaveBeenCalledTimes(1)
    expect(totals).toMatchObject({
      totalCashSales: 200,
      totalPhysicalCashSales: 100,
      totalElectronicSales: 100,
      totalCreditSales: 50,
      totalDebtPayments: 80,
      totalCashDebtPayments: 30,
      totalElectronicDebtPayments: 50,
      totalSales: 280,
      totalCashPurchases: 40,
      totalManualInflows: 20,
      totalManualOutflows: 10,
      expectedCashAmount: 200,
      cashReconciliationRequired: false,
    })
  })

  it('uses 5 raw queries when includeMovements=false', async () => {
    mockSummaryQueries({
      sales: { totalPhysicalCashSales: 50, totalCashSales: 50 },
      movementTotals: { totalManualInflows: 15, totalManualOutflows: 5 },
    })

    const totals = await (service as any).calculateTotals('tenant-1', 'cash-1', prisma, false)

    expect(prisma.$queryRaw).toHaveBeenCalledTimes(5)
    expect(prisma.cashMovement.findMany).not.toHaveBeenCalled()
    expect(totals.expectedCashAmount).toBe(160)
  })

  it('marks legacy CREDIT payments and supplier payments unclassified without changing commercial totals', async () => {
    mockSummaryQueries({
      customers: {
        totalDebtPayments: 25,
        unclassifiedCustomerPayments: 25,
      },
      suppliers: {
        totalPurchaseDebtPayments: 40,
        unclassifiedSupplierPayments: 40,
      },
    })

    const totals = await (service as any).calculateTotals('tenant-1', 'cash-1')

    expect(totals.totalDebtPayments).toBe(25)
    expect(totals.totalPurchaseDebtPayments).toBe(40)
    expect(totals.unclassifiedCustomerPayments).toBe(25)
    expect(totals.unclassifiedSupplierPayments).toBe(40)
    expect(totals.cashReconciliationRequired).toBe(true)
    expect(totals.expectedCashAmount).toBeNull()
  })

  it('subtracts CASH supplier debt payments from physical cash', async () => {
    mockSummaryQueries({
      suppliers: {
        totalPurchaseDebtPayments: 60,
        totalCashPurchaseDebtPayments: 60,
        totalElectronicPurchaseDebtPayments: 0,
        unclassifiedSupplierPayments: 0,
      },
    })

    const totals = await (service as any).calculateTotals('tenant-1', 'cash-1')

    expect(totals.totalPurchaseDebtPayments).toBe(60)
    expect(totals.totalCashPurchaseDebtPayments).toBe(60)
    expect(totals.totalElectronicPurchaseDebtPayments).toBe(0)
    expect(totals.totalPurchases).toBe(60)
    expect(totals.expectedCashAmount).toBe(40)
    expect(totals.cashReconciliationRequired).toBe(false)
  })

  it('keeps TRANSFER supplier debt payments in commercial totals, outside physical cash', async () => {
    mockSummaryQueries({
      suppliers: {
        totalPurchaseDebtPayments: 75,
        totalCashPurchaseDebtPayments: 0,
        totalElectronicPurchaseDebtPayments: 75,
        unclassifiedSupplierPayments: 0,
      },
    })

    const totals = await (service as any).calculateTotals('tenant-1', 'cash-1')

    expect(totals.totalPurchaseDebtPayments).toBe(75)
    expect(totals.totalCashPurchaseDebtPayments).toBe(0)
    expect(totals.totalElectronicPurchaseDebtPayments).toBe(75)
    expect(totals.totalPurchases).toBe(75)
    expect(totals.expectedCashAmount).toBe(100)
    expect(totals.cashReconciliationRequired).toBe(false)
  })

  it('does not close a session while physical cash cannot be reconciled', async () => {
    mockSummaryQueries({
      customers: {
        totalDebtPayments: 50,
        unclassifiedCustomerPayments: 50,
      },
    })

    await expect(service.close('tenant-1', 'cash-1', { closingAmount: 100 } as any))
      .rejects.toBeInstanceOf(ConflictException)
    expect(prisma.cashSession.update).not.toHaveBeenCalled()
  })

  it('rejects a negative physical closing amount', async () => {
    await expect(service.close('tenant-1', 'cash-1', { closingAmount: -100 } as any))
      .rejects.toBeInstanceOf(BadRequestException)
    expect(prisma.cashSession.update).not.toHaveBeenCalled()
  })
})
