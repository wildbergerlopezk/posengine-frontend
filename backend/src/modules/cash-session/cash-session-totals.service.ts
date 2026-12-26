import { Injectable, Logger } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'

function isMissingSalePaymentsTable(error: unknown): boolean {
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

  return (
    prismaError.code === 'P2010' &&
    (databaseCode === '42P01' || databaseMessage.includes('42P01')) &&
    /sale_payments/i.test(databaseMessage)
  )
}

@Injectable()
export class CashSessionTotalsService {
  private readonly logger = new Logger(CashSessionTotalsService.name)

  constructor(private readonly prisma: PrismaService) {}

  async calculateTotals(
    tenantId: string,
    sessionId: string,
    db: any = this.prisma,
    includeMovements = true,
  ) {
    const session = await db.cashSession.findUnique({
      where: { id: sessionId },
      select: { openedAt: true, closedAt: true, openingAmount: true },
    })

    if (!session) {
      return {
        totalSales: 0,
        totalPurchases: 0,
        totalCreditSales: 0,
        totalCashSales: 0,
        totalPhysicalCashSales: 0,
        totalElectronicSales: 0,
        totalDebtPayments: 0,
        totalCashDebtPayments: 0,
        totalElectronicDebtPayments: 0,
        unclassifiedCustomerPayments: 0,
        totalCashPurchases: 0,
        totalCreditPurchases: 0,
        totalPurchaseDebtPayments: 0,
        totalCashPurchaseDebtPayments: 0,
        totalElectronicPurchaseDebtPayments: 0,
        unclassifiedSupplierPayments: 0,
        totalManualInflows: 0,
        totalManualOutflows: 0,
        cashReconciliationRequired: true,
        expectedCashAmount: null,
        movements: [],
      }
    }

    const customerPaymentsPromise = session.closedAt
      ? db.$queryRaw`
          SELECT
            COALESCE(SUM("amount"), 0) AS "totalDebtPayments",
            COALESCE(SUM("amount") FILTER (WHERE "paymentMethod" = 'CASH'), 0) AS "totalCashDebtPayments",
            COALESCE(SUM("amount") FILTER (WHERE "paymentMethod" IN ('CARD', 'TRANSFER')), 0) AS "totalElectronicDebtPayments",
            COALESCE(SUM("amount") FILTER (WHERE "paymentMethod" = 'CREDIT'), 0) AS "unclassifiedCustomerPayments"
          FROM "customer_payments"
          WHERE "tenantId" = ${tenantId}
            AND "isVoided" = FALSE
            AND (
              "cashSessionId" = ${sessionId}
              OR (
                "cashSessionId" IS NULL
                AND "paymentDate" >= ${session.openedAt}
                AND "paymentDate" <= ${session.closedAt}
              )
            )
        `
      : db.$queryRaw`
          SELECT
            COALESCE(SUM("amount"), 0) AS "totalDebtPayments",
            COALESCE(SUM("amount") FILTER (WHERE "paymentMethod" = 'CASH'), 0) AS "totalCashDebtPayments",
            COALESCE(SUM("amount") FILTER (WHERE "paymentMethod" IN ('CARD', 'TRANSFER')), 0) AS "totalElectronicDebtPayments",
            COALESCE(SUM("amount") FILTER (WHERE "paymentMethod" = 'CREDIT'), 0) AS "unclassifiedCustomerPayments"
          FROM "customer_payments"
          WHERE "tenantId" = ${tenantId}
            AND "isVoided" = FALSE
            AND (
              "cashSessionId" = ${sessionId}
              OR (
                "cashSessionId" IS NULL
                AND "paymentDate" >= ${session.openedAt}
              )
            )
        `

    const purchaseDebtPaymentsPromise = session.closedAt
      ? db.$queryRaw`
          SELECT
            COALESCE(SUM("amount"), 0) AS "totalPurchaseDebtPayments",
            COALESCE(SUM("amount") FILTER (WHERE "paymentMethod" = 'CASH'), 0) AS "totalCashPurchaseDebtPayments",
            COALESCE(SUM("amount") FILTER (WHERE "paymentMethod" = 'TRANSFER'), 0) AS "totalElectronicPurchaseDebtPayments",
            COALESCE(SUM("amount") FILTER (WHERE "paymentMethod" IS NULL OR "paymentMethod" NOT IN ('CASH', 'TRANSFER')), 0) AS "unclassifiedSupplierPayments"
          FROM "purchase_debt_payments"
          WHERE "tenantId" = ${tenantId}
            AND (
              "cashSessionId" = ${sessionId}
              OR (
                "cashSessionId" IS NULL
                AND "paymentDate" >= ${session.openedAt}
                AND "paymentDate" <= ${session.closedAt}
              )
            )
        `
      : db.$queryRaw`
          SELECT
            COALESCE(SUM("amount"), 0) AS "totalPurchaseDebtPayments",
            COALESCE(SUM("amount") FILTER (WHERE "paymentMethod" = 'CASH'), 0) AS "totalCashPurchaseDebtPayments",
            COALESCE(SUM("amount") FILTER (WHERE "paymentMethod" = 'TRANSFER'), 0) AS "totalElectronicPurchaseDebtPayments",
            COALESCE(SUM("amount") FILTER (WHERE "paymentMethod" IS NULL OR "paymentMethod" NOT IN ('CASH', 'TRANSFER')), 0) AS "unclassifiedSupplierPayments"
          FROM "purchase_debt_payments"
          WHERE "tenantId" = ${tenantId}
            AND (
              "cashSessionId" = ${sessionId}
              OR (
                "cashSessionId" IS NULL
                AND "paymentDate" >= ${session.openedAt}
              )
            )
        `

    const [
      salesRows,
      customerPaymentRows,
      purchaseRows,
      supplierPaymentRows,
      movementsOrTotals,
    ] = await Promise.all([
      db.$queryRaw`
        WITH scoped_sales AS (
          SELECT "id", "total", "paymentMethod", "remainingBalance"
          FROM "sales"
          WHERE "tenantId" = ${tenantId}
            AND "cashSessionId" = ${sessionId}
            AND "status" = 'COMPLETED'
        ),
        sale_tenders AS (
          SELECT sp."method" AS "paymentMethod", sp."amount" AS "amount"
          FROM "sale_payments" sp
          INNER JOIN scoped_sales s ON s."id" = sp."saleId"
          WHERE sp."tenantId" = ${tenantId}
          UNION ALL
          SELECT s."paymentMethod" AS "paymentMethod", s."total" AS "amount"
          FROM scoped_sales s
          WHERE s."paymentMethod" IN ('CASH', 'CARD', 'TRANSFER')
            AND NOT EXISTS (
              SELECT 1 FROM "sale_payments" sp
              WHERE sp."saleId" = s."id" AND sp."tenantId" = ${tenantId}
            )
        )
        SELECT
          (SELECT COALESCE(SUM("amount") FILTER (WHERE "paymentMethod" IN ('CASH', 'CARD', 'TRANSFER')), 0) FROM sale_tenders) AS "totalCashSales",
          (SELECT COALESCE(SUM("amount") FILTER (WHERE "paymentMethod" = 'CASH'), 0) FROM sale_tenders) AS "totalPhysicalCashSales",
          (SELECT COALESCE(SUM("amount") FILTER (WHERE "paymentMethod" IN ('CARD', 'TRANSFER')), 0) FROM sale_tenders) AS "totalElectronicSales",
          (SELECT COALESCE(SUM("remainingBalance") FILTER (WHERE "paymentMethod" = 'CREDIT'), 0) FROM scoped_sales) AS "totalCreditSales"
      `.catch((error: unknown) => {
        if (!isMissingSalePaymentsTable(error)) throw error

        this.logger.warn('Cash session mixed-payment breakdown unavailable: sale_payments table is missing; apply pending migrations.')
        return db.$queryRaw`
          SELECT
            COALESCE(SUM("total") FILTER (WHERE "paymentMethod" IN ('CASH', 'CARD', 'TRANSFER')), 0) AS "totalCashSales",
            COALESCE(SUM("total") FILTER (WHERE "paymentMethod" = 'CASH'), 0) AS "totalPhysicalCashSales",
            COALESCE(SUM("total") FILTER (WHERE "paymentMethod" IN ('CARD', 'TRANSFER')), 0) AS "totalElectronicSales",
            COALESCE(SUM("remainingBalance") FILTER (WHERE "paymentMethod" = 'CREDIT'), 0) AS "totalCreditSales"
          FROM "sales"
          WHERE "tenantId" = ${tenantId}
            AND "cashSessionId" = ${sessionId}
            AND "status" = 'COMPLETED'
        `
      }),
      customerPaymentsPromise,
      db.$queryRaw`
        SELECT
          COALESCE(SUM("total") FILTER (WHERE "paymentType" = 'CASH'), 0) AS "totalCashPurchases",
          COALESCE(SUM("total") FILTER (WHERE "paymentType" = 'CREDIT'), 0) AS "totalCreditPurchases"
        FROM "purchases"
        WHERE "tenantId" = ${tenantId}
          AND "cashSessionId" = ${sessionId}
          AND "status" IN ('RECEIVED', 'FULLY_RETURNED')
      `,
      purchaseDebtPaymentsPromise,
      includeMovements
        ? db.cashMovement.findMany({
            where: {
              tenantId,
              cashSessionId: sessionId,
            },
            orderBy: { createdAt: 'desc' },
          })
        : db.$queryRaw`
            SELECT
              COALESCE(SUM("amount") FILTER (WHERE "type" = 'IN'), 0) AS "totalManualInflows",
              COALESCE(SUM("amount") FILTER (WHERE "type" = 'OUT'), 0) AS "totalManualOutflows"
            FROM "cash_movements"
            WHERE "tenantId" = ${tenantId}
              AND "cashSessionId" = ${sessionId}
          `,
    ])

    const salesTotals = (salesRows as any[])[0] ?? {}
    const customerTotals = (customerPaymentRows as any[])[0] ?? {}
    const purchaseTotals = (purchaseRows as any[])[0] ?? {}
    const supplierTotals = (supplierPaymentRows as any[])[0] ?? {}

    const movementsList = includeMovements ? (movementsOrTotals as any[]) : []
    const movementTotals = includeMovements
      ? movementsList.reduce(
          (acc, movement) => {
            const amount = Number(movement.amount ?? 0)
            if (movement.type === 'IN') acc.totalManualInflows += amount
            else if (movement.type === 'OUT') acc.totalManualOutflows += amount
            return acc
          },
          { totalManualInflows: 0, totalManualOutflows: 0 },
        )
      : {
          totalManualInflows: Number((movementsOrTotals as any[])[0]?.totalManualInflows ?? 0),
          totalManualOutflows: Number((movementsOrTotals as any[])[0]?.totalManualOutflows ?? 0),
        }

    const totalCashSales = Number(salesTotals.totalCashSales ?? 0)
    const totalPhysicalCashSales = Number(salesTotals.totalPhysicalCashSales ?? 0)
    const totalElectronicSales = Number(salesTotals.totalElectronicSales ?? 0)
    const totalCreditSales = Number(salesTotals.totalCreditSales ?? 0)
    const totalDebtPayments = Number(customerTotals.totalDebtPayments ?? 0)
    const totalCashDebtPayments = Number(customerTotals.totalCashDebtPayments ?? 0)
    const totalElectronicDebtPayments = Number(customerTotals.totalElectronicDebtPayments ?? 0)
    const unclassifiedCustomerPayments = Number(customerTotals.unclassifiedCustomerPayments ?? 0)
    const totalSales = totalCashSales + totalDebtPayments

    const totalCashPurchases = Number(purchaseTotals.totalCashPurchases ?? 0)
    const totalCreditPurchases = Number(purchaseTotals.totalCreditPurchases ?? 0)
    const totalPurchaseDebtPayments = Number(supplierTotals.totalPurchaseDebtPayments ?? 0)
    const totalCashPurchaseDebtPayments = Number(supplierTotals.totalCashPurchaseDebtPayments ?? 0)
    const totalElectronicPurchaseDebtPayments = Number(supplierTotals.totalElectronicPurchaseDebtPayments ?? 0)
    const unclassifiedSupplierPayments = Number(supplierTotals.unclassifiedSupplierPayments ?? 0)
    const totalPurchases = totalCashPurchases + totalPurchaseDebtPayments

    const totalManualInflows = movementTotals.totalManualInflows
    const totalManualOutflows = movementTotals.totalManualOutflows
    const cashReconciliationRequired = unclassifiedCustomerPayments > 0 || unclassifiedSupplierPayments > 0
    const expectedCashAmount = cashReconciliationRequired
      ? null
      : Number(session.openingAmount ?? 0) +
        totalPhysicalCashSales +
        totalCashDebtPayments +
        totalManualInflows -
        totalCashPurchaseDebtPayments -
        totalCashPurchases -
        totalManualOutflows

    return {
      totalSales,
      totalPurchases,
      totalCreditSales,
      totalCashSales,
      totalPhysicalCashSales,
      totalElectronicSales,
      totalDebtPayments,
      totalCashDebtPayments,
      totalElectronicDebtPayments,
      unclassifiedCustomerPayments,
      totalCashPurchases,
      totalCreditPurchases,
      totalPurchaseDebtPayments,
      totalCashPurchaseDebtPayments,
      totalElectronicPurchaseDebtPayments,
      unclassifiedSupplierPayments,
      totalManualInflows,
      totalManualOutflows,
      cashReconciliationRequired,
      expectedCashAmount,
      movements: movementsList,
    }
  }
}
