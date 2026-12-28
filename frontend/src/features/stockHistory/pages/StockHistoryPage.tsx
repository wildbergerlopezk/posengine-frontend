"use client"

import { useCallback, useEffect, useState } from "react"
import { Header } from "@/src/shared/components/Header"
import { Pagination } from "@/src/shared/components/Pagination"
import { useAuthStore } from "@/src/features/auth/store/auth.store"
import { API_BASE_URL } from "@/src/shared/config/api"
import tableStyles from "@/src/features/products/pages/ProductsPage.module.css"
import { DataTableCard, dataTableStyles } from "@/src/shared/components/DataTable"
import { AlertCircle, ArrowDown, ArrowUp, Boxes, Loader2, Search, X } from "@/src/shared/components/icons"
import styles from "./StockHistoryPage.module.css"

const API_BASE = API_BASE_URL
const LIMIT = 20

type MovementType = "INITIAL" | "PURCHASE" | "SALE" | "MANUAL"
type SourceType = "PURCHASE" | "SALE" | "MANUAL" | "RETURN"

interface Movement {
  id: string
  productId: string
  type: MovementType
  sourceType: SourceType
  quantity: number
  before: number
  after: number
  notes?: string | null
  referenceId?: string | null
  createdAt: string
  product?: {
    id: string
    name: string
    sku?: string | null
  }
}

interface PaginatedResponse {
  items: Movement[]
  total: number
  page: number
  limit: number
}

function formatDateTime(value: string) {
  return new Date(value).toLocaleString("es-PY", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })
}

function formatQty(value: number) {
  return Number(value).toLocaleString("es-PY", { maximumFractionDigits: 2 })
}

function getTypeLabel(type: MovementType) {
  const map: Record<MovementType, string> = {
    INITIAL: "Inicial",
    PURCHASE: "Compra",
    SALE: "Venta",
    MANUAL: "Manual",
  }
  return map[type]
}

