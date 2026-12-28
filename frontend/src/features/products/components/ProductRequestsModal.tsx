"use client"

import type React from "react"
import { useCallback, useEffect, useState } from "react"
import {
  Check,
  ClipboardList,
  Loader2,
  PackagePlus,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  X,
} from "@/src/shared/components/icons"
import { toast } from "sonner"
import { useAuthStore } from "@/src/features/auth/store/auth.store"
import { API_BASE_URL } from "@/src/shared/config/api"
import { Pagination } from "@/src/shared/components/Pagination"
import styles from "./ProductRequestsModal.module.css"

export type ProductRequestStatus = "PENDING" | "PURCHASED" | "DISMISSED"

export interface ProductRequestRecord {
  id: string
  name: string
  notes: string | null
  requestCount: number
  status: ProductRequestStatus
  lastRequestedAt: string
  createdAt: string
  createdByUser?: { id: string; name: string } | null
}

interface ProductRequestsResponse {
  items: ProductRequestRecord[]
  total: number
  page: number
  limit: number
  counts: {
    pending: number
    purchased: number
    dismissed: number
  }
}

interface ProductRequestsModalProps {
  open: boolean
  onClose: () => void
  onCountsChange?: (pendingCount: number) => void
  onCreateProductFromRequest: (request: ProductRequestRecord) => void
}

const LIMIT = 15

const STATUS_LABELS: Record<ProductRequestStatus, string> = {
  PENDING: "Pendiente",
  PURCHASED: "Comprado",
  DISMISSED: "Descartado",
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString("es-PY", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  })
}

