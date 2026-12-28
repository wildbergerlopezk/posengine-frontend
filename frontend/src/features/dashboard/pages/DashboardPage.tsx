"use client"

import { useCallback, useEffect, useState } from "react"
import Link from "next/link"
import { ChevronDown } from "@/src/shared/components/icons"
import { Header } from "@/src/shared/components/Header"
import { ApiError } from "@/src/shared/api/apiClient"
import { useAuthStore } from "@/src/features/auth/store/auth.store"
import { getDashboardData, type DashboardDataResponse } from "../api/dashboard.api"
import styles from "./DashboardPage.module.css"

const money = new Intl.NumberFormat("es-PY", {
  style: "currency",
  currency: "PYG",
  maximumFractionDigits: 0,
})

const units: Record<DashboardDataResponse["stock"]["items"][number]["unitType"], string> = {
  UNIT: "unid.",
  KG: "kg",
  G: "g",
  L: "L",
  ML: "ml",
  MG: "mg",
}

function formatMoney(value: number) {
  return money.format(value)
}

function formatBusinessDateTime(date: string, timeZone: string) {
  return new Intl.DateTimeFormat("es-PY", {
    timeZone,
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(date))
}

function formatDayLabel(dateKey: string, isToday: boolean) {
  if (isToday) return "Hoy"
  const [year, month, day] = dateKey.split("-").map(Number)
  const utcDate = new Date(Date.UTC(year, month - 1, day, 12))
  const label = new Intl.DateTimeFormat("es-PY", {
    timeZone: "UTC",
    weekday: "short",
    day: "2-digit",
  }).format(utcDate)
  return label.charAt(0).toUpperCase() + label.slice(1).replace(/\./g, "")
}

function formatUnitsSold(value: number, unitType: string) {
  const formatted = value % 1 === 0 ? value.toLocaleString("es-PY") : value.toFixed(2)
  return `${formatted} ${units[unitType as keyof typeof units] ?? unitType}`
}

export function DashboardPage() {
  const accessToken = useAuthStore((state) => state.accessToken)
  const [dashboardData, setDashboardData] = useState<DashboardDataResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [recentSalesOpen, setRecentSalesOpen] = useState(false)
  const [topProductsOpen, setTopProductsOpen] = useState(false)

  useEffect(() => {
    if (!accessToken) return
    let current = true
    setLoading(true)
    setError(null)

    void getDashboardData(accessToken)
      .then((data) => {
        if (current) setDashboardData(data)
      })
      .catch((requestError) => {
        const diagnostic = requestError instanceof ApiError
          ? { status: requestError.status, code: requestError.code, requestId: requestError.requestId }
          : { error: requestError instanceof Error ? requestError.message : "Unknown dashboard error" }
        console.warn("No se pudieron cargar las estadísticas del Dashboard.", diagnostic)
        if (current) {
          const reference = requestError instanceof ApiError && requestError.requestId
            ? ` Referencia: ${requestError.requestId}.`
            : ""
          setError(`No se pudieron cargar los datos del Dashboard.${reference}`)
        }
      })
      .finally(() => {
        if (current) setLoading(false)
      })

    return () => {
      current = false
    }
  }, [accessToken, reloadKey])

  const retry = useCallback(() => setReloadKey((key) => key + 1), [])

  if (loading && !dashboardData) {
    return (
      <div className={styles.page}>
        <Header title="Dashboard" />
        <main className={styles.container} aria-label="Cargando Dashboard">
          <div className={styles.loadingGrid}>
            {[1, 2, 3, 4].map((item) => <div className={styles.loadingCard} key={item} />)}
          </div>
          <div className={styles.loadingContent} />
        </main>
      </div>
    )
  }

  if (error && !dashboardData) {
    return (
      <div className={styles.page}>
        <Header title="Dashboard" />
        <main className={styles.errorState}>
          <p>{error}</p>
          <button type="button" onClick={retry} className={styles.retryButton}>Reintentar</button>
        </main>
      </div>
    )
  }

  if (!dashboardData) return null

  const { billing, collections, cash, receivables, stock, recentSales } = dashboardData
  const purchases = dashboardData.purchases ?? { monthTotal: 0, monthCount: 0 }
  const payables = dashboardData.payables ?? { balance: 0, debtsCount: 0 }
  const dailySales = dashboardData.dailySales ?? []
  const topProducts = dashboardData.topProducts ?? []
  const todayAverageTicket = billing.todayAverageTicket ?? (
    billing.todaySalesCount > 0 ? Math.round(billing.netToday / billing.todaySalesCount) : 0
  )
  const yesterday = billing.yesterday ?? 0
  const yesterdaySalesCount = billing.yesterdaySalesCount ?? 0
  const monthSalesCount = billing.monthSalesCount ?? 0
  const monthEstimatedProfit = billing.monthEstimatedProfit ?? 0
  const monthMarginPercent = billing.monthMarginPercent ?? 0
  const pendingRequestsCount = stock.pendingRequestsCount ?? 0
  const maxDailyTotal = Math.max(...dailySales.map((day) => day.total), 1)
  const hasAlerts =
    stock.lowStockCount > 0
    || stock.outOfStockCount > 0
    || (stock.stagnantCount ?? 0) > 0
    || pendingRequestsCount > 0
    || cash.reconciliationPending
    || cash.status === "CLOSED"

  return (
    <div className={styles.page}>
      <Header title="Dashboard" />

      <main className={styles.container}>
        {!dashboardData.returnTrackingAvailable && (
          <p className={styles.schemaWarning} role="status">
            Falta aplicar en esta base la migración de devoluciones de ventas. El Dashboard muestra la facturación sin descontar devoluciones; aplicá las migraciones pendientes antes de habilitar esa operación.
          </p>
        )}

        <nav className={styles.quickActions} aria-label="Acciones rápidas">
          <Link href="/dashboard/sales/pos" className={styles.actionLink}>Nueva venta</Link>
          <Link href="/dashboard/purchases/new" className={styles.actionLinkSecondary}>Nueva compra</Link>
          <Link href="/dashboard/clients/payments" className={styles.actionLinkSecondary}>Cobrar deuda</Link>
          <Link href="/dashboard/cash" className={styles.actionLinkSecondary}>Control de caja</Link>
          <Link href="/dashboard/reports" className={styles.actionLinkSecondary}>Ver reportes</Link>
        </nav>

        <section className={styles.statsGrid} aria-label="Indicadores principales">
          <article className={styles.statCard}>
            <span className={styles.statLabel}>Ventas de hoy</span>
            <strong className={styles.statValue}>{formatMoney(billing.netToday)}</strong>
            <span className={styles.statMeta}>
              {billing.todaySalesCount.toLocaleString("es-PY")} venta{billing.todaySalesCount === 1 ? "" : "s"}
              {billing.todaySalesCount > 0 ? ` · Promedio ${formatMoney(todayAverageTicket)}` : ""}
            </span>
            <span className={styles.statMetaMuted}>
              Ayer: {formatMoney(yesterday)} ({yesterdaySalesCount.toLocaleString("es-PY")} ventas)
              {billing.todayReturns > 0 ? ` · Dev. ${formatMoney(billing.todayReturns)}` : ""}
              {billing.creditBalanceToday > 0 ? ` · Créd. ${formatMoney(billing.creditBalanceToday)}` : ""}
            </span>
          </article>

          <article className={styles.statCard}>
            <span className={styles.statLabel}>Cobros de hoy</span>
            <strong className={styles.statValue}>{formatMoney(collections.today)}</strong>
            <span className={styles.statMeta}>
              Efectivo {formatMoney(collections.cash)}
            </span>
            <span className={styles.statMetaMuted}>
              Electrónico {formatMoney(collections.electronic)}
              {collections.unclassified > 0 ? ` · Pendiente ${formatMoney(collections.unclassified)}` : ""}
            </span>
          </article>

          <Link href="/dashboard/cash" className={`${styles.statCard} ${styles.statCardLink}`}>
            <span className={styles.statLabel}>Caja actual</span>
            <strong className={`${styles.statValue} ${cash.reconciliationPending ? styles.pendingValue : ""}`}>
              {cash.status === "CLOSED"
                ? "Cerrada"
                : cash.expectedAmount === null
                  ? "Falta conciliar"
                  : formatMoney(cash.expectedAmount)}
            </strong>
            <span className={styles.statusRow}>
              <span
                className={`${styles.statusDot} ${
                  cash.status === "CLOSED"
                    ? styles.dotClosed
                    : cash.reconciliationPending
                      ? styles.dotPending
                      : styles.dotOpen
                }`}
                aria-hidden="true"
              />
              {cash.status === "CLOSED"
                ? "Sin sesión abierta"
                : cash.reconciliationPending
                  ? "Revisá los medios de pago"
                  : "Abierta y conciliada"}
            </span>
          </Link>

          <article className={styles.statCard}>
            <span className={styles.statLabel}>Ventas del mes</span>
            <strong className={styles.statValue}>{formatMoney(billing.netMonth)}</strong>
            <span className={styles.statMeta}>
              {monthSalesCount.toLocaleString("es-PY")} venta{monthSalesCount === 1 ? "" : "s"} este mes
            </span>
            <span className={monthEstimatedProfit > 0 ? styles.profitMeta : styles.statMetaMuted}>
              Ganancia estimada: {formatMoney(monthEstimatedProfit)} ({monthMarginPercent.toFixed(1)}%)
            </span>
          </article>
        </section>

        <section className={styles.secondaryGrid} aria-label="Cuentas y compras">
          <Link href="/dashboard/clients/payments" className={styles.secondaryCard}>
            <span className={styles.statLabel}>Por cobrar a clientes</span>
            <strong className={styles.secondaryValue}>{formatMoney(receivables.balance)}</strong>
            <span className={styles.statMeta}>
              {receivables.customersCount.toLocaleString("es-PY")} clientes con deuda
            </span>
          </Link>

          <Link href="/dashboard/purchases/history" className={styles.secondaryCard}>
            <span className={styles.statLabel}>Por pagar a proveedores</span>
            <strong className={styles.secondaryValue}>{formatMoney(payables.balance)}</strong>
            <span className={styles.statMeta}>
              {payables.debtsCount > 0
                ? `${payables.debtsCount.toLocaleString("es-PY")} compras pendientes`
                : "Al día, sin deudas"}
            </span>
          </Link>

          <Link href="/dashboard/purchases/history" className={styles.secondaryCard}>
            <span className={styles.statLabel}>Compras del mes</span>
            <strong className={styles.secondaryValue}>{formatMoney(purchases.monthTotal)}</strong>
            <span className={styles.statMeta}>
              {purchases.monthCount.toLocaleString("es-PY")} compra{purchases.monthCount === 1 ? "" : "s"} recibida{purchases.monthCount === 1 ? "" : "s"}
            </span>
          </Link>
        </section>

        <section className={styles.contentGrid}>
          <div className={styles.columnStack}>
            {dailySales.length > 0 && (
              <article className={styles.panel}>
                <div className={styles.panelHeader}>
                  <h2>Últimos 7 días</h2>
                </div>
                <div className={styles.panelBody}>
                  <ul className={styles.dailyList}>
                    {dailySales.map((day, index) => {
                      const isToday = index === dailySales.length - 1
                      const widthPercent = day.total > 0 ? Math.max((day.total / maxDailyTotal) * 100, 3) : 0
                      return (
                        <li
                          key={day.date}
                          className={`${styles.dailyRow} ${isToday ? styles.dailyToday : ""}`}
                        >
                          <span className={styles.dailyLabel}>{formatDayLabel(day.date, isToday)}</span>
                          <div className={styles.dailyTrack} aria-hidden="true">
                            <div className={styles.dailyBar} style={{ width: `${widthPercent}%` }} />
                          </div>
                          <span className={styles.dailyCount}>{day.salesCount} v.</span>
                          <strong className={styles.dailyAmount}>{formatMoney(day.total)}</strong>
                        </li>
                      )
                    })}
                  </ul>
                </div>
              </article>
            )}

            <article className={styles.panel}>
              <div className={styles.panelHeader}>
                <h2>Requieren atención</h2>
              </div>
              <div className={styles.panelBody}>
                {!hasAlerts ? (
                  <p className={styles.allClear}>Todo al día. No hay alertas pendientes.</p>
                ) : (
                  <div className={styles.alertSummary}>
                    {stock.lowStockCount > 0 && (
                      <Link href="/dashboard/stock?stockStatus=LOW&isActive=true" className={styles.alertLink}>
                        <span>Productos con stock bajo</span>
                        <strong>{stock.lowStockCount.toLocaleString("es-PY")}</strong>
                      </Link>
                    )}
                    {stock.outOfStockCount > 0 && (
                      <Link href="/dashboard/stock?stockStatus=LOW&isActive=true" className={`${styles.alertLink} ${styles.alertLinkDanger}`}>
                        <span>Productos sin existencias</span>
                        <strong>{stock.outOfStockCount.toLocaleString("es-PY")}</strong>
                      </Link>
                    )}
                    {(stock.stagnantCount ?? 0) > 0 && (
                      <Link href="/dashboard/reports?tab=stagnant" className={styles.alertLink}>
                        <span>
                          Stock estancado (+{stock.stagnantDaysThreshold ?? 30} días sin ventas)
                          {typeof stock.stagnantCapital === "number" && stock.stagnantCapital > 0
                            ? ` · ${formatMoney(stock.stagnantCapital)}`
                            : ""}
                        </span>
                        <strong>{(stock.stagnantCount ?? 0).toLocaleString("es-PY")}</strong>
                      </Link>
                    )}
                    {pendingRequestsCount > 0 && (
                      <Link href="/dashboard/products" className={styles.alertLink}>
                        <span>Productos pedidos por clientes</span>
                        <strong>{pendingRequestsCount.toLocaleString("es-PY")}</strong>
                      </Link>
                    )}
                    {cash.status === "CLOSED" && (
                      <Link href="/dashboard/cash" className={styles.alertLink}>
                        <span>Caja cerrada — abrí sesión para cobrar</span>
                        <span className={styles.alertAction}>Abrir</span>
                      </Link>
                    )}
                    {cash.reconciliationPending && (
                      <Link href="/dashboard/cash" className={`${styles.alertLink} ${styles.alertLinkDanger}`}>
                        <span>Conciliación de caja pendiente</span>
                        <span className={styles.alertAction}>Revisar</span>
                      </Link>
                    )}
                    {stock.items.length > 0 && (
                      <ul className={styles.stockPreview}>
                        {stock.items.slice(0, 4).map((product) => (
                          <li key={product.id}>
                            <span className={styles.stockName} title={product.name}>{product.name}</span>
                            <span className={styles.stockQty}>{product.stock} {units[product.unitType] ?? product.unitType}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            </article>
          </div>

          <div className={styles.columnStack}>
            <article className={styles.panel}>
              <div className={`${styles.panelHeader} ${!recentSalesOpen ? styles.panelHeaderCollapsed : ""}`}>
                <h2 className={styles.panelHeadingWrap}>
                  <button
                    type="button"
                    className={styles.panelToggle}
                    aria-expanded={recentSalesOpen}
                    aria-controls="dashboard-recent-sales"
                    onClick={() => setRecentSalesOpen((open) => !open)}
                  >
                    <ChevronDown
                      size={16}
                      className={`${styles.chevron} ${recentSalesOpen ? styles.chevronOpen : ""}`}
                      aria-hidden="true"
                    />
                    <span>Últimas ventas</span>
                  </button>
                </h2>
                <Link className={styles.panelLink} href="/dashboard/sales/history">Ver historial</Link>
              </div>
              {recentSalesOpen && (
                <div id="dashboard-recent-sales" className={styles.panelBody}>
                  {recentSales.length > 0 ? (
                    <ul className={styles.salesList}>
                      {recentSales.map((sale) => (
                        <li className={styles.saleRow} key={sale.id}>
                          <div className={styles.saleDetails}>
                            <strong title={sale.customerName}>{sale.customerName}</strong>
                            <span>
                              {formatBusinessDateTime(sale.saleDate, dashboardData.timezone)} · {sale.paymentType === "CREDIT" ? "Crédito" : "Contado"}
                              {sale.itemCount > 0 ? ` · ${sale.itemCount} ítem${sale.itemCount === 1 ? "" : "s"}` : ""}
                            </span>
                          </div>
                          <strong className={styles.saleTotal}>{formatMoney(sale.total)}</strong>
                        </li>
                      ))}
                    </ul>
                  ) : <p className={styles.emptyState}>Todavía no hay ventas completadas.</p>}
                </div>
              )}
            </article>

            <article className={styles.panel}>
              <div className={`${styles.panelHeader} ${!topProductsOpen ? styles.panelHeaderCollapsed : ""}`}>
                <h2 className={styles.panelHeadingWrap}>
                  <button
                    type="button"
                    className={styles.panelToggle}
                    aria-expanded={topProductsOpen}
                    aria-controls="dashboard-top-products"
                    onClick={() => setTopProductsOpen((open) => !open)}
                  >
                    <ChevronDown
                      size={16}
                      className={`${styles.chevron} ${topProductsOpen ? styles.chevronOpen : ""}`}
                      aria-hidden="true"
                    />
                    <span>Más vendidos este mes</span>
                  </button>
                </h2>
                <Link className={styles.panelLink} href="/dashboard/reports">Ver reportes</Link>
              </div>
              {topProductsOpen && (
                <div id="dashboard-top-products" className={styles.panelBody}>
                  {topProducts.length > 0 ? (
                    <ul className={styles.topProductsList}>
                      {topProducts.map((product, index) => (
                        <li className={styles.topProductRow} key={product.id}>
                          <span className={styles.topProductRank}>{index + 1}</span>
                          <div className={styles.topProductInfo}>
                            <strong title={product.name}>{product.name}</strong>
                            <span>{formatUnitsSold(product.unitsSold, product.unitType)} vendidos</span>
                          </div>
                          <strong className={styles.saleTotal}>{formatMoney(product.revenue)}</strong>
                        </li>
                      ))}
                    </ul>
                  ) : <p className={styles.emptyState}>Sin productos vendidos este mes.</p>}
                </div>
              )}
            </article>
          </div>
        </section>
      </main>
    </div>
  )
}
