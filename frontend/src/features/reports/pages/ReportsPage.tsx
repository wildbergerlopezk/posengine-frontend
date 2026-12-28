"use client"

import { useCallback, useEffect, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import {
  AlertTriangle,
  BarChart3,
  ChevronDown,
  Clock3,
  Download,
  Loader2,
  Package,
  Search,
  TrendingDown,
  TrendingUp,
} from "@/src/shared/components/icons"
import { toast } from "sonner"
import { Header } from "@/src/shared/components/Header"
import { Pagination } from "@/src/shared/components/Pagination"
import { useAuthStore } from "@/src/features/auth/store/auth.store"
import { API_BASE_URL } from "@/src/shared/config/api"
import { formatCurrency } from "@/src/shared/hooks/useFormatCurrency"
import styles from "./ReportsPage.module.css"

type ReportTab = "performance" | "stagnant" | "summary"

interface PerformanceItem {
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
  grossProfit: number
  marginPercent: number
  lastSoldAt: string | null
}

interface ProductPerformanceResponse {
  range: { dateFrom: string; dateTo: string }
  summary: {
    distinctProductsSold: number
    totalUnitsSold: number
    totalRevenue: number
  }
  topSelling: PerformanceItem[]
  leastSelling: PerformanceItem[]
}

interface StagnantItem {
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
  lastSoldAt: string | null
  daysWithoutSale: number
}

interface StagnantStockResponse {
  days: number
  maxUnitsSold: number
  page: number
  limit: number
  total: number
  summary: {
    totalProducts: number
    totalUnits: number
    totalImmobilizedCapital: number
  }
  items: StagnantItem[]
}

interface SalesSummaryResponse {
  range: { dateFrom: string; dateTo: string }
  totals: {
    salesCount: number
    unitsSold: number
    grossRevenue: number
    discountTotal: number
    netRevenue: number
    confirmedReturns: number
    netAfterReturns: number
    estimatedCost: number
    grossProfit: number
    marginPercent: number
  }
  byPaymentMethod: Array<{ method: string; salesCount: number; amount: number }>
  byCategory: Array<{
    categoryId: string | null
    categoryName: string
    unitsSold: number
    revenue: number
    cost: number
    profit: number
    marginPercent: number
  }>
}

const UNIT_SHORT: Record<string, string> = {
  UNIT: "u.",
  KG: "kg",
  G: "g",
  L: "L",
  ML: "ml",
  MG: "mg",
}

const PAYMENT_LABELS: Record<string, string> = {
  CASH: "Efectivo",
  CARD: "Tarjeta",
  TRANSFER: "Transferencia",
  CREDIT: "Crédito",
}

function toIsoDate(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, "0")
  const d = String(date.getDate()).padStart(2, "0")
  return `${y}-${m}-${d}`
}

function getDefaultRange(daysBack = 30) {
  const now = new Date()
  const from = new Date(now.getTime() - (daysBack - 1) * 24 * 60 * 60 * 1000)
  return { dateFrom: toIsoDate(from), dateTo: toIsoDate(now) }
}

function getCurrentMonthRange() {
  const now = new Date()
  const from = new Date(now.getFullYear(), now.getMonth(), 1)
  return { dateFrom: toIsoDate(from), dateTo: toIsoDate(now) }
}

function formatQty(value: number, unitType: string) {
  const formatted = value % 1 === 0 ? value.toLocaleString("es-PY") : value.toFixed(3)
  return `${formatted} ${UNIT_SHORT[unitType] ?? unitType}`
}

function formatDate(iso: string | null) {
  if (!iso) return "Sin ventas"
  return new Date(iso).toLocaleDateString("es-PY", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  })
}

function ProductThumb({ src, alt }: { src: string | null; alt: string }) {
  const [failed, setFailed] = useState(false)
  if (!src || failed) {
    return (
      <span className={styles.thumbPlaceholder} aria-hidden="true">
        <Package size={15} />
      </span>
    )
  }
  return (
    <img
      src={src}
      alt={alt}
      className={styles.thumbImg}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
    />
  )
}

