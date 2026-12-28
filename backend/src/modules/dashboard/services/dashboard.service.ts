import { ForbiddenException, Injectable, Logger } from '@nestjs/common'
import { PaymentMethod, SaleStatus } from '../../../generated/prisma/enums'
import { PrismaService } from '../../../prisma/prisma.service'
import { CashSessionService } from '../../cash-session/cash-session.service'
import { BUSINESS_TIME_ZONE, getBusinessCalendarWindow, toUtcTimestampWithoutZone } from './business-time'

function isMissingRelation(error: unknown, relationPattern: RegExp): boolean {
  if (!error || typeof error !== 'object') return false

  const prismaError = error as {
    code?: unknown
    meta?: { code?: unknown; message?: unknown }
    message?: unknown
  }
  const databaseCode = prismaError.meta?.code
  const databaseMessage = [prismaError.meta?.message, prismaError.message]
    .filter((part): part is string => typeof part === 'string')
    .join(' ')

  return prismaError.code === 'P2010' &&
    (databaseCode === '42P01' || databaseMessage.includes('42P01')) &&
    relationPattern.test(databaseMessage)
}

function isMissingSaleReturnsTable(error: unknown): boolean {
  return isMissingRelation(error, /sale_returns/i)
}

function isMissingSalePaymentsTable(error: unknown): boolean {
  return isMissingRelation(error, /sale_payments/i)
}

@Injectable()
export class DashboardService {
  private readonly logger = new Logger(DashboardService.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly cashSessionService: CashSessionService,
  ) {}

