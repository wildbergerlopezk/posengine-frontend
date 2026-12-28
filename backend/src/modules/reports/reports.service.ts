import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common'
import { Prisma } from '../../generated/prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import {
  buildBusinessDateRange,
  BUSINESS_TIME_ZONE,
} from '../dashboard/services/business-time'
import { ReportRangeQueryDto } from './dto/report-range-query.dto'
import { ProductPerformanceQueryDto } from './dto/product-performance-query.dto'
import { StagnantStockQueryDto } from './dto/stagnant-stock-query.dto'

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

  private resolveRange(query: ReportRangeQueryDto, defaultDaysBack?: number) {
    const timezone = process.env.BUSINESS_TIME_ZONE || BUSINESS_TIME_ZONE
    const now = new Date()
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
    const todayStr = formatter.format(now)

    let defaultFrom = `${todayStr.slice(0, 7)}-01`
    if (defaultDaysBack && defaultDaysBack > 0) {
      const fromDate = new Date(now.getTime() - (defaultDaysBack - 1) * 24 * 60 * 60 * 1000)
      defaultFrom = formatter.format(fromDate)
    }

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

  async getProductPerformance(tenantId: string | null, query: ProductPerformanceQueryDto) {
    if (!tenantId) {
      throw new ForbiddenException('Se requiere contexto de empresa para generar reportes.')
    }

    const { timezone, dateFrom, dateTo, start, end } = this.resolveRange(query, 30)
    const limit = Math.min(100, Math.max(1, query.limit ?? 20))
    const sortBy = query.sortBy === 'revenue' ? 'revenue' : 'units'
    const includeZeroSales = Boolean(query.includeZeroSales)

    const topOrderSql =
      sortBy === 'revenue'
        ? Prisma.sql`ORDER BY "revenue" DESC, "unitsSold" DESC, p.name ASC`
        : Prisma.sql`ORDER BY "unitsSold" DESC, "revenue" DESC, p.name ASC`

    const leastOrderSql =
      sortBy === 'revenue'
        ? Prisma.sql`ORDER BY "revenue" ASC, "unitsSold" ASC, p.stock DESC, p.name ASC`
        : Prisma.sql`ORDER BY "unitsSold" ASC, "revenue" ASC, p.stock DESC, p.name ASC`

    type PerformanceRow = {
      productId: string
      productName: string
      sku: string | null
      imageUrl: string | null
      categoryName: string
      stock: number
      unitType: string
      unitsSold: number
      revenue: number
      costTotal: number
      lastSoldAt: Date | string | null
    }

    const mapRow = (row: PerformanceRow) => {
      const revenue = Math.round(Number(row.revenue ?? 0) * 100) / 100
      const costTotal = Math.round(Number(row.costTotal ?? 0) * 100) / 100
      const grossProfit = Math.round((revenue - costTotal) * 100) / 100
      return {
        productId: row.productId,
        productName: row.productName,
        sku: row.sku,
        imageUrl: row.imageUrl,
        categoryName: row.categoryName,
        stock: Number(row.stock ?? 0),
        unitType: row.unitType,
        unitsSold: Math.round(Number(row.unitsSold ?? 0) * 1000) / 1000,
        revenue,
        costTotal,
        grossProfit,
        marginPercent: revenue > 0 ? Math.round((grossProfit / revenue) * 10_000) / 100 : 0,
        lastSoldAt: row.lastSoldAt ? new Date(row.lastSoldAt).toISOString() : null,
      }
    }

    const [summaryRows, topRows, leastRows] = await Promise.all([
      this.prisma.$queryRaw<
        Array<{
          distinctProductsSold: number
          totalUnitsSold: number
          totalRevenue: number
        }>
      >`
        SELECT
          COUNT(DISTINCT si."productId")::integer AS "distinctProductsSold",
          COALESCE(SUM(si.quantity), 0)::double precision AS "totalUnitsSold",
          COALESCE(SUM(si.total), 0)::double precision AS "totalRevenue"
        FROM sale_items si
        INNER JOIN sales s ON s.id = si."saleId"
        WHERE s."tenantId" = ${tenantId}
          AND s.status = 'COMPLETED'
          AND s."saleDate" >= ${start}
          AND s."saleDate" < ${end}
      `,
      this.prisma.$queryRaw<PerformanceRow[]>`
        WITH sales_agg AS (
          SELECT
            si."productId",
            COALESCE(SUM(si.quantity), 0)::double precision AS "unitsSold",
            COALESCE(SUM(si.total), 0)::double precision AS revenue,
            MAX(s."saleDate") AS "lastSoldAt"
          FROM sale_items si
          INNER JOIN sales s ON s.id = si."saleId"
          WHERE s."tenantId" = ${tenantId}
            AND s.status = 'COMPLETED'
            AND s."saleDate" >= ${start}
            AND s."saleDate" < ${end}
          GROUP BY si."productId"
        )
        SELECT
          p.id AS "productId",
          p.name AS "productName",
          p.sku AS sku,
          p."imageUrl" AS "imageUrl",
          COALESCE(c.name, 'Sin categoría') AS "categoryName",
          p.stock::double precision AS stock,
          p."unitType"::text AS "unitType",
          sa."unitsSold",
          sa.revenue,
          (sa."unitsSold" * COALESCE(p.cost, 0))::double precision AS "costTotal",
          sa."lastSoldAt"
        FROM sales_agg sa
        INNER JOIN products p ON p.id = sa."productId" AND p."tenantId" = ${tenantId}
        LEFT JOIN categories c ON c.id = p."categoryId"
        ${topOrderSql}
        LIMIT ${limit}
      `,
      includeZeroSales
        ? this.prisma.$queryRaw<PerformanceRow[]>`
            WITH sales_agg AS (
              SELECT
                si."productId",
                COALESCE(SUM(si.quantity), 0)::double precision AS "unitsSold",
                COALESCE(SUM(si.total), 0)::double precision AS revenue,
                MAX(s."saleDate") AS "lastSoldAt"
              FROM sale_items si
              INNER JOIN sales s ON s.id = si."saleId"
              WHERE s."tenantId" = ${tenantId}
                AND s.status = 'COMPLETED'
                AND s."saleDate" >= ${start}
                AND s."saleDate" < ${end}
              GROUP BY si."productId"
            )
            SELECT
              p.id AS "productId",
              p.name AS "productName",
              p.sku AS sku,
              p."imageUrl" AS "imageUrl",
              COALESCE(c.name, 'Sin categoría') AS "categoryName",
              p.stock::double precision AS stock,
              p."unitType"::text AS "unitType",
              COALESCE(sa."unitsSold", 0)::double precision AS "unitsSold",
              COALESCE(sa.revenue, 0)::double precision AS revenue,
              (COALESCE(sa."unitsSold", 0) * COALESCE(p.cost, 0))::double precision AS "costTotal",
              sa."lastSoldAt"
            FROM products p
            LEFT JOIN sales_agg sa ON sa."productId" = p.id
            LEFT JOIN categories c ON c.id = p."categoryId"
            WHERE p."tenantId" = ${tenantId}
              AND p."isActive" = true
              AND (sa."productId" IS NOT NULL OR p.stock > 0)
            ${leastOrderSql}
            LIMIT ${limit}
          `
        : this.prisma.$queryRaw<PerformanceRow[]>`
            WITH sales_agg AS (
              SELECT
                si."productId",
                COALESCE(SUM(si.quantity), 0)::double precision AS "unitsSold",
                COALESCE(SUM(si.total), 0)::double precision AS revenue,
                MAX(s."saleDate") AS "lastSoldAt"
              FROM sale_items si
              INNER JOIN sales s ON s.id = si."saleId"
              WHERE s."tenantId" = ${tenantId}
                AND s.status = 'COMPLETED'
                AND s."saleDate" >= ${start}
                AND s."saleDate" < ${end}
              GROUP BY si."productId"
            )
            SELECT
              p.id AS "productId",
              p.name AS "productName",
              p.sku AS sku,
              p."imageUrl" AS "imageUrl",
              COALESCE(c.name, 'Sin categoría') AS "categoryName",
              p.stock::double precision AS stock,
              p."unitType"::text AS "unitType",
              sa."unitsSold",
              sa.revenue,
              (sa."unitsSold" * COALESCE(p.cost, 0))::double precision AS "costTotal",
              sa."lastSoldAt"
            FROM sales_agg sa
            INNER JOIN products p ON p.id = sa."productId" AND p."tenantId" = ${tenantId}
            LEFT JOIN categories c ON c.id = p."categoryId"
            WHERE p."isActive" = true
            ${leastOrderSql}
            LIMIT ${limit}
          `,
    ])

    const summary = summaryRows[0] ?? {
      distinctProductsSold: 0,
      totalUnitsSold: 0,
      totalRevenue: 0,
    }

    return {
      timezone,
      range: { dateFrom, dateTo },
      sortBy,
      includeZeroSales,
      summary: {
        distinctProductsSold: Number(summary.distinctProductsSold ?? 0),
        totalUnitsSold: Math.round(Number(summary.totalUnitsSold ?? 0) * 1000) / 1000,
        totalRevenue: Math.round(Number(summary.totalRevenue ?? 0) * 100) / 100,
      },
      topSelling: topRows.map(mapRow),
      leastSelling: leastRows.map(mapRow),
    }
  }

  async getStagnantStock(tenantId: string | null, query: StagnantStockQueryDto) {
    if (!tenantId) {
      throw new ForbiddenException('Se requiere contexto de empresa para generar reportes.')
    }

    const days = Math.min(365, Math.max(7, query.days ?? 30))
    const maxUnitsSold = Math.min(100, Math.max(0, query.maxUnitsSold ?? 0))
    const page = Math.max(1, query.page ?? 1)
    const limit = Math.min(100, Math.max(1, query.limit ?? 20))
    const offset = (page - 1) * limit
    const search = query.search?.trim()
    const searchPattern = search ? `%${search}%` : null
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000)

    const searchClause = searchPattern
      ? Prisma.sql`AND (p.name ILIKE ${searchPattern} OR p.sku ILIKE ${searchPattern} OR p.barcode ILIKE ${searchPattern})`
      : Prisma.empty

    const [summaryRows, itemRows] = await Promise.all([
      this.prisma.$queryRaw<
        Array<{
          totalProducts: number
          totalUnits: number
          totalImmobilizedCapital: number
        }>
      >`
        WITH period_sales AS (
          SELECT
            si."productId",
            COALESCE(SUM(si.quantity), 0)::double precision AS "unitsSold"
          FROM sale_items si
          INNER JOIN sales s ON s.id = si."saleId"
          WHERE s."tenantId" = ${tenantId}
            AND s.status = 'COMPLETED'
            AND s."saleDate" >= ${cutoff}
          GROUP BY si."productId"
        )
        SELECT
          COUNT(*)::integer AS "totalProducts",
          COALESCE(SUM(p.stock), 0)::double precision AS "totalUnits",
          COALESCE(SUM(p.stock * COALESCE(p.cost, 0)), 0)::double precision AS "totalImmobilizedCapital"
        FROM products p
        LEFT JOIN period_sales ps ON ps."productId" = p.id
        WHERE p."tenantId" = ${tenantId}
          AND p."isActive" = true
          AND p.stock > 0
          AND p."createdAt" <= ${cutoff}
          AND COALESCE(ps."unitsSold", 0) <= ${maxUnitsSold}
          ${searchClause}
      `,
      this.prisma.$queryRaw<
        Array<{
          productId: string
          productName: string
          sku: string | null
          barcode: string | null
          imageUrl: string | null
          categoryName: string
          stock: number
          unitType: string
          cost: number
          price: number
          immobilizedCapital: number
          unitsSoldInPeriod: number
          lastSoldAt: Date | string | null
          daysWithoutSale: number
        }>
      >`
        WITH period_sales AS (
          SELECT
            si."productId",
            COALESCE(SUM(si.quantity), 0)::double precision AS "unitsSold"
          FROM sale_items si
          INNER JOIN sales s ON s.id = si."saleId"
          WHERE s."tenantId" = ${tenantId}
            AND s.status = 'COMPLETED'
            AND s."saleDate" >= ${cutoff}
          GROUP BY si."productId"
        ),
        stagnant AS (
          SELECT
            p.id,
            p.name,
            p.sku,
            p.barcode,
            p."imageUrl",
            p."categoryId",
            p.stock,
            p."unitType",
            COALESCE(p.cost, 0)::double precision AS cost,
            COALESCE(p.price, 0)::double precision AS price,
            (p.stock * COALESCE(p.cost, 0))::double precision AS "immobilizedCapital",
            COALESCE(ps."unitsSold", 0)::double precision AS "unitsSoldInPeriod",
            p."createdAt"
          FROM products p
          LEFT JOIN period_sales ps ON ps."productId" = p.id
          WHERE p."tenantId" = ${tenantId}
            AND p."isActive" = true
            AND p.stock > 0
            AND p."createdAt" <= ${cutoff}
            AND COALESCE(ps."unitsSold", 0) <= ${maxUnitsSold}
            ${searchClause}
          ORDER BY "immobilizedCapital" DESC, p."createdAt" ASC, p.id ASC
          LIMIT ${limit}
          OFFSET ${offset}
        ),
        last_sale AS (
          SELECT
            si."productId",
            MAX(s."saleDate") AS "lastSoldAt"
          FROM sale_items si
          INNER JOIN sales s ON s.id = si."saleId"
          WHERE s."tenantId" = ${tenantId}
            AND s.status = 'COMPLETED'
            AND si."productId" IN (SELECT id FROM stagnant)
          GROUP BY si."productId"
        )
        SELECT
          st.id AS "productId",
          st.name AS "productName",
          st.sku AS sku,
          st.barcode AS barcode,
          st."imageUrl" AS "imageUrl",
          COALESCE(c.name, 'Sin categoría') AS "categoryName",
          st.stock::double precision AS stock,
          st."unitType"::text AS "unitType",
          st.cost,
          st.price,
          st."immobilizedCapital",
          st."unitsSoldInPeriod",
          ls."lastSoldAt",
          GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - COALESCE(ls."lastSoldAt", st."createdAt"))) / 86400))::integer AS "daysWithoutSale"
        FROM stagnant st
        LEFT JOIN last_sale ls ON ls."productId" = st.id
        LEFT JOIN categories c ON c.id = st."categoryId"
        ORDER BY st."immobilizedCapital" DESC, "daysWithoutSale" DESC, st.id ASC
      `,
    ])

    const summary = summaryRows[0] ?? {
      totalProducts: 0,
      totalUnits: 0,
      totalImmobilizedCapital: 0,
    }

    return {
      days,
      maxUnitsSold,
      page,
      limit,
      total: Number(summary.totalProducts ?? 0),
      summary: {
        totalProducts: Number(summary.totalProducts ?? 0),
        totalUnits: Math.round(Number(summary.totalUnits ?? 0) * 1000) / 1000,
        totalImmobilizedCapital: Math.round(Number(summary.totalImmobilizedCapital ?? 0) * 100) / 100,
      },
      items: itemRows.map((row) => ({
        productId: row.productId,
        productName: row.productName,
        sku: row.sku,
        barcode: row.barcode,
        imageUrl: row.imageUrl,
        categoryName: row.categoryName,
        stock: Number(row.stock ?? 0),
        unitType: row.unitType,
        cost: Math.round(Number(row.cost ?? 0) * 100) / 100,
        price: Math.round(Number(row.price ?? 0) * 100) / 100,
        immobilizedCapital: Math.round(Number(row.immobilizedCapital ?? 0) * 100) / 100,
        unitsSoldInPeriod: Math.round(Number(row.unitsSoldInPeriod ?? 0) * 1000) / 1000,
        lastSoldAt: row.lastSoldAt ? new Date(row.lastSoldAt).toISOString() : null,
        daysWithoutSale: Number(row.daysWithoutSale ?? 0),
      })),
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