export function ReportsPage() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { accessToken, user } = useAuthStore()
  const isCashier = user?.role === "CASHIER"

  const rawTab = searchParams.get("tab")
  const initialTab: ReportTab =
    rawTab === "stagnant" || rawTab === "summary" || rawTab === "performance"
      ? rawTab
      : "performance"

  const [activeTab, setActiveTab] = useState<ReportTab>(initialTab)

  useEffect(() => {
    if (rawTab === "stagnant" || rawTab === "summary" || rawTab === "performance") {
      setActiveTab(rawTab)
    }
  }, [rawTab])

  const changeTab = (next: ReportTab) => {
    setActiveTab(next)
    router.replace(`/dashboard/reports?tab=${next}`, { scroll: false })
  }

  // Date range shared by performance & summary
  const initialRange = getDefaultRange(30)
  const [dateFrom, setDateFrom] = useState(initialRange.dateFrom)
  const [dateTo, setDateTo] = useState(initialRange.dateTo)

  // Performance tab state
  const [sortBy, setSortBy] = useState<"units" | "revenue">("units")
  const [includeZeroSales, setIncludeZeroSales] = useState(false)
  const [topOpen, setTopOpen] = useState(true)
  const [leastOpen, setLeastOpen] = useState(true)
  const [performance, setPerformance] = useState<ProductPerformanceResponse | null>(null)
  const [loadingPerf, setLoadingPerf] = useState(false)

  // Stagnant tab state
  const [stagnantDays, setStagnantDays] = useState(30)
  const [maxUnitsSold, setMaxUnitsSold] = useState(0)
  const [stagnantSearch, setStagnantSearch] = useState("")
  const [debouncedStagnantSearch, setDebouncedStagnantSearch] = useState("")
  const [stagnantPage, setStagnantPage] = useState(1)
  const [stagnantData, setStagnantData] = useState<StagnantStockResponse | null>(null)
  const [loadingStagnant, setLoadingStagnant] = useState(false)

  // Summary tab state
  const [summaryData, setSummaryData] = useState<SalesSummaryResponse | null>(null)
  const [loadingSummary, setLoadingSummary] = useState(false)
  const [exportingCsv, setExportingCsv] = useState(false)

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedStagnantSearch(stagnantSearch.trim())
      setStagnantPage(1)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [stagnantSearch])

  const loadPerformance = useCallback(async (signal?: AbortSignal) => {
    if (!accessToken || isCashier) return
    setLoadingPerf(true)
    try {
      const params = new URLSearchParams({
        dateFrom,
        dateTo,
        sortBy,
        includeZeroSales: String(includeZeroSales),
        limit: "20",
      })
      const res = await fetch(`${API_BASE_URL}/reports/product-performance?${params}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal,
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error(body.message || "Error al cargar el ranking de productos")
      }
      const data = (await res.json()) as ProductPerformanceResponse
      if (!signal?.aborted) setPerformance(data)
    } catch (err) {
      if (!signal?.aborted) {
        toast.error(err instanceof Error ? err.message : "Error al cargar reportes")
      }
    } finally {
      if (!signal?.aborted) setLoadingPerf(false)
    }
  }, [accessToken, isCashier, dateFrom, dateTo, sortBy, includeZeroSales])

  const loadStagnant = useCallback(async (signal?: AbortSignal) => {
    if (!accessToken || isCashier) return
    setLoadingStagnant(true)
    try {
      const params = new URLSearchParams({
        days: String(stagnantDays),
        maxUnitsSold: String(maxUnitsSold),
        page: String(stagnantPage),
        limit: "20",
      })
      if (debouncedStagnantSearch) params.set("search", debouncedStagnantSearch)
      const res = await fetch(`${API_BASE_URL}/reports/stagnant-stock?${params}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal,
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error(body.message || "Error al cargar stock estancado")
      }
      const data = (await res.json()) as StagnantStockResponse
      if (!signal?.aborted) setStagnantData(data)
    } catch (err) {
      if (!signal?.aborted) {
        toast.error(err instanceof Error ? err.message : "Error al cargar stock estancado")
      }
    } finally {
      if (!signal?.aborted) setLoadingStagnant(false)
    }
  }, [accessToken, isCashier, stagnantDays, maxUnitsSold, stagnantPage, debouncedStagnantSearch])

  const loadSummary = useCallback(async (signal?: AbortSignal) => {
    if (!accessToken || isCashier) return
    setLoadingSummary(true)
    try {
      const params = new URLSearchParams({ dateFrom, dateTo })
      const res = await fetch(`${API_BASE_URL}/reports/sales-summary?${params}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal,
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error(body.message || "Error al cargar resumen de ventas")
      }
      const data = (await res.json()) as SalesSummaryResponse
      if (!signal?.aborted) setSummaryData(data)
    } catch (err) {
      if (!signal?.aborted) {
        toast.error(err instanceof Error ? err.message : "Error al cargar resumen")
      }
    } finally {
      if (!signal?.aborted) setLoadingSummary(false)
    }
  }, [accessToken, isCashier, dateFrom, dateTo])

  useEffect(() => {
    const controller = new AbortController()
    if (activeTab === "performance") void loadPerformance(controller.signal)
    if (activeTab === "stagnant") void loadStagnant(controller.signal)
    if (activeTab === "summary") void loadSummary(controller.signal)
    return () => controller.abort()
  }, [activeTab, loadPerformance, loadStagnant, loadSummary])

  const handleExportCsv = async () => {
    if (!accessToken) return
    setExportingCsv(true)
    try {
      const params = new URLSearchParams({ dateFrom, dateTo })
      const res = await fetch(`${API_BASE_URL}/reports/export.csv?${params}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      })
      if (!res.ok) throw new Error("No se pudo exportar el CSV")
      const blob = await res.blob()
      const url = window.URL.createObjectURL(blob)
      const anchor = document.createElement("a")
      anchor.href = url
      anchor.download = `ventas_${dateFrom}_${dateTo}.csv`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      window.URL.revokeObjectURL(url)
      toast.success("Archivo CSV descargado")
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Error al exportar CSV")
    } finally {
      setExportingCsv(false)
    }
  }

  const applyPreset = (days: number | "month") => {
    const range = days === "month" ? getCurrentMonthRange() : getDefaultRange(days)
    setDateFrom(range.dateFrom)
    setDateTo(range.dateTo)
  }

  if (isCashier) {
    return (
      <div className={styles.page}>
        <Header title="Reportes y análisis" />
        <main className={styles.container}>
          <div className={styles.emptyCard}>
            <AlertTriangle size={28} />
            <h2>Acceso restringido</h2>
            <p>Solo usuarios administradores pueden consultar los reportes de ventas y rentabilidad.</p>
          </div>
        </main>
      </div>
    )
  }

  const stagnantTotalPages = stagnantData ? Math.max(1, Math.ceil(stagnantData.total / stagnantData.limit)) : 1

  return (
    <div className={styles.page}>
      <Header title="Reportes y análisis" />

      <main className={styles.container}>
        <div className={styles.tabsBar} role="tablist" aria-label="Secciones de reportes">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "performance"}
            className={`${styles.tabBtn} ${activeTab === "performance" ? styles.tabBtnActive : ""}`}
            onClick={() => changeTab("performance")}
          >
            <TrendingUp size={16} /> Más y menos vendidos
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "stagnant"}
            className={`${styles.tabBtn} ${activeTab === "stagnant" ? styles.tabBtnActive : ""}`}
            onClick={() => changeTab("stagnant")}
          >
            <Clock3 size={16} /> Stock estancado
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "summary"}
            className={`${styles.tabBtn} ${activeTab === "summary" ? styles.tabBtnActive : ""}`}
            onClick={() => changeTab("summary")}
          >
            <BarChart3 size={16} /> Resumen y rentabilidad
          </button>
        </div>

        {(activeTab === "performance" || activeTab === "summary") && (
          <section className={styles.filtersBar}>
            <div className={styles.presetGroup}>
              <button type="button" className={styles.presetBtn} onClick={() => applyPreset(7)}>7 días</button>
              <button type="button" className={styles.presetBtn} onClick={() => applyPreset(30)}>30 días</button>
              <button type="button" className={styles.presetBtn} onClick={() => applyPreset("month")}>Este mes</button>
              <button type="button" className={styles.presetBtn} onClick={() => applyPreset(90)}>90 días</button>
            </div>
            <div className={styles.dateGroup}>
              <input
                type="date"
                className={styles.controlInput}
                value={dateFrom}
                max={dateTo}
                onChange={(e) => setDateFrom(e.target.value)}
                aria-label="Fecha desde"
              />
              <span className={styles.dateSep}>→</span>
              <input
                type="date"
                className={styles.controlInput}
                value={dateTo}
                min={dateFrom}
                onChange={(e) => setDateTo(e.target.value)}
                aria-label="Fecha hasta"
              />
            </div>

            {activeTab === "performance" && (
              <div className={styles.perfOptions}>
                <select
                  className={styles.controlSelect}
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as "units" | "revenue")}
                  aria-label="Ordenar por"
                >
                  <option value="units">Por unidades vendidas</option>
                  <option value="revenue">Por monto facturado</option>
                </select>
                <label className={styles.checkboxLabel}>
                  <input
                    type="checkbox"
                    checked={includeZeroSales}
                    onChange={(e) => setIncludeZeroSales(e.target.checked)}
                  />
                  Incluir 0 ventas
                </label>
              </div>
            )}

            {activeTab === "summary" && (
              <button
                type="button"
                className={styles.exportBtn}
                onClick={() => void handleExportCsv()}
                disabled={exportingCsv}
              >
                {exportingCsv ? <Loader2 size={15} className={styles.spinner} /> : <Download size={15} />}
                Exportar CSV
              </button>
            )}
          </section>
        )}

        {activeTab === "performance" && (
          <>
            <div className={styles.kpiGrid}>
              <div className={styles.kpiCard}>
                <span className={styles.kpiLabel}>Productos distintos vendidos</span>
                <strong className={styles.kpiValue}>
                  {(performance?.summary.distinctProductsSold ?? 0).toLocaleString("es-PY")}
                </strong>
              </div>
              <div className={styles.kpiCard}>
                <span className={styles.kpiLabel}>Unidades totales vendidas</span>
                <strong className={styles.kpiValue}>
                  {(performance?.summary.totalUnitsSold ?? 0).toLocaleString("es-PY")}
                </strong>
              </div>
              <div className={styles.kpiCard}>
                <span className={styles.kpiLabel}>Facturación del período</span>
                <strong className={`${styles.kpiValue} ${styles.valuePrimary}`}>
                  {formatCurrency(performance?.summary.totalRevenue ?? 0)}
                </strong>
              </div>
            </div>

            {loadingPerf && !performance ? (
              <div className={styles.loadingCard}><Loader2 size={24} className={styles.spinner} /> Cargando análisis…</div>
            ) : (
              <div className={styles.dualGrid}>
                <section className={`${styles.panel} ${topOpen ? styles.panelExpanded : styles.panelCollapsed}`}>
                  <h2 className={styles.panelHeadingWrap}>
                    <button
                      type="button"
                      className={`${styles.panelToggle} ${topOpen ? styles.panelToggleOpen : ""}`}
                      aria-expanded={topOpen}
                      aria-controls="reports-top-selling"
                      onClick={() => setTopOpen((open) => !open)}
                    >
                      <span className={styles.panelTitleGroup}>
                        <span className={styles.panelTitle}>
                          <TrendingUp size={17} className={styles.iconPositive} /> Top más vendidos
                        </span>
                        <span className={styles.panelCount}>
                          {(performance?.topSelling.length ?? 0).toLocaleString("es-PY")}
                        </span>
                      </span>
                      <ChevronDown
                        size={17}
                        className={`${styles.chevron} ${topOpen ? styles.chevronOpen : ""}`}
                        aria-hidden="true"
                      />
                    </button>
                  </h2>
                  {topOpen && (
                    <div id="reports-top-selling" className={styles.tableScroll}>
                      <table className={styles.table}>
                        <thead>
                          <tr>
                            <th>#</th>
                            <th>Producto</th>
                            <th className={styles.right}>Vendidos</th>
                            <th className={styles.right}>Facturación</th>
                            <th className={styles.right}>Margen</th>
                          </tr>
                        </thead>
                        <tbody>
                          {performance && performance.topSelling.length > 0 ? (
                            performance.topSelling.map((item, idx) => (
                              <tr key={item.productId}>
                                <td className={styles.rankCell}>{idx + 1}</td>
                                <td>
                                  <div className={styles.productCell}>
                                    <ProductThumb src={item.imageUrl} alt={item.productName} />
                                    <div className={styles.productMeta}>
                                      <span className={styles.productName}>{item.productName}</span>
                                      <span className={styles.productSub}>
                                        {item.categoryName} · Stock: {formatQty(item.stock, item.unitType)}
                                      </span>
                                    </div>
                                  </div>
                                </td>
                                <td className={styles.right}>{formatQty(item.unitsSold, item.unitType)}</td>
                                <td className={styles.right}><strong>{formatCurrency(item.revenue)}</strong></td>
                                <td className={`${styles.right} ${styles.positiveText}`}>{item.marginPercent.toFixed(1)}%</td>
                              </tr>
                            ))
                          ) : (
                            <tr><td colSpan={5} className={styles.emptyRow}>Sin ventas registradas en este rango.</td></tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>

                <section className={`${styles.panel} ${leastOpen ? styles.panelExpanded : styles.panelCollapsed}`}>
                  <h2 className={styles.panelHeadingWrap}>
                    <button
                      type="button"
                      className={`${styles.panelToggle} ${leastOpen ? styles.panelToggleOpen : ""}`}
                      aria-expanded={leastOpen}
                      aria-controls="reports-least-selling"
                      onClick={() => setLeastOpen((open) => !open)}
                    >
                      <span className={styles.panelTitleGroup}>
                        <span className={styles.panelTitle}>
                          <TrendingDown size={17} className={styles.iconWarning} /> Menos vendidos
                        </span>
                        <span className={styles.panelCount}>
                          {(performance?.leastSelling.length ?? 0).toLocaleString("es-PY")}
                        </span>
                      </span>
                      <ChevronDown
                        size={17}
                        className={`${styles.chevron} ${leastOpen ? styles.chevronOpen : ""}`}
                        aria-hidden="true"
                      />
                    </button>
                  </h2>
                  {leastOpen && (
                    <div id="reports-least-selling" className={styles.tableScroll}>
                      <table className={styles.table}>
                        <thead>
                          <tr>
                            <th>#</th>
                            <th>Producto</th>
                            <th className={styles.right}>Vendidos</th>
                            <th className={styles.right}>Facturación</th>
                            <th className={styles.right}>Últ. venta</th>
                          </tr>
                        </thead>
                        <tbody>
                          {performance && performance.leastSelling.length > 0 ? (
                            performance.leastSelling.map((item, idx) => (
                              <tr key={item.productId}>
                                <td className={styles.rankCell}>{idx + 1}</td>
                                <td>
                                  <div className={styles.productCell}>
                                    <ProductThumb src={item.imageUrl} alt={item.productName} />
                                    <div className={styles.productMeta}>
                                      <span className={styles.productName}>{item.productName}</span>
                                      <span className={styles.productSub}>
                                        {item.categoryName} · Stock: {formatQty(item.stock, item.unitType)}
                                      </span>
                                    </div>
                                  </div>
                                </td>
                                <td className={styles.right}>{formatQty(item.unitsSold, item.unitType)}</td>
                                <td className={styles.right}>{formatCurrency(item.revenue)}</td>
                                <td className={styles.right}>{formatDate(item.lastSoldAt)}</td>
                              </tr>
                            ))
                          ) : (
                            <tr><td colSpan={5} className={styles.emptyRow}>Sin datos para mostrar en este rango.</td></tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              </div>
            )}
          </>
        )}

        {activeTab === "stagnant" && (
          <>
            <section className={styles.filtersBar}>
              <div className={styles.presetGroup}>
                <label className={styles.inlineLabel}>
                  Sin movimiento en:
                  <select
                    className={styles.controlSelect}
                    value={stagnantDays}
                    onChange={(e) => {
                      setStagnantDays(Number(e.target.value))
                      setStagnantPage(1)
                    }}
                  >
                    <option value={30}>Últimos 30 días</option>
                    <option value={60}>Últimos 60 días</option>
                    <option value={90}>Últimos 90 días</option>
                    <option value={180}>Últimos 180 días</option>
                  </select>
                </label>
                <label className={styles.inlineLabel}>
                  Volumen máximo:
                  <select
                    className={styles.controlSelect}
                    value={maxUnitsSold}
                    onChange={(e) => {
                      setMaxUnitsSold(Number(e.target.value))
                      setStagnantPage(1)
                    }}
                  >
                    <option value={0}>0 ventas</option>
                    <option value={2}>Hasta 2 unidades</option>
                    <option value={5}>Hasta 5 unidades</option>
                  </select>
                </label>
              </div>

              <div className={styles.searchWrap}>
                <Search size={15} className={styles.searchIcon} />
                <input
                  type="text"
                  className={styles.searchInput}
                  placeholder="Buscar por nombre, SKU o código…"
                  value={stagnantSearch}
                  onChange={(e) => setStagnantSearch(e.target.value)}
                />
              </div>
            </section>

            <div className={styles.kpiGrid}>
              <div className={styles.kpiCard}>
                <span className={styles.kpiLabel}>Productos estancados</span>
                <strong className={styles.kpiValue}>
                  {(stagnantData?.summary.totalProducts ?? 0).toLocaleString("es-PY")}
                </strong>
              </div>
              <div className={styles.kpiCard}>
                <span className={styles.kpiLabel}>Unidades paradas</span>
                <strong className={styles.kpiValue}>
                  {(stagnantData?.summary.totalUnits ?? 0).toLocaleString("es-PY")}
                </strong>
              </div>
              <div className={styles.kpiCard}>
                <span className={styles.kpiLabel}>Capital inmovilizado (a costo)</span>
                <strong className={`${styles.kpiValue} ${styles.warningText}`}>
                  {formatCurrency(stagnantData?.summary.totalImmobilizedCapital ?? 0)}
                </strong>
              </div>
            </div>

            <section className={styles.panel}>
              <div className={styles.tableScroll}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Producto</th>
                      <th>Categoría</th>
                      <th className={styles.right}>Stock</th>
                      <th className={styles.right}>Costo unit.</th>
                      <th className={styles.right}>Capital parado</th>
                      <th className={styles.right}>Vendido ({stagnantDays}d)</th>
                      <th className={styles.right}>Días sin venta</th>
                      <th className={styles.right}>Últ. venta</th>
                    </tr>
                  </thead>
                  <tbody>
                    {loadingStagnant && !stagnantData ? (
                      <tr><td colSpan={8} className={styles.emptyRow}><Loader2 size={20} className={styles.spinner} /> Analizando stock…</td></tr>
                    ) : stagnantData && stagnantData.items.length > 0 ? (
                      stagnantData.items.map((item) => (
                        <tr key={item.productId}>
                          <td>
                            <div className={styles.productCell}>
                              <ProductThumb src={item.imageUrl} alt={item.productName} />
                              <div className={styles.productMeta}>
                                <span className={styles.productName}>{item.productName}</span>
                                <span className={styles.productSub}>{item.sku || item.barcode || "—"}</span>
                              </div>
                            </div>
                          </td>
                          <td>{item.categoryName}</td>
                          <td className={styles.right}>{formatQty(item.stock, item.unitType)}</td>
                          <td className={styles.right}>{formatCurrency(item.cost)}</td>
                          <td className={styles.right}><strong className={styles.warningText}>{formatCurrency(item.immobilizedCapital)}</strong></td>
                          <td className={styles.right}>{formatQty(item.unitsSoldInPeriod, item.unitType)}</td>
                          <td className={styles.right}>{item.daysWithoutSale.toLocaleString("es-PY")} d</td>
                          <td className={styles.right}>{formatDate(item.lastSoldAt)}</td>
                        </tr>
                      ))
                    ) : (
                      <tr><td colSpan={8} className={styles.emptyRow}>No hay productos estancados con estos filtros.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
              {stagnantData && (
                <Pagination
                  page={stagnantPage}
                  totalPages={stagnantTotalPages}
                  totalItems={stagnantData.total}
                  pageSize={stagnantData.limit}
                  itemLabel="productos estancados"
                  loading={loadingStagnant}
                  disabled={loadingStagnant}
                  onPageChange={setStagnantPage}
                />
              )}
            </section>
          </>
        )}

        {activeTab === "summary" && (
          loadingSummary && !summaryData ? (
            <div className={styles.loadingCard}><Loader2 size={24} className={styles.spinner} /> Cargando resumen…</div>
          ) : summaryData ? (
            <>
              <div className={styles.kpiGrid}>
                <div className={styles.kpiCard}>
                  <span className={styles.kpiLabel}>Facturación neta</span>
                  <strong className={`${styles.kpiValue} ${styles.valuePrimary}`}>
                    {formatCurrency(summaryData.totals.netAfterReturns)}
                  </strong>
                  <span className={styles.kpiSub}>
                    {summaryData.totals.salesCount.toLocaleString("es-PY")} ventas · {summaryData.totals.unitsSold.toLocaleString("es-PY")} unid.
                  </span>
                </div>
                <div className={styles.kpiCard}>
                  <span className={styles.kpiLabel}>Costo estimado</span>
                  <strong className={styles.kpiValue}>
                    {formatCurrency(summaryData.totals.estimatedCost)}
                  </strong>
                  <span className={styles.kpiSub}>
                    Descuentos: {formatCurrency(summaryData.totals.discountTotal)}
                  </span>
                </div>
                <div className={styles.kpiCard}>
                  <span className={styles.kpiLabel}>Ganancia bruta</span>
                  <strong className={`${styles.kpiValue} ${styles.positiveText}`}>
                    {formatCurrency(summaryData.totals.grossProfit)}
                  </strong>
                  <span className={styles.kpiSub}>
                    Margen: {summaryData.totals.marginPercent.toFixed(2)}%
                  </span>
                </div>
              </div>

              <div className={styles.dualGrid}>
                <section className={`${styles.panel} ${styles.panelFitContent}`}>
                  <div className={styles.panelHeader}><h2>Por medio de pago</h2></div>
                  <div className={styles.tableScroll}>
                    <table className={styles.table}>
                      <thead>
                        <tr>
                          <th>Medio</th>
                          <th className={styles.right}>Ventas</th>
                          <th className={styles.right}>Monto</th>
                        </tr>
                      </thead>
                      <tbody>
                        {summaryData.byPaymentMethod.length > 0 ? (
                          summaryData.byPaymentMethod.map((row) => (
                            <tr key={row.method}>
                              <td>{PAYMENT_LABELS[row.method] ?? row.method}</td>
                              <td className={styles.right}>{row.salesCount.toLocaleString("es-PY")}</td>
                              <td className={styles.right}><strong>{formatCurrency(row.amount)}</strong></td>
                            </tr>
                          ))
                        ) : (
                          <tr><td colSpan={3} className={styles.emptyRow}>Sin movimientos en este período.</td></tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </section>

                <section className={styles.panel}>
                  <div className={styles.panelHeader}><h2>Por categoría</h2></div>
                  <div className={styles.tableScroll}>
                    <table className={styles.table}>
                      <thead>
                        <tr>
                          <th>Categoría</th>
                          <th className={styles.right}>Unid.</th>
                          <th className={styles.right}>Ingresos</th>
                          <th className={styles.right}>Margen</th>
                        </tr>
                      </thead>
                      <tbody>
                        {summaryData.byCategory.length > 0 ? (
                          summaryData.byCategory.map((row) => (
                            <tr key={row.categoryId ?? row.categoryName}>
                              <td>{row.categoryName}</td>
                              <td className={styles.right}>{row.unitsSold.toLocaleString("es-PY")}</td>
                              <td className={styles.right}><strong>{formatCurrency(row.revenue)}</strong></td>
                              <td className={`${styles.right} ${styles.positiveText}`}>{row.marginPercent.toFixed(1)}%</td>
                            </tr>
                          ))
                        ) : (
                          <tr><td colSpan={4} className={styles.emptyRow}>Sin ventas por categoría.</td></tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </section>
              </div>
            </>
          ) : null
        )}
      </main>
    </div>
  )
}
