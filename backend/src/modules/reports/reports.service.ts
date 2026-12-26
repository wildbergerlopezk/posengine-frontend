import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'
import {
  buildBusinessDateRange,
  BUSINESS_TIME_ZONE,
} from '../dashboard/services/business-time'
import { ReportRangeQueryDto } from './dto/report-range-query.dto'

function escapeCsvCell(value: unknown): string {
  const raw = String(value ?? '')
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`
  }
  return safe
}

@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  private resolveRange(query: ReportRangeQueryDto) {
    const timezone = process.env.BUSINESS_TIME_ZONE || BUSINESS_TIME_ZONE
    const now = new Date()
    const todayStr = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now)

    const defaultFrom = `${todayStr.slice(0, 7)}-01`
    const dateFrom = query.dateFrom ?? defaultFrom
    const dateTo = query.dateTo ?? todayStr

    if (dateFrom > dateTo) {
      throw new BadRequestException('dateFrom no puede ser posterior a dateTo.')
    }

    const range = buildBusinessDateRange(dateFrom, dateTo)
    const start = range?.gte ?? new Date(`${dateFrom}T00:00:00.000Z`)
    const end = range?.lt ?? new Date(`${dateTo}T23:59:59.999Z`)

    return { timezone, dateFrom, dateTo, start, end }
  }

  async getSalesSummary(tenantId: string | null, query: ReportRangeQueryDto) {
    if (!tenantId) {
      throw new ForbiddenException('Se requiere contexto de empresa para generar reportes.')
    }

    const { timezone, dateFrom, dateTo, start, end } = this.resolveRange(query)

    const [totalsRows, returnRows, paymentRows, categoryRows, dailyRows] = await Promise.all([
      this.prisma.$queryRaw<
        Array<{
          salesCount: number
          netRevenue: number
          discountTotal: number
          estimatedCost: number
          unitsSold: number
        }>
      >`
        WITH scoped_sales AS (
          SELECT s.id, s.total, COALESCE(s."discountAmount", 0) AS discount_amount
          FROM sales s
          WHERE s."tenantId" = ${tenantId}
            AND s.status = 'COMPLETED'
            AND s."saleDate" >= ${start}
            AND s."saleDate" < ${end}
        ),
        item_costs AS (
          SELECT
            COALESCE(SUM(si.quantity * COALESCE(p.cost, 0)), 0)::double precision AS estimated_cost,
            COALESCE(SUM(si.quantity), 0)::double precision AS units_sold
          FROM sale_items si
          INNER JOIN scoped_sales ss ON ss.id = si."saleId"
          LEFT JOIN products p ON p.id = si."productId"
        )
        SELECT
          (SELECT COUNT(*)::integer FROM scoped_sales) AS "salesCount",
          (SELECT COALESCE(SUM(total), 0)::double precision FROM scoped_sales) AS "netRevenue",
          (SELECT COALESCE(SUM(discount_amount), 0)::double precision FROM scoped_sales) AS "discountTotal",
          item_costs.estimated_cost AS "estimatedCost",
          item_costs.units_sold AS "unitsSold"
        FROM item_costs
      `,
      this.prisma.$queryRaw<Array<{ confirmedReturns: number }>>`
        SELECT COALESCE(SUM(total), 0)::double precision AS "confirmedReturns"
        FROM sale_returns
        WHERE "tenantId" = ${tenantId}
          AND status = 'CONFIRMED'
          AND "returnDate" >= ${start}
          AND "returnDate" < ${end}
      `,
      this.prisma.$queryRaw<Array<{ method: string; salesCount: number; amount: number }>>`
        WITH scoped_sales AS (
          SELECT s.id, s."paymentMethod", s.total
          FROM sales s
          WHERE s."tenantId" = ${tenantId}
            AND s.status = 'COMPLETED'
            AND s."saleDate" >= ${start}
            AND s."saleDate" < ${end}
        ),
        payment_legs AS (
          SELECT sp."saleId", sp.method::text AS method, sp.amount
          FROM sale_payments sp
          INNER JOIN scoped_sales s ON s.id = sp."saleId"
          WHERE sp."tenantId" = ${tenantId}

          UNION ALL

          SELECT s.id AS "saleId", s."paymentMethod"::text AS method, s.total AS amount
          FROM scoped_sales s
          WHERE NOT EXISTS (
            SELECT 1 FROM sale_payments sp
            WHERE sp."saleId" = s.id AND sp."tenantId" = ${tenantId}
          )
        )
        SELECT
          method,
          COUNT(DISTINCT "saleId")::integer AS "salesCount",
          COALESCE(SUM(amount), 0)::double precision AS amount
        FROM payment_legs
        GROUP BY method
        ORDER BY amount DESC
      `,
      this.prisma.$queryRaw<
        Array<{
          categoryId: string | null
          categoryName: string
          unitsSold: number
          revenue: number
          cost: number
        }>
      >`
        SELECT
          c.id AS "categoryId",
          COALESCE(c.name, 'Sin categoría') AS "categoryName",
          COALESCE(SUM(si.quantity), 0)::double precision AS "unitsSold",
          COALESCE(SUM(si.total), 0)::double precision AS revenue,
          COALESCE(SUM(si.quantity * COALESCE(p.cost, 0)), 0)::double precision AS cost
        FROM sale_items si
        INNER JOIN sales s ON s.id = si."saleId"
        LEFT JOIN products p ON p.id = si."productId"
        LEFT JOIN categories c ON c.id = p."categoryId"
        WHERE s."tenantId" = ${tenantId}
          AND s.status = 'COMPLETED'
          AND s."saleDate" >= ${start}
          AND s."saleDate" < ${end}
        GROUP BY c.id, c.name
        ORDER BY revenue DESC
      `,
      this.prisma.$queryRaw<Array<{ day: string; salesCount: number; revenue: number }>>`
        SELECT
          TO_CHAR((s."saleDate" AT TIME ZONE 'UTC') AT TIME ZONE ${timezone}, 'YYYY-MM-DD') AS day,
          COUNT(*)::integer AS "salesCount",
          COALESCE(SUM(s.total), 0)::double precision AS revenue
        FROM sales s
        WHERE s."tenantId" = ${tenantId}
          AND s.status = 'COMPLETED'
          AND s."saleDate" >= ${start}
          AND s."saleDate" < ${end}
        GROUP BY 1
        ORDER BY 1 ASC
      `,
    ])

    const totals = totalsRows[0] ?? {
      salesCount: 0,
      netRevenue: 0,
      discountTotal: 0,
      estimatedCost: 0,
      unitsSold: 0,
    }
    const confirmedReturns = Number(returnRows[0]?.confirmedReturns ?? 0)
    const netRevenue = Number(totals.netRevenue ?? 0)
    const discountTotal = Number(totals.discountTotal ?? 0)
    const grossRevenue = Math.round((netRevenue + discountTotal) * 100) / 100
    const netAfterReturns = Math.round((netRevenue - confirmedReturns) * 100) / 100
    const estimatedCost = Math.round(Number(totals.estimatedCost ?? 0) * 100) / 100
    const grossProfit = Math.round((netAfterReturns - estimatedCost) * 100) / 100
    const marginPercent =
      netAfterReturns > 0
        ? Math.round((grossProfit / netAfterReturns) * 10_000) / 100
        : 0

    return {
      timezone,
      range: { dateFrom, dateTo },
      totals: {
        salesCount: Number(totals.salesCount ?? 0),
        unitsSold: Number(totals.unitsSold ?? 0),
        grossRevenue,
        discountTotal,
        netRevenue,
        confirmedReturns,
        netAfterReturns,
        estimatedCost,
        grossProfit,
        marginPercent,
      },
      byPaymentMethod: paymentRows.map((row) => ({
        method: row.method,
        salesCount: Number(row.salesCount),
        amount: Math.round(Number(row.amount) * 100) / 100,
      })),
      byCategory: categoryRows.map((row) => {
        const revenue = Math.round(Number(row.revenue) * 100) / 100
        const cost = Math.round(Number(row.cost) * 100) / 100
        const profit = Math.round((revenue - cost) * 100) / 100
        return {
          categoryId: row.categoryId,
          categoryName: row.categoryName,
          unitsSold: Number(row.unitsSold),
          revenue,
          cost,
          profit,
          marginPercent: revenue > 0 ? Math.round((profit / revenue) * 10_000) / 100 : 0,
        }
      }),
      dailySeries: dailyRows.map((row) => ({
        day: row.day,
        salesCount: Number(row.salesCount),
        revenue: Math.round(Number(row.revenue) * 100) / 100,
      })),
    }
  }

  async getProductProfitability(tenantId: string | null, query: ReportRangeQueryDto) {
    if (!tenantId) {
      throw new ForbiddenException('Se requiere contexto de empresa para generar reportes.')
    }

    const { timezone, dateFrom, dateTo, start, end } = this.resolveRange(query)
    const limit = query.limit ?? 50

    const rows = await this.prisma.$queryRaw<
      Array<{
        productId: string
        productName: string
        sku: string | null
        unitsSold: number
        revenue: number
        costTotal: number
      }>
    >`
      SELECT
        p.id AS "productId",
        p.name AS "productName",
        p.sku AS sku,
        COALESCE(SUM(si.quantity), 0)::double precision AS "unitsSold",
        COALESCE(SUM(si.total), 0)::double precision AS revenue,
        COALESCE(SUM(si.quantity * COALESCE(p.cost, 0)), 0)::double precision AS "costTotal"
      FROM sale_items si
      INNER JOIN sales s ON s.id = si."saleId"
      INNER JOIN products p ON p.id = si."productId"
      WHERE s."tenantId" = ${tenantId}
        AND s.status = 'COMPLETED'
        AND s."saleDate" >= ${start}
        AND s."saleDate" < ${end}
      GROUP BY p.id, p.name, p.sku
      ORDER BY revenue DESC
      LIMIT ${limit}
    `

    return {
      timezone,
      range: { dateFrom, dateTo },
      items: rows.map((row) => {
        const revenue = Math.round(Number(row.revenue) * 100) / 100
        const costTotal = Math.round(Number(row.costTotal) * 100) / 100
        const grossProfit = Math.round((revenue - costTotal) * 100) / 100
        return {
          productId: row.productId,
          productName: row.productName,
          sku: row.sku,
          unitsSold: Number(row.unitsSold),
          revenue,
          costTotal,
          grossProfit,
          marginPercent: revenue > 0 ? Math.round((grossProfit / revenue) * 10_000) / 100 : 0,
        }
      }),
    }
  }

  async exportSalesCsv(tenantId: string | null, query: ReportRangeQueryDto): Promise<{
    filename: string
    csv: string
  }> {
    if (!tenantId) {
      throw new ForbiddenException('Se requiere contexto de empresa para exportar reportes.')
    }

    const { dateFrom, dateTo, start, end } = this.resolveRange(query)
    const rows = await this.prisma.sale.findMany({
      where: {
        tenantId,
        status: 'COMPLETED',
        saleDate: { gte: start, lt: end },
      },
      orderBy: [{ saleDate: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        saleDate: true,
        paymentMethod: true,
        paymentStatus: true,
        discountAmount: true,
        total: true,
        remainingBalance: true,
        customer: { select: { name: true } },
        createdByUser: { select: { name: true } },
        salePayments: { select: { method: true, amount: true } },
      },
    })

    const header = [
      'saleId',
      'saleDate',
      'customer',
      'cashier',
      'paymentMethod',
      'paymentStatus',
      'discountAmount',
      'total',
      'remainingBalance',
    ].join(',')

    const lines = rows.map((row) => {
      const paymentMethodLabel =
        row.salePayments && row.salePayments.length > 1
          ? row.salePayments
              .map((payment) => `${payment.method}:${Number(payment.amount)}`)
              .join('+')
          : row.paymentMethod

      return [
        row.id,
        row.saleDate.toISOString(),
        row.customer?.name ?? 'Consumidor Final',
        row.createdByUser?.name ?? '',
        paymentMethodLabel,
        row.paymentStatus,
        Number(row.discountAmount ?? 0),
        Number(row.total),
        Number(row.remainingBalance),
      ]
        .map(escapeCsvCell)
        .join(',')
    })

    return {
      filename: `ventas_${dateFrom}_${dateTo}.csv`,
      csv: [header, ...lines].join('\r\n'),
    }
  }
}