  async getStats(tenantId: string | null | undefined) {
    if (!tenantId) throw new ForbiddenException('Seleccioná un comercio para consultar el Dashboard.')

    const window = getBusinessCalendarWindow()
    const asOf = toUtcTimestampWithoutZone(window.asOf)
    const todayStart = toUtcTimestampWithoutZone(window.startOfToday)
    const monthStart = toUtcTimestampWithoutZone(window.startOfMonth)
    const earliestDate = window.startOfWeek < window.startOfMonth ? window.startOfWeek : window.startOfMonth
    const earliestStart = toUtcTimestampWithoutZone(earliestDate)
    const yesterdayKey = window.days[window.days.length - 2]?.date ?? window.today
    let returnTrackingAvailable = true

    type SalesMetricsRow = {
      todayBilling: number
      todaySalesCount: number
      todayCreditBalance: number
      yesterdayBilling: number
      yesterdaySalesCount: number
      monthBilling: number
      monthSalesCount: number
      todayReturns: number
      monthReturns: number
      dailySales: Array<{ date: string; total: number; salesCount: number }> | string
    }

    const salesMetricsPromise = (this.prisma.$queryRaw<SalesMetricsRow[]>`
        WITH matching_sales AS (
          SELECT
            ("saleDate" AT TIME ZONE 'UTC' AT TIME ZONE ${BUSINESS_TIME_ZONE})::date AS local_date,
            total,
            "remainingBalance",
            "paymentMethod"
          FROM sales
          WHERE "tenantId" = ${tenantId}
            AND status::text = ${SaleStatus.COMPLETED}
            AND "saleDate" >= ${earliestStart}::timestamp
            AND "saleDate" < ${asOf}::timestamp
        ), matching_returns AS (
          SELECT
            ("returnDate" AT TIME ZONE 'UTC' AT TIME ZONE ${BUSINESS_TIME_ZONE})::date AS local_date,
            total
          FROM sale_returns
          WHERE "tenantId" = ${tenantId}
            AND status::text = 'CONFIRMED'
            AND "returnDate" >= ${monthStart}::timestamp
            AND "returnDate" < ${asOf}::timestamp
        ), daily_agg AS (
          SELECT
            local_date,
            COALESCE(SUM(total), 0)::double precision AS total,
            COUNT(*)::integer AS sales_count
          FROM matching_sales
          WHERE local_date >= ${window.weekStart}::date
          GROUP BY local_date
        ), daily_json AS (
          SELECT COALESCE(
            json_agg(json_build_object(
              'date', local_date::text,
              'total', total,
              'salesCount', sales_count
            ) ORDER BY local_date ASC),
            '[]'::json
          ) AS daily_sales
          FROM daily_agg
        ), metrics AS (
          SELECT
            COALESCE(SUM(total) FILTER (WHERE local_date = ${window.today}::date), 0)::double precision AS today_billing,
            COUNT(*) FILTER (WHERE local_date = ${window.today}::date)::integer AS today_sales_count,
            COALESCE(SUM("remainingBalance") FILTER (
              WHERE local_date = ${window.today}::date AND "paymentMethod"::text = ${PaymentMethod.CREDIT}
            ), 0)::double precision AS today_credit_balance,
            COALESCE(SUM(total) FILTER (WHERE local_date = ${yesterdayKey}::date), 0)::double precision AS yesterday_billing,
            COUNT(*) FILTER (WHERE local_date = ${yesterdayKey}::date)::integer AS yesterday_sales_count,
            COALESCE(SUM(total) FILTER (WHERE local_date >= ${window.monthStart}::date), 0)::double precision AS month_billing,
            COUNT(*) FILTER (WHERE local_date >= ${window.monthStart}::date)::integer AS month_sales_count,
            (SELECT COALESCE(SUM(total), 0) FROM matching_returns WHERE local_date = ${window.today}::date)::double precision AS today_returns,
            (SELECT COALESCE(SUM(total), 0) FROM matching_returns WHERE local_date >= ${window.monthStart}::date)::double precision AS month_returns
          FROM matching_sales
        )
        SELECT
          metrics.today_billing AS "todayBilling",
          metrics.today_sales_count AS "todaySalesCount",
          metrics.today_credit_balance AS "todayCreditBalance",
          metrics.yesterday_billing AS "yesterdayBilling",
          metrics.yesterday_sales_count AS "yesterdaySalesCount",
          metrics.month_billing AS "monthBilling",
          metrics.month_sales_count AS "monthSalesCount",
          metrics.today_returns AS "todayReturns",
          metrics.month_returns AS "monthReturns",
          daily_json.daily_sales AS "dailySales"
        FROM metrics CROSS JOIN daily_json
      `).catch((error: unknown) => {
        if (!isMissingSaleReturnsTable(error)) throw error

        // Older local schemas may predate sale-return migrations. Keep the
        // operational dashboard available while clearly marking return totals
        // unavailable; never hide unrelated query or data errors.
        returnTrackingAvailable = false
        this.logger.warn('Dashboard return metrics unavailable: sale_returns table is missing; apply pending migrations.')
        return this.prisma.$queryRaw<SalesMetricsRow[]>`
          WITH matching_sales AS (
            SELECT
              ("saleDate" AT TIME ZONE 'UTC' AT TIME ZONE ${BUSINESS_TIME_ZONE})::date AS local_date,
              total,
              "remainingBalance",
              "paymentMethod"
            FROM sales
            WHERE "tenantId" = ${tenantId}
              AND status::text = ${SaleStatus.COMPLETED}
              AND "saleDate" >= ${earliestStart}::timestamp
              AND "saleDate" < ${asOf}::timestamp
          ), daily_agg AS (
            SELECT
              local_date,
              COALESCE(SUM(total), 0)::double precision AS total,
              COUNT(*)::integer AS sales_count
            FROM matching_sales
            WHERE local_date >= ${window.weekStart}::date
            GROUP BY local_date
          ), daily_json AS (
            SELECT COALESCE(
              json_agg(json_build_object(
                'date', local_date::text,
                'total', total,
                'salesCount', sales_count
              ) ORDER BY local_date ASC),
              '[]'::json
            ) AS daily_sales
            FROM daily_agg
          ), metrics AS (
            SELECT
              COALESCE(SUM(total) FILTER (WHERE local_date = ${window.today}::date), 0)::double precision AS today_billing,
              COUNT(*) FILTER (WHERE local_date = ${window.today}::date)::integer AS today_sales_count,
              COALESCE(SUM("remainingBalance") FILTER (
                WHERE local_date = ${window.today}::date AND "paymentMethod"::text = ${PaymentMethod.CREDIT}
              ), 0)::double precision AS today_credit_balance,
              COALESCE(SUM(total) FILTER (WHERE local_date = ${yesterdayKey}::date), 0)::double precision AS yesterday_billing,
              COUNT(*) FILTER (WHERE local_date = ${yesterdayKey}::date)::integer AS yesterday_sales_count,
              COALESCE(SUM(total) FILTER (WHERE local_date >= ${window.monthStart}::date), 0)::double precision AS month_billing,
              COUNT(*) FILTER (WHERE local_date >= ${window.monthStart}::date)::integer AS month_sales_count
            FROM matching_sales
          )
          SELECT
            metrics.today_billing AS "todayBilling",
            metrics.today_sales_count AS "todaySalesCount",
            metrics.today_credit_balance AS "todayCreditBalance",
            metrics.yesterday_billing AS "yesterdayBilling",
            metrics.yesterday_sales_count AS "yesterdaySalesCount",
            metrics.month_billing AS "monthBilling",
            metrics.month_sales_count AS "monthSalesCount",
            0::double precision AS "todayReturns",
            0::double precision AS "monthReturns",
            daily_json.daily_sales AS "dailySales"
          FROM metrics CROSS JOIN daily_json
        `
      })

    const collectionsPromise = this.prisma.$queryRaw<Array<{ method: string; amount: number }>>`
        WITH today_sales AS (
          SELECT id, "paymentMethod", total
          FROM sales
          WHERE "tenantId" = ${tenantId}
            AND status::text = ${SaleStatus.COMPLETED}
            AND "saleDate" >= ${todayStart}::timestamp
            AND "saleDate" < ${asOf}::timestamp
        ),
        collections AS (
          SELECT sp.method::text AS method, sp.amount
          FROM sale_payments AS sp
          INNER JOIN today_sales AS s ON s.id = sp."saleId"
          WHERE sp."tenantId" = ${tenantId}
            AND sp.method::text IN (${PaymentMethod.CASH}, ${PaymentMethod.CARD}, ${PaymentMethod.TRANSFER})

          UNION ALL

          SELECT s."paymentMethod"::text AS method, s.total AS amount
          FROM today_sales AS s
          WHERE s."paymentMethod"::text IN (${PaymentMethod.CASH}, ${PaymentMethod.CARD}, ${PaymentMethod.TRANSFER})
            AND NOT EXISTS (
              SELECT 1 FROM sale_payments AS sp
              WHERE sp."saleId" = s.id AND sp."tenantId" = ${tenantId}
            )

          UNION ALL

          SELECT payment."paymentMethod"::text AS method, payment.amount
          FROM customer_payments AS payment
          LEFT JOIN sales AS sale
            ON sale.id = payment."saleId"
            AND sale."tenantId" = payment."tenantId"
          WHERE payment."tenantId" = ${tenantId}
            AND payment."isVoided" = false
            AND payment."paymentDate" >= ${todayStart}::timestamp
            AND payment."paymentDate" < ${asOf}::timestamp
            AND (
              payment."saleId" IS NULL
              OR (sale.status::text = ${SaleStatus.COMPLETED} AND sale."paymentMethod"::text = ${PaymentMethod.CREDIT})
            )
        )
        SELECT method, COALESCE(SUM(amount), 0)::double precision AS amount
        FROM collections
        GROUP BY method
      `.catch((error: unknown) => {
        if (!isMissingSalePaymentsTable(error)) throw error

        this.logger.warn('Dashboard mixed-payment breakdown unavailable: sale_payments table is missing; apply pending migrations.')
        return this.prisma.$queryRaw<Array<{ method: string; amount: number }>>`
          WITH collections AS (
            SELECT "paymentMethod"::text AS method, total AS amount
            FROM sales
            WHERE "tenantId" = ${tenantId}
              AND status::text = ${SaleStatus.COMPLETED}
              AND "saleDate" >= ${todayStart}::timestamp
              AND "saleDate" < ${asOf}::timestamp
              AND "paymentMethod"::text IN (${PaymentMethod.CASH}, ${PaymentMethod.CARD}, ${PaymentMethod.TRANSFER})

            UNION ALL

            SELECT payment."paymentMethod"::text AS method, payment.amount
            FROM customer_payments AS payment
            LEFT JOIN sales AS sale
              ON sale.id = payment."saleId"
              AND sale."tenantId" = payment."tenantId"
            WHERE payment."tenantId" = ${tenantId}
              AND payment."isVoided" = false
              AND payment."paymentDate" >= ${todayStart}::timestamp
              AND payment."paymentDate" < ${asOf}::timestamp
              AND (
                payment."saleId" IS NULL
                OR (sale.status::text = ${SaleStatus.COMPLETED} AND sale."paymentMethod"::text = ${PaymentMethod.CREDIT})
              )
          )
          SELECT method, COALESCE(SUM(amount), 0)::double precision AS amount
          FROM collections
          GROUP BY method
        `
      })

    const stagnantCutoff = new Date(window.asOf.getTime() - 30 * 24 * 60 * 60 * 1000)

    type BusinessHealthRow = {
      monthEstimatedCost: number
      monthPurchasesTotal: number
      monthPurchasesCount: number
      payablesBalance: number
      payablesCount: number
      topProducts: Array<{ id: string; name: string; unitType: string; unitsSold: number; revenue: number }> | string
    }

    const businessHealthPromise = this.prisma.$queryRaw<BusinessHealthRow[]>`
      WITH month_items AS (
        SELECT
          si."productId",
          p.name AS product_name,
          p."unitType"::text AS unit_type,
          si.quantity,
          si.total,
          si.quantity * COALESCE(p.cost, 0) AS line_cost
        FROM sale_items si
        INNER JOIN sales s ON s.id = si."saleId"
        LEFT JOIN products p ON p.id = si."productId"
        WHERE s."tenantId" = ${tenantId}
          AND s.status::text = ${SaleStatus.COMPLETED}
          AND s."saleDate" >= ${monthStart}::timestamp
          AND s."saleDate" < ${asOf}::timestamp
      ), cost_agg AS (
        SELECT COALESCE(SUM(line_cost), 0)::double precision AS month_estimated_cost
        FROM month_items
      ), top_agg AS (
        SELECT
          "productId" AS id,
          COALESCE(product_name, 'Producto') AS name,
          COALESCE(unit_type, 'UNIT') AS "unitType",
          COALESCE(SUM(quantity), 0)::double precision AS "unitsSold",
          COALESCE(SUM(total), 0)::double precision AS revenue
        FROM month_items
        GROUP BY "productId", product_name, unit_type
        ORDER BY SUM(quantity) DESC, SUM(total) DESC
        LIMIT 5
      ), top_json AS (
        SELECT COALESCE(json_agg(json_build_object(
          'id', id,
          'name', name,
          'unitType', "unitType",
          'unitsSold', "unitsSold",
          'revenue', revenue
        )), '[]'::json) AS top_products
        FROM top_agg
      ), month_purchases AS (
        SELECT
          COALESCE(SUM(total), 0)::double precision AS month_purchases_total,
          COUNT(*)::integer AS month_purchases_count
        FROM purchases
        WHERE "tenantId" = ${tenantId}
          AND status::text = 'RECEIVED'
          AND "purchaseDate" >= ${monthStart}::timestamp
          AND "purchaseDate" < ${asOf}::timestamp
      ), open_payables AS (
        SELECT
          COALESCE(SUM(balance), 0)::double precision AS payables_balance,
          COUNT(*)::integer AS payables_count
        FROM purchase_debts
        WHERE "tenantId" = ${tenantId}
          AND status::text IN ('PENDING', 'PARTIAL')
          AND balance > 0
      )
      SELECT
        cost_agg.month_estimated_cost AS "monthEstimatedCost",
        month_purchases.month_purchases_total AS "monthPurchasesTotal",
        month_purchases.month_purchases_count AS "monthPurchasesCount",
        open_payables.payables_balance AS "payablesBalance",
        open_payables.payables_count AS "payablesCount",
        top_json.top_products AS "topProducts"
      FROM cost_agg CROSS JOIN month_purchases CROSS JOIN open_payables CROSS JOIN top_json
    `.catch((error: unknown) => {
      if (!isMissingRelation(error, /purchase_debts/i)) throw error

      this.logger.warn('Dashboard payables unavailable: purchase_debts table is missing; apply pending migrations.')
      return this.prisma.$queryRaw<BusinessHealthRow[]>`
        WITH month_items AS (
          SELECT
            si."productId",
            p.name AS product_name,
            p."unitType"::text AS unit_type,
            si.quantity,
            si.total,
            si.quantity * COALESCE(p.cost, 0) AS line_cost
          FROM sale_items si
          INNER JOIN sales s ON s.id = si."saleId"
          LEFT JOIN products p ON p.id = si."productId"
          WHERE s."tenantId" = ${tenantId}
            AND s.status::text = ${SaleStatus.COMPLETED}
            AND s."saleDate" >= ${monthStart}::timestamp
            AND s."saleDate" < ${asOf}::timestamp
        ), cost_agg AS (
          SELECT COALESCE(SUM(line_cost), 0)::double precision AS month_estimated_cost
          FROM month_items
        ), top_agg AS (
          SELECT
            "productId" AS id,
            COALESCE(product_name, 'Producto') AS name,
            COALESCE(unit_type, 'UNIT') AS "unitType",
            COALESCE(SUM(quantity), 0)::double precision AS "unitsSold",
            COALESCE(SUM(total), 0)::double precision AS revenue
          FROM month_items
          GROUP BY "productId", product_name, unit_type
          ORDER BY SUM(quantity) DESC, SUM(total) DESC
          LIMIT 5
        ), top_json AS (
          SELECT COALESCE(json_agg(json_build_object(
            'id', id,
            'name', name,
            'unitType', "unitType",
            'unitsSold', "unitsSold",
            'revenue', revenue
          )), '[]'::json) AS top_products
          FROM top_agg
        ), month_purchases AS (
          SELECT
            COALESCE(SUM(total), 0)::double precision AS month_purchases_total,
            COUNT(*)::integer AS month_purchases_count
          FROM purchases
          WHERE "tenantId" = ${tenantId}
            AND status::text = 'RECEIVED'
            AND "purchaseDate" >= ${monthStart}::timestamp
            AND "purchaseDate" < ${asOf}::timestamp
        )
        SELECT
          cost_agg.month_estimated_cost AS "monthEstimatedCost",
          month_purchases.month_purchases_total AS "monthPurchasesTotal",
          month_purchases.month_purchases_count AS "monthPurchasesCount",
          0::double precision AS "payablesBalance",
          0::integer AS "payablesCount",
          top_json.top_products AS "topProducts"
        FROM cost_agg CROSS JOIN month_purchases CROSS JOIN top_json
      `
    })

    const pendingRequestsPromise = this.prisma.productRequest?.count
      ? this.prisma.productRequest
          .count({ where: { tenantId, status: 'PENDING' } })
          .catch((error: unknown) => {
            const code = (error as { code?: unknown })?.code
            if (code === 'P2021' || isMissingRelation(error, /product_requests/i)) return 0
            throw error
          })
      : Promise.resolve(0)

    const [salesRows, collectionRows, stockRows, businessHealthRows, receivables, recentSales, pendingRequestsCount] = await Promise.all([
      salesMetricsPromise,
      collectionsPromise,
      this.prisma.$queryRaw<Array<{
        lowStockCount: number
        outOfStockCount: number
        stagnantCount?: number
        stagnantCapital?: number
        items: Array<{ id: string; name: string; sku: string | null; stock: number; stockMinimum: number; unitType: string }>
      }>>`
        WITH low_stock AS (
          SELECT id, name, sku, stock, "stockMinimum", "unitType"
          FROM products
          WHERE "tenantId" = ${tenantId}
            AND "isActive" = true
            AND stock <= "stockMinimum"
        ), counts AS (
          SELECT
            COUNT(*)::integer AS low_stock_count,
            COUNT(*) FILTER (WHERE stock <= 0)::integer AS out_of_stock_count
          FROM low_stock
        ), preview AS (
          SELECT COALESCE(
            json_agg(json_build_object(
              'id', id,
              'name', name,
              'sku', sku,
              'stock', stock,
              'stockMinimum', "stockMinimum",
              'unitType', "unitType"
            ) ORDER BY stock ASC, name ASC),
            '[]'::json
          ) AS items
          FROM (SELECT * FROM low_stock ORDER BY stock ASC, name ASC LIMIT 5) products_preview
        ), recent_sold AS (
          SELECT DISTINCT si."productId"
          FROM sale_items si
          INNER JOIN sales s ON s.id = si."saleId"
          WHERE s."tenantId" = ${tenantId}
            AND s.status = 'COMPLETED'
            AND s."saleDate" >= ${stagnantCutoff}
        ), stagnant_stock AS (
          SELECT
            COUNT(*)::integer AS stagnant_count,
            COALESCE(SUM(p.stock * COALESCE(p.cost, 0)), 0)::double precision AS stagnant_capital
          FROM products p
          LEFT JOIN recent_sold rs ON rs."productId" = p.id
          WHERE p."tenantId" = ${tenantId}
            AND p."isActive" = true
            AND p.stock > 0
            AND p."createdAt" <= ${stagnantCutoff}
            AND rs."productId" IS NULL
        )
        SELECT counts.low_stock_count AS "lowStockCount",
          counts.out_of_stock_count AS "outOfStockCount",
          stagnant_stock.stagnant_count AS "stagnantCount",
          stagnant_stock.stagnant_capital AS "stagnantCapital",
          preview.items
        FROM counts CROSS JOIN preview CROSS JOIN stagnant_stock
      `,
      businessHealthPromise,
      this.prisma.customer.aggregate({
        where: { tenantId, isActive: true, currentDebt: { gt: 0 } },
        _count: { id: true },
        _sum: { currentDebt: true },
      }),
      this.prisma.sale.findMany({
        where: { tenantId, status: SaleStatus.COMPLETED, saleDate: { lt: window.asOf } },
        orderBy: [{ saleDate: 'desc' }, { id: 'desc' }],
        take: 5,
        select: {
          id: true,
          total: true,
          saleDate: true,
          paymentMethod: true,
          customer: { select: { name: true } },
          _count: { select: { items: true } },
        },
      }),
      pendingRequestsPromise,
    ])
    // The cash service intentionally runs its own parallel aggregate batch.
    // Keep that batch separate from the dashboard reads to limit pool pressure.
    const cashSummary = await this.cashSessionService.getCurrentSummary(tenantId)

    const salesMetrics = salesRows[0]
    const todayBilling = Number(salesMetrics?.todayBilling ?? 0)
    const todayReturns = Number(salesMetrics?.todayReturns ?? 0)
    const netToday = todayBilling - todayReturns
    const todaySalesCount = Number(salesMetrics?.todaySalesCount ?? 0)
    const monthBilling = Number(salesMetrics?.monthBilling ?? 0)
    const monthReturns = Number(salesMetrics?.monthReturns ?? 0)
    const netMonth = monthBilling - monthReturns
    const rawDaily = salesMetrics?.dailySales
    const parsedDaily: Array<{ date: string; total: number; salesCount: number }> =
      typeof rawDaily === 'string' ? JSON.parse(rawDaily) : (rawDaily ?? [])
    const dailyMap = new Map(
      parsedDaily.map((entry) => [
        String(entry.date).slice(0, 10),
        { total: Number(entry.total ?? 0), salesCount: Number(entry.salesCount ?? 0) },
      ]),
    )
    const health = businessHealthRows[0]
    const monthEstimatedCost = Number(health?.monthEstimatedCost ?? 0)
    const monthEstimatedProfit = Math.round(netMonth - monthEstimatedCost)
    const monthMarginPercent = netMonth > 0
      ? Math.round(((netMonth - monthEstimatedCost) / netMonth) * 1000) / 10
      : 0
    const rawTopProducts = health?.topProducts
    const parsedTopProducts: Array<{ id: string; name: string; unitType: string; unitsSold: number; revenue: number }> =
      typeof rawTopProducts === 'string' ? JSON.parse(rawTopProducts) : (rawTopProducts ?? [])

    const collectionsByMethod = collectionRows.reduce<Record<string, number>>((totals, row) => {
      totals[row.method] = Number(row.amount ?? 0)
      return totals
    }, {})
    const cashCollections = collectionsByMethod[PaymentMethod.CASH] ?? 0
    const cardCollections = collectionsByMethod[PaymentMethod.CARD] ?? 0
    const transferCollections = collectionsByMethod[PaymentMethod.TRANSFER] ?? 0
    const unclassifiedCollections = collectionsByMethod[PaymentMethod.CREDIT] ?? 0
    const stock = stockRows[0] ?? { lowStockCount: 0, outOfStockCount: 0, items: [] }
    const stockItems = typeof stock.items === 'string' ? JSON.parse(stock.items) : stock.items
    const cashSession = cashSummary.session

    return {
      timezone: BUSINESS_TIME_ZONE,
      returnTrackingAvailable,
      billing: {
        today: todayBilling,
        todayReturns,
        netToday,
        todaySalesCount,
        todayAverageTicket: todaySalesCount > 0 ? Math.round(netToday / todaySalesCount) : 0,
        creditBalanceToday: Number(salesMetrics?.todayCreditBalance ?? 0),
        yesterday: Number(salesMetrics?.yesterdayBilling ?? 0),
        yesterdaySalesCount: Number(salesMetrics?.yesterdaySalesCount ?? 0),
        month: monthBilling,
        monthReturns,
        netMonth,
        monthSalesCount: Number(salesMetrics?.monthSalesCount ?? 0),
        monthEstimatedCost: Math.round(monthEstimatedCost),
        monthEstimatedProfit,
        monthMarginPercent,
      },
      collections: {
        today: cashCollections + cardCollections + transferCollections + unclassifiedCollections,
        cash: cashCollections,
        card: cardCollections,
        transfer: transferCollections,
        electronic: cardCollections + transferCollections,
        unclassified: unclassifiedCollections,
      },
      cash: {
        status: cashSession ? 'OPEN' : 'CLOSED',
        expectedAmount: cashSession?.expectedCashAmount === null || cashSession?.expectedCashAmount === undefined
          ? null
          : Number(cashSession.expectedCashAmount),
        reconciliationPending: cashSession?.cashReconciliationRequired ?? false,
      },
      receivables: {
        balance: Number(receivables._sum.currentDebt ?? 0),
        customersCount: receivables._count.id,
      },
      purchases: {
        monthTotal: Number(health?.monthPurchasesTotal ?? 0),
        monthCount: Number(health?.monthPurchasesCount ?? 0),
      },
      payables: {
        balance: Number(health?.payablesBalance ?? 0),
        debtsCount: Number(health?.payablesCount ?? 0),
      },
      stock: {
        lowStockCount: Number(stock.lowStockCount ?? 0),
        outOfStockCount: Number(stock.outOfStockCount ?? 0),
        stagnantCount: Number(stock.stagnantCount ?? 0),
        stagnantCapital: Math.round(Number(stock.stagnantCapital ?? 0) * 100) / 100,
        stagnantDaysThreshold: 30,
        pendingRequestsCount: Number(pendingRequestsCount ?? 0),
        items: stockItems,
      },
      dailySales: window.days.map((day) => ({
        date: day.date,
        total: dailyMap.get(day.date)?.total ?? 0,
        salesCount: dailyMap.get(day.date)?.salesCount ?? 0,
      })),
      topProducts: parsedTopProducts.map((product) => ({
        id: product.id,
        name: product.name,
        unitType: product.unitType,
        unitsSold: Number(product.unitsSold ?? 0),
        revenue: Number(product.revenue ?? 0),
      })),
      recentSales: recentSales.map((sale) => ({
        id: sale.id,
        total: Number(sale.total),
        saleDate: sale.saleDate.toISOString(),
        customerName: sale.customer?.name ?? 'Consumidor Final',
        paymentType: sale.paymentMethod === PaymentMethod.CREDIT ? 'CREDIT' : 'CASH',
        itemCount: sale._count.items,
      })),
    }
  }
}