export function StockHistoryPage() {
  const { accessToken } = useAuthStore()

  const [items, setItems] = useState<Movement[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [search, setSearch] = useState("")
  const [debouncedSearch, setDebouncedSearch] = useState("")
  const [typeFilter, setTypeFilter] = useState<MovementType | "ALL">("ALL")
  const [dateFrom, setDateFrom] = useState("")
  const [dateTo, setDateTo] = useState("")

  const fetchMovements = useCallback(async (signal: AbortSignal) => {
    setLoading(true)
    setError(null)

    try {
      const params = new URLSearchParams({
        page: String(page),
        limit: String(LIMIT),
      })
      if (debouncedSearch) params.set("search", debouncedSearch)
      if (typeFilter !== "ALL") params.set("type", typeFilter)
      if (dateFrom) params.set("dateFrom", dateFrom)
      if (dateTo) params.set("dateTo", dateTo)

      const res = await fetch(`${API_BASE}/stock-movements?${params.toString()}`, {
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        signal,
      })

      if (!res.ok) throw new Error("No se pudo cargar el historial de stock")

      const data: PaginatedResponse = await res.json()
      if (!signal.aborted) {
        setItems(data.items ?? [])
        setTotal(data.total ?? 0)
      }
    } catch (err) {
      if (!signal.aborted) setError(err instanceof Error ? err.message : "Error desconocido")
    } finally {
      if (!signal.aborted) setLoading(false)
    }
  }, [accessToken, page, debouncedSearch, typeFilter, dateFrom, dateTo])

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 300)
    return () => clearTimeout(timer)
  }, [search])

  useEffect(() => {
    if (search.trim() !== debouncedSearch) return
    const controller = new AbortController()
    void fetchMovements(controller.signal)
    return () => controller.abort()
  }, [fetchMovements, search, debouncedSearch])

  // Reset page when filter changes
  useEffect(() => { setPage(1) }, [search, typeFilter, dateFrom, dateTo])

  const hasActiveFilters = search.trim() !== "" || typeFilter !== "ALL" || dateFrom !== "" || dateTo !== ""

  const clearFilters = () => {
    setSearch("")
    setTypeFilter("ALL")
    setDateFrom("")
    setDateTo("")
  }

  const totalPages = Math.max(1, Math.ceil(total / LIMIT))

  return (
    <div className={dataTableStyles.page}>
      <Header title="Historial de stock" />

      <div className={dataTableStyles.container}>
        {/* ── Error banner ── */}
        {error && (
          <div className={tableStyles.errorBanner}>
            <AlertCircle size={16} />
            {error}
            <button type="button" className={styles.bannerClose} onClick={() => setError(null)}>
              <X size={14} />
            </button>
          </div>
        )}

        {/* ── Filters ── */}
        <div className={dataTableStyles.filterBar}>
          <div className={styles.searchWrapper}>
            <Search size={15} className={styles.searchIcon} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className={styles.searchInput}
              placeholder="Buscar por producto, SKU o nota..."
            />
            {search && (
              <button type="button" className={styles.searchClear} onClick={() => setSearch("")}>
                <X size={13} />
              </button>
            )}
          </div>

          <div className={styles.statusTabs}>
            {(["ALL", "INITIAL", "PURCHASE", "SALE", "MANUAL"] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                className={`${styles.statusTab} ${typeFilter === tab ? styles.statusTabActive : ""}`}
                onClick={() => setTypeFilter(tab)}
              >
                {tab === "ALL" ? "Todos" : getTypeLabel(tab)}
              </button>
            ))}
          </div>

          <div className={styles.dateRange}>
            <input
              type="date"
              className={styles.dateInput}
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              title="Desde"
            />
            <span className={styles.dateSeparator}>→</span>
            <input
              type="date"
              className={styles.dateInput}
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              title="Hasta"
            />
          </div>

          {hasActiveFilters && (
            <button type="button" className={styles.clearFiltersBtn} onClick={clearFilters}>
              <X size={13} /> Limpiar
            </button>
          )}
        </div>

        {/* ── Table ── */}
        <DataTableCard
          loading={loading}
          scrollResetKey={page}
          ariaLabel="Historial de stock"
          footer={
            <Pagination
              className={dataTableStyles.fixedRegion}
              page={page}
              totalPages={totalPages}
              totalItems={total}
              pageSize={LIMIT}
              itemLabel="movimientos"
              loading={loading}
              disabled={loading}
              onPageChange={setPage}
            />
          }
        >
          <table className={`${tableStyles.table} ${dataTableStyles.compactCells} ${dataTableStyles.densityComfortable} ${styles.historyTable}`}>
                <thead className={tableStyles.tableHeader}>
                  <tr>
                    <th className={`${tableStyles.tableHeaderCell} ${styles.headerCellOverride}`}>Fecha</th>
                    <th className={`${tableStyles.tableHeaderCell} ${styles.headerCellOverride}`}>Producto</th>
                    <th className={`${tableStyles.tableHeaderCell} ${styles.headerCellOverride}`}>Tipo</th>
                    <th className={`${tableStyles.tableHeaderCell} ${tableStyles.tableHeaderCellRight} ${styles.headerCellOverride}`}>Cantidad</th>
                    <th className={`${tableStyles.tableHeaderCell} ${tableStyles.tableHeaderCellRight} ${styles.headerCellOverride}`}>Antes</th>
                    <th className={`${tableStyles.tableHeaderCell} ${tableStyles.tableHeaderCellRight} ${styles.headerCellOverride}`}>Después</th>
                    <th className={`${tableStyles.tableHeaderCell} ${styles.headerCellOverride}`}>Detalle</th>
                  </tr>
                </thead>

                <tbody
                  className={loading && items.length > 0 ? dataTableStyles.tbodyLoading : undefined}
                  aria-busy={loading}
                >
                  {loading && items.length === 0 ? (
                    <tr>
                      <td colSpan={7}>
                        <div className={tableStyles.emptyState}>
                          <Loader2 size={26} className={tableStyles.spinner} />
                        </div>
                      </td>
                    </tr>
                  ) : items.length === 0 ? (
                    <tr>
                      <td colSpan={7}>
                        <div className={tableStyles.emptyState}>
                          <Boxes size={32} className={tableStyles.emptyStateIcon} />
                          <p className={tableStyles.emptyStateTitle}>Sin movimientos de stock</p>
                          <p>No hay resultados con los filtros aplicados</p>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    items.map((item) => {
                      const isPositive = item.quantity >= 0
                      const dateTime = formatDateTime(item.createdAt)
                      const productName = item.product?.name ?? "Producto eliminado"
                      const productSku = item.product?.sku ?? "Sin SKU"
                      const note = item.notes || "—"
                      return (
                        <tr key={item.id} className={tableStyles.tableRow}>
                          <td className={tableStyles.tableCell}>
                            <span className={styles.dateText} title={dateTime}>{dateTime}</span>
                          </td>
                          <td className={tableStyles.tableCell}>
                            <div className={styles.productCell}>
                              <span className={styles.productName} title={productName}>{productName}</span>
                              <span className={styles.productSku} title={productSku}>{productSku}</span>
                            </div>
                          </td>
                          <td className={tableStyles.tableCell}>
                            <span className={styles.typeBadge}>{getTypeLabel(item.type)}</span>
                          </td>
                          <td className={`${tableStyles.tableCell} ${tableStyles.tableCellRight}`}>
                            <span className={`${styles.qty} ${isPositive ? styles.qtyIn : styles.qtyOut}`}>
                              {isPositive ? <ArrowUp size={11} /> : <ArrowDown size={11} />}
                              {formatQty(Math.abs(item.quantity))}
                            </span>
                          </td>
                          <td className={`${tableStyles.tableCell} ${tableStyles.tableCellRight}`}>
                            <span className={styles.stockValue}>{formatQty(item.before)}</span>
                          </td>
                          <td className={`${tableStyles.tableCell} ${tableStyles.tableCellRight}`}>
                            <span className={styles.stockValue}>{formatQty(item.after)}</span>
                          </td>
                          <td className={tableStyles.tableCell}>
                            <span className={styles.noteText} title={note}>{note}</span>
                          </td>
                        </tr>
                      )
                    })
                  )}
                </tbody>
              </table>
        </DataTableCard>
      </div>
    </div>
  )
}
