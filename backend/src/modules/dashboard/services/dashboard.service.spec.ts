jest.mock('../../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}))

import { ForbiddenException } from '@nestjs/common'
import { PaymentMethod } from '../../../generated/prisma/enums'
import { CashSessionService } from '../../cash-session/cash-session.service'
import { PrismaService } from '../../../prisma/prisma.service'
import { DashboardService } from './dashboard.service'

describe('DashboardService operational metrics', () => {
  const date = new Date('2026-11-13T01:00:00.000Z')
  const prisma = {
    $queryRaw: jest.fn(),
    customer: { aggregate: jest.fn() },
    sale: { findMany: jest.fn() },
    productRequest: { count: jest.fn() },
  }
  const cashSessionService = { getCurrentSummary: jest.fn() }
  let service: DashboardService

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(date)
    jest.clearAllMocks()
    prisma.$queryRaw
      .mockResolvedValueOnce([{
        todayBilling: 1_500_000,
        todaySalesCount: 2,
        todayCreditBalance: 800_000,
        yesterdayBilling: 950_000,
        yesterdaySalesCount: 3,
        monthBilling: 4_250_000,
        monthSalesCount: 11,
        todayReturns: 50_000,
        monthReturns: 150_000,
        dailySales: [
          { date: '2026-11-11', total: 950_000, salesCount: 3 },
          { date: '2026-11-12', total: 1_500_000, salesCount: 2 },
        ],
      }])
      .mockResolvedValueOnce([
        { method: PaymentMethod.CASH, amount: 800_000 },
        { method: PaymentMethod.TRANSFER, amount: 200_000 },
        { method: PaymentMethod.CREDIT, amount: 50_000 },
      ])
      .mockResolvedValueOnce([{
        monthEstimatedCost: 2_870_000,
        monthPurchasesTotal: 2_100_000,
        monthPurchasesCount: 4,
        payablesBalance: 1_250_000,
        payablesCount: 2,
        topProducts: [
          { id: 'product-2', name: 'Yerba 1kg', unitType: 'UNIT', unitsSold: 18, revenue: 540_000 },
        ],
      }])
      .mockResolvedValueOnce([{
        lowStockCount: 12,
        outOfStockCount: 2,
        stagnantCount: 7,
        stagnantCapital: 3_500_000,
        items: [{ id: 'product-1', name: 'Producto', stock: 0, stockMinimum: 3, unitType: 'KG' }],
      }])
    prisma.customer.aggregate.mockResolvedValue({ _count: { id: 3 }, _sum: { currentDebt: 8_750_000 } })
    prisma.productRequest.count.mockResolvedValue(5)
    prisma.sale.findMany.mockResolvedValue([{
      id: 'sale-1',
      total: 500_000,
      saleDate: new Date('2026-11-13T00:30:00.000Z'),
      paymentMethod: PaymentMethod.CASH,
      customer: null,
      _count: { items: 1 },
    }])
    cashSessionService.getCurrentSummary.mockResolvedValue({
      session: { id: 'cash-1', expectedCashAmount: 2_800_000, cashReconciliationRequired: false },
    })
    service = new DashboardService(prisma as unknown as PrismaService, cashSessionService as unknown as CashSessionService)
  })

  afterEach(() => jest.useRealTimers())

  it('separates billing from tender collections and keeps unclassified payments visible', async () => {
    const result = await service.getStats('tenant-a')

    expect(result).toMatchObject({
      timezone: 'America/Asuncion',
      billing: {
        today: 1_500_000, todayReturns: 50_000, netToday: 1_450_000,
        todaySalesCount: 2, todayAverageTicket: 725_000, creditBalanceToday: 800_000,
        yesterday: 950_000, yesterdaySalesCount: 3,
        month: 4_250_000, monthReturns: 150_000, netMonth: 4_100_000,
        monthSalesCount: 11,
        monthEstimatedCost: 2_870_000,
        monthEstimatedProfit: 1_230_000,
        monthMarginPercent: 30,
      },
      collections: {
        today: 1_050_000,
        cash: 800_000,
        electronic: 200_000,
        unclassified: 50_000,
      },
      cash: { status: 'OPEN', expectedAmount: 2_800_000, reconciliationPending: false },
      receivables: { balance: 8_750_000, customersCount: 3 },
      purchases: { monthTotal: 2_100_000, monthCount: 4 },
      payables: { balance: 1_250_000, debtsCount: 2 },
      stock: {
        lowStockCount: 12,
        outOfStockCount: 2,
        stagnantCount: 7,
        stagnantCapital: 3_500_000,
        stagnantDaysThreshold: 30,
        pendingRequestsCount: 5,
      },
      topProducts: [
        { id: 'product-2', name: 'Yerba 1kg', unitType: 'UNIT', unitsSold: 18, revenue: 540_000 },
      ],
    })
    expect(result.dailySales).toHaveLength(7)
    expect(result.dailySales[6]).toEqual({ date: '2026-11-12', total: 1_500_000, salesCount: 2 })
    expect(result.dailySales[5]).toEqual({ date: '2026-11-11', total: 950_000, salesCount: 3 })
    expect(result.recentSales[0]).toMatchObject({
      customerName: 'Consumidor Final',
      paymentType: 'CASH',
      itemCount: 1,
    })
    expect(prisma.customer.aggregate).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 'tenant-a', isActive: true, currentDebt: { gt: 0 } },
    }))
    expect(prisma.sale.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ tenantId: 'tenant-a', status: 'COMPLETED' }),
      orderBy: [{ saleDate: 'desc' }, { id: 'desc' }],
      take: 5,
    }))
    expect(cashSessionService.getCurrentSummary).toHaveBeenCalledWith('tenant-a')
  })

  it('never executes global aggregates without an authenticated tenant context', async () => {
    await expect(service.getStats(null)).rejects.toBeInstanceOf(ForbiddenException)
    expect(prisma.$queryRaw).not.toHaveBeenCalled()
    expect(prisma.customer.aggregate).not.toHaveBeenCalled()
    expect(cashSessionService.getCurrentSummary).not.toHaveBeenCalled()
  })

  it('returns a closed register without inventing an expected cash amount', async () => {
    cashSessionService.getCurrentSummary.mockResolvedValue({ session: null })

    const result = await service.getStats('tenant-a')

    expect(result.cash).toEqual({ status: 'CLOSED', expectedAmount: null, reconciliationPending: false })
  })
})
