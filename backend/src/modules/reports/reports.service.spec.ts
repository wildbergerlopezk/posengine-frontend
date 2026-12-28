jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}))
jest.mock('../../generated/prisma/client', () => ({
  Prisma: {
    sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values }),
    empty: { strings: [''], values: [] },
  },
}))

import { BadRequestException, ForbiddenException } from '@nestjs/common'
import { ReportsService } from './reports.service'

describe('ReportsService SQL aggregation and CSV export', () => {
  const prisma: any = {
    $queryRaw: jest.fn(),
    sale: { findMany: jest.fn() },
  }
  const service = new ReportsService(prisma)

  beforeEach(() => {
    jest.resetAllMocks()
  })

  it('rejects requests without tenantId or with inverted date range', async () => {
    await expect(service.getSalesSummary(null, {})).rejects.toBeInstanceOf(ForbiddenException)
    await expect(
      service.getSalesSummary('t1', { dateFrom: '2026-12-31', dateTo: '2026-12-01' }),
    ).rejects.toBeInstanceOf(BadRequestException)
  })

  it('computes real profitability using product cost and returns breakdown', async () => {
    prisma.$queryRaw
      .mockResolvedValueOnce([
        {
          salesCount: 12,
          netRevenue: 1_000_000,
          discountTotal: 50_000,
          estimatedCost: 600_000,
          unitsSold: 45,
        },
      ])
      .mockResolvedValueOnce([{ confirmedReturns: 100_000 }])
      .mockResolvedValueOnce([{ method: 'CASH', salesCount: 10, amount: 800_000 }])
      .mockResolvedValueOnce([
        { categoryId: 'cat-1', categoryName: 'Bebidas', unitsSold: 20, revenue: 500_000, cost: 300_000 },
      ])
      .mockResolvedValueOnce([{ day: '2026-12-10', salesCount: 12, revenue: 1_000_000 }])

    const result = await service.getSalesSummary('t1', {
      dateFrom: '2026-12-01',
      dateTo: '2026-12-31',
    })

    expect(result.totals).toEqual({
      salesCount: 12,
      unitsSold: 45,
      grossRevenue: 1_050_000,
      discountTotal: 50_000,
      netRevenue: 1_000_000,
      confirmedReturns: 100_000,
      netAfterReturns: 900_000,
      estimatedCost: 600_000,
      grossProfit: 300_000,
      marginPercent: 33.33,
    })
    expect(result.byCategory[0]).toMatchObject({
      categoryName: 'Bebidas',
      profit: 200_000,
      marginPercent: 40,
    })
  })

  it('escapes CSV formula injection prefixes in exportSalesCsv()', async () => {
    prisma.sale.findMany.mockResolvedValue([
      {
        id: 's1',
        saleDate: new Date('2026-12-15T12:00:00Z'),
        paymentMethod: 'CASH',
        paymentStatus: 'PAID',
        discountAmount: 0,
        total: 50000,
        remainingBalance: 0,
        customer: { name: '=CMD("calc")' },
        createdByUser: { name: 'Ana, Cajera' },
      },
    ])

    const { filename, csv } = await service.exportSalesCsv('t1', {
      dateFrom: '2026-12-01',
      dateTo: '2026-12-31',
    })

    expect(filename).toBe('ventas_2026-12-01_2026-12-31.csv')
    expect(csv).toContain(`'=CMD(""calc"")"`)
    expect(csv).toContain('"Ana, Cajera"')
  })

  it('aggregates byPaymentMethod from sale_payments and formats mixed payments in CSV', async () => {
    prisma.$queryRaw
      .mockResolvedValueOnce([
        { salesCount: 1, netRevenue: 180, discountTotal: 0, estimatedCost: 120, unitsSold: 2 },
      ])
      .mockResolvedValueOnce([{ confirmedReturns: 0 }])
      .mockResolvedValueOnce([
        { method: 'TRANSFER', salesCount: 1, amount: 100 },
        { method: 'CASH', salesCount: 1, amount: 80 },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])

    const summary = await service.getSalesSummary('t1', {
      dateFrom: '2026-12-01',
      dateTo: '2026-12-31',
    })
    const paymentQuerySql = prisma.$queryRaw.mock.calls[2][0].join(' ')
    expect(paymentQuerySql).toContain('sale_payments')
    expect(paymentQuerySql).toContain('NOT EXISTS')
    expect(summary.byPaymentMethod).toEqual([
      { method: 'TRANSFER', salesCount: 1, amount: 100 },
      { method: 'CASH', salesCount: 1, amount: 80 },
    ])

    prisma.sale.findMany.mockResolvedValue([
      {
        id: 's-mixed',
        saleDate: new Date('2026-12-15T12:00:00Z'),
        paymentMethod: 'CASH',
        paymentStatus: 'PAID',
        discountAmount: 0,
        total: 180,
        remainingBalance: 0,
        customer: null,
        createdByUser: null,
        salePayments: [
          { method: 'CASH', amount: 80 },
          { method: 'TRANSFER', amount: 100 },
        ],
      },
    ])

    const { csv } = await service.exportSalesCsv('t1', {
      dateFrom: '2026-12-01',
      dateTo: '2026-12-31',
    })
    expect(csv).toContain('CASH:80+TRANSFER:100')
  })

  it('returns topSelling and leastSelling product performance metrics', async () => {
    prisma.$queryRaw
      .mockResolvedValueOnce([{ distinctProductsSold: 2, totalUnitsSold: 15, totalRevenue: 450_000 }])
      .mockResolvedValueOnce([
        {
          productId: 'p1',
          productName: 'Aceite 20W50',
          sku: 'SKU-1',
          imageUrl: null,
          categoryName: 'Lubricantes',
          stock: 10,
          unitType: 'UNIT',
          unitsSold: 12,
          revenue: 360_000,
          costTotal: 240_000,
          lastSoldAt: '2026-12-20T12:00:00.000Z',
        },
      ])
      .mockResolvedValueOnce([
        {
          productId: 'p2',
          productName: 'Filtro Viejo',
          sku: 'SKU-2',
          imageUrl: null,
          categoryName: 'Filtros',
          stock: 8,
          unitType: 'UNIT',
          unitsSold: 0,
          revenue: 0,
          costTotal: 0,
          lastSoldAt: null,
        },
      ])

    const result = await service.getProductPerformance('t1', {
      dateFrom: '2026-12-01',
      dateTo: '2026-12-31',
      sortBy: 'units',
      includeZeroSales: true,
      limit: 10,
    })

    expect(result.summary).toEqual({
      distinctProductsSold: 2,
      totalUnitsSold: 15,
      totalRevenue: 450_000,
    })
    expect(result.topSelling[0]).toMatchObject({
      productId: 'p1',
      grossProfit: 120_000,
      marginPercent: 33.33,
    })
    expect(result.leastSelling[0]).toMatchObject({
      productId: 'p2',
      unitsSold: 0,
      lastSoldAt: null,
    })
  })

  it('computes stagnant stock summary and paginated items', async () => {
    prisma.$queryRaw
      .mockResolvedValueOnce([
        { totalProducts: 1, totalUnits: 20, totalImmobilizedCapital: 1_000_000 },
      ])
      .mockResolvedValueOnce([
        {
          productId: 'p-stag',
          productName: 'Casco XL',
          sku: 'SKU-9',
          barcode: '78400001',
          imageUrl: null,
          categoryName: 'Accesorios',
          stock: 20,
          unitType: 'UNIT',
          cost: 50_000,
          price: 80_000,
          immobilizedCapital: 1_000_000,
          unitsSoldInPeriod: 0,
          lastSoldAt: '2026-10-01T10:00:00.000Z',
          daysWithoutSale: 86,
        },
      ])

    const result = await service.getStagnantStock('t1', {
      days: 30,
      maxUnitsSold: 0,
      page: 1,
      limit: 20,
      search: 'casco',
    })

    expect(result.total).toBe(1)
    expect(result.summary).toEqual({
      totalProducts: 1,
      totalUnits: 20,
      totalImmobilizedCapital: 1_000_000,
    })
    expect(result.items[0]).toMatchObject({
      productId: 'p-stag',
      daysWithoutSale: 86,
      immobilizedCapital: 1_000_000,
    })
  })
})