export function ProductRequestsModal({
  open,
  onClose,
  onCountsChange,
  onCreateProductFromRequest,
}: ProductRequestsModalProps) {
  const { accessToken, user } = useAuthStore()
  const isAdmin = user?.role !== "CASHIER"

  const [items, setItems] = useState<ProductRequestRecord[]>([])
  const [counts, setCounts] = useState({ pending: 0, purchased: 0, dismissed: 0 })
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [statusFilter, setStatusFilter] = useState<"ALL" | ProductRequestStatus>("PENDING")
  const [search, setSearch] = useState("")
  const [debouncedSearch, setDebouncedSearch] = useState("")
  const [loading, setLoading] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)

  const [newName, setNewName] = useState("")
  const [newNotes, setNewNotes] = useState("")
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search.trim())
      setPage(1)
    }, 250)
    return () => window.clearTimeout(timer)
  }, [search])

  const fetchRequests = useCallback(
    async (signal?: AbortSignal) => {
      if (!accessToken || !open) return
      setLoading(true)
      try {
        const params = new URLSearchParams({
          page: String(page),
          limit: String(LIMIT),
          status: statusFilter,
        })
        if (debouncedSearch) params.set("search", debouncedSearch)

        const res = await fetch(`${API_BASE_URL}/product-requests?${params}`, {
          headers: { Authorization: `Bearer ${accessToken}` },
          signal,
        })
        if (!res.ok) throw new Error("No se pudieron cargar los productos solicitados")
        const data = (await res.json()) as ProductRequestsResponse
        if (!signal?.aborted) {
          setItems(data.items ?? [])
          setTotal(data.total ?? 0)
          const nextCounts = data.counts ?? { pending: 0, purchased: 0, dismissed: 0 }
          setCounts(nextCounts)
          onCountsChange?.(nextCounts.pending)
        }
      } catch (err) {
        if (!signal?.aborted) {
          toast.error(err instanceof Error ? err.message : "Error al cargar solicitudes")
        }
      } finally {
        if (!signal?.aborted) setLoading(false)
      }
    },
    [accessToken, open, page, statusFilter, debouncedSearch, onCountsChange],
  )

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    void fetchRequests(controller.signal)
    return () => controller.abort()
  }, [open, fetchRequests])

  useEffect(() => {
    if (!open) return
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener("keydown", handler, true)
    return () => window.removeEventListener("keydown", handler, true)
  }, [open, onClose])

  if (!open) return null

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault()
    const cleanName = newName.trim()
    if (!cleanName || !accessToken) return

    setSubmitting(true)
    try {
      const res = await fetch(`${API_BASE_URL}/product-requests`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          name: cleanName,
          notes: newNotes.trim() || undefined,
        }),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error(body.message || "Error al anotar el producto")
      }
      const saved = (await res.json()) as ProductRequestRecord & { merged?: boolean }
      if (saved.merged) {
        toast.success(`Se sumó +1 a "${saved.name}" (pedido ${saved.requestCount} veces)`)
      } else {
        toast.success(`"${saved.name}" anotado en productos solicitados`)
      }
      setNewName("")
      setNewNotes("")
      if (statusFilter !== "PENDING" && statusFilter !== "ALL") {
        setStatusFilter("PENDING")
      }
      setPage(1)
      await fetchRequests()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Error al anotar el producto")
    } finally {
      setSubmitting(false)
    }
  }

  const handleIncrement = async (item: ProductRequestRecord) => {
    if (!accessToken) return
    setBusyId(item.id)
    try {
      const res = await fetch(`${API_BASE_URL}/product-requests/${item.id}/increment`, {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}` },
      })
      if (!res.ok) throw new Error("No se pudo sumar el pedido")
      toast.success(`+1 a "${item.name}"`)
      await fetchRequests()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Error al actualizar")
    } finally {
      setBusyId(null)
    }
  }

  const handleStatusChange = async (item: ProductRequestRecord, nextStatus: ProductRequestStatus) => {
    if (!accessToken) return
    setBusyId(item.id)
    try {
      const res = await fetch(`${API_BASE_URL}/product-requests/${item.id}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ status: nextStatus }),
      })
      if (!res.ok) throw new Error("No se pudo actualizar el estado")
      toast.success(`Marcado como ${STATUS_LABELS[nextStatus].toLowerCase()}`)
      await fetchRequests()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Error al actualizar estado")
    } finally {
      setBusyId(null)
    }
  }

  const handleDelete = async (item: ProductRequestRecord) => {
    if (!accessToken) return
    setBusyId(item.id)
    try {
      const res = await fetch(`${API_BASE_URL}/product-requests/${item.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${accessToken}` },
      })
      if (!res.ok) throw new Error("No se pudo eliminar la solicitud")
      toast.success(`"${item.name}" eliminado`)
      await fetchRequests()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Error al eliminar")
    } finally {
      setBusyId(null)
    }
  }

  const totalCount = counts.pending + counts.purchased + counts.dismissed
  const totalPages = Math.max(1, Math.ceil(total / LIMIT))

  return (
    <div className={styles.overlay} onClick={onClose} role="dialog" aria-modal="true" aria-label="Productos solicitados">
      <div data-pos-modal className={styles.modal} onClick={(e) => e.stopPropagation()}>
        <header className={styles.header}>
          <div className={styles.headerLeft}>
            <div className={styles.iconWrap}>
              <ClipboardList size={18} />
            </div>
            <div>
              <h2 className={styles.title}>Productos solicitados / faltantes</h2>
              <p className={styles.subtitle}>
                Anotá lo que preguntan los clientes y priorizá qué conviene traer. Si repetís un nombre pendiente, suma +1 automáticamente.
              </p>
            </div>
          </div>
          <button type="button" className={styles.closeBtn} onClick={onClose} aria-label="Cerrar">
            <X size={18} />
          </button>
        </header>

        <form className={styles.addForm} onSubmit={handleAdd}>
          <input
            type="text"
            className={styles.nameInput}
            placeholder="Producto preguntado (ej: Aceite 20W50 1L)"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            maxLength={160}
            required
          />
          <input
            type="text"
            className={styles.noteInput}
            placeholder="Nota opcional (marca, medida, cliente...)"
            value={newNotes}
            onChange={(e) => setNewNotes(e.target.value)}
            maxLength={500}
          />
          <button type="submit" className={styles.addBtn} disabled={submitting || !newName.trim()}>
            {submitting ? <Loader2 size={15} className={styles.spinner} /> : <Plus size={15} />}
            Anotar
          </button>
        </form>

        <div className={styles.toolbar}>
          <div className={styles.tabs} role="tablist">
            {(
              [
                { key: "PENDING", label: "Pendientes", count: counts.pending },
                { key: "PURCHASED", label: "Comprados", count: counts.purchased },
                { key: "DISMISSED", label: "Descartados", count: counts.dismissed },
                { key: "ALL", label: "Todos", count: totalCount },
              ] as const
            ).map((tab) => (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={statusFilter === tab.key}
                className={`${styles.tab} ${statusFilter === tab.key ? styles.tabActive : ""}`}
                onClick={() => {
                  setStatusFilter(tab.key)
                  setPage(1)
                }}
              >
                {tab.label} <span className={styles.tabCount}>{tab.count}</span>
              </button>
            ))}
          </div>

          <div className={styles.searchWrap}>
            <Search size={14} className={styles.searchIcon} />
            <input
              type="text"
              className={styles.searchInput}
              placeholder="Filtrar lista…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>

        <div className={styles.listWrap}>
          {loading && items.length === 0 ? (
            <div className={styles.emptyState}>
              <Loader2 size={24} className={styles.spinner} />
              <span>Cargando solicitudes…</span>
            </div>
          ) : items.length === 0 ? (
            <div className={styles.emptyState}>
              <ClipboardList size={30} className={styles.emptyIcon} />
              <span>No hay productos solicitados en esta vista.</span>
            </div>
          ) : (
            <ul className={styles.list}>
              {items.map((item) => {
                const isBusy = busyId === item.id
                return (
                  <li key={item.id} className={styles.row}>
                    <div className={styles.countBadge} title={`Pedido ${item.requestCount} veces`}>
                      {item.requestCount}×
                    </div>

                    <div className={styles.itemInfo}>
                      <div className={styles.itemTitleRow}>
                        <span className={styles.itemName}>{item.name}</span>
                        <span className={`${styles.statusBadge} ${styles[`status_${item.status}`]}`}>
                          {STATUS_LABELS[item.status]}
                        </span>
                      </div>
                      {item.notes && <p className={styles.itemNotes}>{item.notes}</p>}
                      <span className={styles.itemMeta}>
                        Último pedido: {formatDate(item.lastRequestedAt)}
                        {item.createdByUser?.name ? ` · Anotó: ${item.createdByUser.name}` : ""}
                      </span>
                    </div>

                    <div className={styles.rowActions}>
                      {item.status === "PENDING" && (
                        <>
                          <button
                            type="button"
                            className={styles.actionBtn}
                            onClick={() => void handleIncrement(item)}
                            disabled={isBusy}
                            title="Sumar +1 pedido"
                          >
                            +1
                          </button>
                          <button
                            type="button"
                            className={`${styles.actionBtn} ${styles.actionBtnPrimary}`}
                            onClick={() => onCreateProductFromRequest(item)}
                            disabled={isBusy}
                            title="Crear producto con este nombre"
                          >
                            <PackagePlus size={14} /> Crear
                          </button>
                          <button
                            type="button"
                            className={`${styles.iconBtn} ${styles.iconBtnSuccess}`}
                            onClick={() => void handleStatusChange(item, "PURCHASED")}
                            disabled={isBusy}
                            title="Marcar como comprado"
                          >
                            <Check size={14} />
                          </button>
                          <button
                            type="button"
                            className={styles.iconBtn}
                            onClick={() => void handleStatusChange(item, "DISMISSED")}
                            disabled={isBusy}
                            title="Descartar"
                          >
                            <X size={14} />
                          </button>
                        </>
                      )}
                      {item.status !== "PENDING" && (
                        <button
                          type="button"
                          className={styles.actionBtn}
                          onClick={() => void handleStatusChange(item, "PENDING")}
                          disabled={isBusy}
                          title="Volver a pendiente"
                        >
                          <RotateCcw size={13} /> Reabrir
                        </button>
                      )}
                      {isAdmin && (
                        <button
                          type="button"
                          className={`${styles.iconBtn} ${styles.iconBtnDanger}`}
                          onClick={() => void handleDelete(item)}
                          disabled={isBusy}
                          title="Eliminar solicitud"
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </div>

        <Pagination
          page={page}
          totalPages={totalPages}
          totalItems={total}
          pageSize={LIMIT}
          itemLabel="solicitudes"
          compact
          loading={loading}
          disabled={loading}
          onPageChange={setPage}
        />
      </div>
    </div>
  )
}
