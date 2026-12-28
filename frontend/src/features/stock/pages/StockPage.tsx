"use client"

import { useState, useEffect, useCallback } from "react"
import { Header } from "@/src/shared/components/Header"
import { Pagination } from "@/src/shared/components/Pagination"
import { DataTableCard, dataTableStyles } from "@/src/shared/components/DataTable"
import { Search, Package, AlertTriangle, ArrowUpCircle, ArrowDownCircle, Loader2, AlertCircle, X } from "@/src/shared/components/icons"
import { toast } from "sonner"
import { useAuthStore } from "@/src/features/auth/store/auth.store"
import { API_BASE_URL } from "@/src/shared/config/api"
import type { Product } from "@/src/shared/types"
import styles from "./StockPage.module.css"

const PAGE_SIZE = 20

export function StockPage() {
  const { accessToken } = useAuthStore()
  const [products, setProducts] = useState<Product[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState("")
  const [debouncedSearch, setDebouncedSearch] = useState("")
  const [activeTab, setActiveTab] = useState<"all" | "low" | "normal">("all")
  const [activeOnly, setActiveOnly] = useState(false)
  const [queryApplied, setQueryApplied] = useState(false)
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [stockSummary, setStockSummary] = useState({ total: 0, lowStock: 0, normalStock: 0 })
  const [adjustProduct, setAdjustProduct] = useState<Product | null>(null)
  const [adjustType, setAdjustType] = useState<"add" | "remove">("add")
  const [adjustQuantity, setAdjustQuantity] = useState("")
  const [submittingAdjust, setSubmittingAdjust] = useState(false)

  const fetchProducts = useCallback(async (signal: AbortSignal) => {
    setLoading(true)
    setError(null)
    try {
      const params = new URLSearchParams({ page: String(page), limit: String(PAGE_SIZE) })
      if (debouncedSearch) params.set("search", debouncedSearch)
      if (activeTab === "low") params.set("stockStatus", "LOW")
      if (activeTab === "normal") params.set("stockStatus", "NORMAL")
      if (activeOnly) params.set("isActive", "true")

      const res = await fetch(`${API_BASE_URL}/product?${params}`, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        signal,
      })
      if (!res.ok) throw new Error("Error al cargar productos del inventario")
      const data = await res.json()
      if (!signal.aborted) {
        setProducts(data.items ?? data)
        setTotal(data.total ?? 0)
      }
    } catch (err: any) {
      if (!signal.aborted) setError(err.message)
    } finally {
      if (!signal.aborted) setLoading(false)
    }
  }, [accessToken, page, debouncedSearch, activeTab, activeOnly])

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (params.get("stockStatus") === "LOW") setActiveTab("low")
    if (params.get("stockStatus") === "NORMAL") setActiveTab("normal")
    setActiveOnly(params.get("isActive") === "true")
    setQueryApplied(true)
  }, [])

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchQuery.trim()), 300)
    return () => clearTimeout(timer)
  }, [searchQuery])

  useEffect(() => {
    if (!accessToken || !queryApplied || searchQuery.trim() !== debouncedSearch) return
    const controller = new AbortController()
    void fetchProducts(controller.signal)
    return () => controller.abort()
  }, [accessToken, queryApplied, searchQuery, debouncedSearch, fetchProducts])

  useEffect(() => {
    if (!accessToken) return
    const controller = new AbortController()
    const loadSummary = async () => {
      try {
        const res = await fetch(`${API_BASE_URL}/product/stock-summary`, {
          headers: { Authorization: `Bearer ${accessToken}` },
          signal: controller.signal,
        })
        if (!res.ok) throw new Error("Error al cargar el resumen del inventario")
        const summary = await res.json()
        if (!controller.signal.aborted) setStockSummary(summary)
      } catch (err) {
        if (!controller.signal.aborted) console.error(err)
      }
    }
    void loadSummary()
    return () => controller.abort()
  }, [accessToken])

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))

  const handleAdjustStock = async () => {
    if (!adjustProduct || !adjustQuantity || !accessToken) return

    setSubmittingAdjust(true)
    const qty = Number.parseInt(adjustQuantity)
    const newStock = adjustType === "add" ? adjustProduct.stock + qty : Math.max(0, adjustProduct.stock - qty)
    const stockNotes = adjustType === "add" ? `Entrada manual de stock: +${qty}` : `Salida manual de stock: -${qty}`

    try {
      const res = await fetch(`${API_BASE_URL}/product/${adjustProduct.id}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          stock: newStock,
          stockNotes,
        }),
      })

      if (!res.ok) throw new Error("Error al guardar el ajuste de stock en el servidor")
      const updated = await res.json()
      
      setProducts((current) => current.map((p) => (p.id === adjustProduct.id ? { ...p, stock: updated.stock } : p)))
      setStockSummary((current) => {
        const wasLow = adjustProduct.stock <= adjustProduct.stockMinimum
        const isLow = updated.stock <= adjustProduct.stockMinimum
        return {
          ...current,
          lowStock: current.lowStock + Number(isLow) - Number(wasLow),
          normalStock: current.normalStock + Number(!isLow) - Number(!wasLow),
        }
      })
      setAdjustProduct(null)
      setAdjustQuantity("")
    } catch (err: any) {
      toast.error(err.message || "Error al ajustar el stock")
    } finally {
      setSubmittingAdjust(false)
    }
  }

  const openAdjustDialog = (product: Product, type: "add" | "remove") => {
    setAdjustProduct(product)
    setAdjustType(type)
    setAdjustQuantity("")
  }

  return (
    <div className={dataTableStyles.page}>
      <Header title="Gestión de Stock" />

      <div className={dataTableStyles.container}>
        {error && (
          <div className={styles.errorBanner} role="alert">
            <AlertCircle size={16} />
            <span>{error}</span>
            <button type="button" className={styles.bannerClose} onClick={() => setError(null)}>
              <X size={14} />
            </button>
          </div>
        )}

        <div className={dataTableStyles.filterBar}>
          <div className={styles.searchWrapper}>
            <Search size={16} className={styles.searchIcon} />
            <input
              placeholder="Buscar productos..."
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value)
                setPage(1)
              }}
              className={styles.searchInput}
            />
          </div>

          <div className={styles.tabs}>
            <button
              type="button"
              className={`${styles.tabButton} ${activeTab === "all" ? styles.tabButtonActive : ""}`}
              onClick={() => { setActiveTab("all"); setPage(1) }}
            >
              Todos ({stockSummary.total})
            </button>
            <button
              type="button"
              className={`${styles.tabButton} ${activeTab === "low" ? styles.tabButtonActive : ""} ${styles.tabButtonWarning}`}
              onClick={() => { setActiveTab("low"); setPage(1) }}
            >
              Stock Bajo ({stockSummary.lowStock})
            </button>
            <button
              type="button"
              className={`${styles.tabButton} ${activeTab === "normal" ? styles.tabButtonActive : ""}`}
              onClick={() => { setActiveTab("normal"); setPage(1) }}
            >
              Stock Normal ({stockSummary.normalStock})
            </button>
          </div>
        </div>

        <DataTableCard
          loading={loading}
          scrollResetKey={page}
          ariaLabel="Gestión de stock"
          footer={
            <Pagination
              className={dataTableStyles.fixedRegion}
              page={page}
              totalPages={totalPages}
              totalItems={total}
              pageSize={PAGE_SIZE}
              itemLabel="productos"
              loading={loading}
              disabled={loading}
              onPageChange={setPage}
            />
          }
        >
          <table className={`${dataTableStyles.table} ${dataTableStyles.densityCompact} ${styles.stockTable}`}>
            <thead>
              <tr>
                <th className={dataTableStyles.th} style={{ width: "36%" }}>Producto</th>
                <th className={dataTableStyles.th} style={{ width: "16%" }}>Código</th>
                <th className={`${dataTableStyles.th} ${dataTableStyles.thCenter}`} style={{ width: "11%" }}>Stock Actual</th>
                <th className={`${dataTableStyles.th} ${dataTableStyles.thCenter}`} style={{ width: "11%" }}>Stock Mínimo</th>
                <th className={`${dataTableStyles.th} ${dataTableStyles.thCenter}`} style={{ width: "11%" }}>Estado</th>
                <th className={`${dataTableStyles.th} ${dataTableStyles.thRight}`} style={{ width: "15%" }}>Acciones</th>
              </tr>
            </thead>
            <tbody
              className={loading && products.length > 0 ? dataTableStyles.tbodyLoading : undefined}
              aria-busy={loading}
            >
              {loading && products.length === 0 ? (
                <tr>
                  <td colSpan={6}>
                    <div className={dataTableStyles.emptyState}>
                      <Loader2 className={dataTableStyles.spinner} size={28} />
                    </div>
                  </td>
                </tr>
              ) : products.length === 0 ? (
                <tr>
                  <td colSpan={6}>
                    <div className={dataTableStyles.emptyState}>
                      <Package size={32} />
                      <p>No se encontraron productos</p>
                    </div>
                  </td>
                </tr>
              ) : (
                products.map((product) => {
                  const isLowStock = product.stock <= product.stockMinimum
                  return (
                    <tr key={product.id} className={dataTableStyles.row}>
                      <td className={dataTableStyles.td}>
                        <div className={styles.productCell}>
                          <div className={styles.productIcon}>
                            <Package size={14} />
                          </div>
                          <span className={styles.productName} title={product.name}>{product.name}</span>
                        </div>
                      </td>
                      <td className={dataTableStyles.td}>
                        <span className={styles.codeText}>{product.barcode || "—"}</span>
                      </td>
                      <td className={`${dataTableStyles.td} ${dataTableStyles.tdCenter}`}>
                        <span className={`${styles.stockValue} ${isLowStock ? styles.stockValueWarning : ""}`}>
                          {product.stock}
                        </span>
                      </td>
                      <td className={`${dataTableStyles.td} ${dataTableStyles.tdCenter}`}>{product.stockMinimum}</td>
                      <td className={`${dataTableStyles.td} ${dataTableStyles.tdCenter}`}>
                        {isLowStock ? (
                          <span className={`${styles.badge} ${styles.badgeWarning}`}>
                            <AlertTriangle size={12} />
                            Stock bajo
                          </span>
                        ) : (
                          <span className={`${styles.badge} ${styles.badgeSuccess}`}>Normal</span>
                        )}
                      </td>
                      <td className={`${dataTableStyles.td} ${dataTableStyles.tdRight}`}>
                        <div className={styles.actionButtons}>
                          <button type="button" className={styles.entryButton} onClick={() => openAdjustDialog(product, "add")}>
                            <ArrowUpCircle size={13} color="#22c55e" />
                            Entrada
                          </button>
                          <button type="button" className={styles.exitButton} onClick={() => openAdjustDialog(product, "remove")}>
                            <ArrowDownCircle size={13} color="#ef4444" />
                            Salida
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </DataTableCard>
      </div>

      {/* Adjust Stock Modal */}
      {adjustProduct && (
        <div className={styles.modalOverlay} onClick={() => setAdjustProduct(null)}>
          <div data-pos-modal className={styles.modal} onClick={(e) => e.stopPropagation()}>
            <div className={styles.modalHeader}>
              <h2 className={styles.modalTitle}>{adjustType === "add" ? "Entrada de Stock" : "Salida de Stock"}</h2>
              <p className={styles.modalDescription}>
                {adjustProduct.name} - Stock actual: {adjustProduct.stock}
              </p>
            </div>

            <div className={styles.modalContent}>
              <div className={styles.formGroup}>
                <label className={styles.label}>Cantidad</label>
                <input
                  className={styles.input}
                  type="number"
                  min="1"
                  value={adjustQuantity}
                  onChange={(e) => setAdjustQuantity(e.target.value)}
                  placeholder="Ingresa la cantidad"
                  disabled={submittingAdjust}
                />
              </div>

              {adjustQuantity && (
                <div className={styles.previewBox}>
                  <p className={styles.previewText}>
                    Nuevo stock:{" "}
                    <span className={styles.previewValue}>
                      {adjustType === "add"
                        ? adjustProduct.stock + Number.parseInt(adjustQuantity || "0")
                        : Math.max(0, adjustProduct.stock - Number.parseInt(adjustQuantity || "0"))}
                    </span>
                  </p>
                </div>
              )}
            </div>

            <div className={styles.modalFooter}>
              <button className={styles.cancelButton} onClick={() => setAdjustProduct(null)} disabled={submittingAdjust}>
                Cancelar
              </button>
              <button
                className={styles.submitButton}
                onClick={handleAdjustStock}
                disabled={!adjustQuantity || Number.parseInt(adjustQuantity) <= 0 || submittingAdjust}
              >
                {submittingAdjust ? "Guardando..." : adjustType === "add" ? "Registrar entrada" : "Registrar salida"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
