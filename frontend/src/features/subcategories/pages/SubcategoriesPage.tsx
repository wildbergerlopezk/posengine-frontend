"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import Link from "next/link"
import { useSearchParams } from "next/navigation"
import {
  AlertCircle,
  Folder,
  FolderTree,
  Loader2,
  Pencil,
  Plus,
  Search,
  Trash2,
} from "@/src/shared/components/icons"
import { Header } from "@/src/shared/components/Header"
import { Pagination } from "@/src/shared/components/Pagination"
import { useAuthStore } from "@/src/features/auth/store/auth.store"
import { API_BASE_URL } from "@/src/shared/config/api"
import { fetchAllPaginated } from "@/src/shared/api/fetchAllPaginated"
import type { Category, Subcategory } from "@/src/shared/types"
import { SubcategoryFormModal } from "@/src/features/subcategories/components/SubcategoryFormModal"
import { DataTableCard, dataTableStyles } from "@/src/shared/components/DataTable"
import styles from "./SubcategoriesPage.module.css"

const PAGE_SIZE = 20

export function SubcategoriesPage() {
  const { accessToken } = useAuthStore()
  const searchParams = useSearchParams()
  const urlCategoryId = searchParams.get("categoryId") ?? ""

  const [subcategories, setSubcategories] = useState<Subcategory[]>([])
  const [parentCategories, setParentCategories] = useState<Category[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [search, setSearch] = useState("")
  const [debouncedSearch, setDebouncedSearch] = useState("")
  const [filterCategoryId, setFilterCategoryId] = useState(urlCategoryId)
  const [page, setPage] = useState(1)
  const [retryCount, setRetryCount] = useState(0)
  const [isDialogOpen, setIsDialogOpen] = useState(false)
  const [editingSubcategory, setEditingSubcategory] = useState<Subcategory | null>(null)

  const fetchData = useCallback(async (signal: AbortSignal) => {
    setLoading(true)
    setError(null)
    try {
      const [subcategoryItems, categoryItems] = await Promise.all([
        fetchAllPaginated<Subcategory>(`${API_BASE_URL}/subcategories`, accessToken ?? "", signal),
        fetchAllPaginated<Category>(`${API_BASE_URL}/categories`, accessToken ?? "", signal),
      ])
      if (signal.aborted) return
      setSubcategories(subcategoryItems)
      setParentCategories(categoryItems)
    } catch (caught) {
      if (!signal.aborted) setError(caught instanceof Error ? caught.message : "Error al cargar datos")
    } finally {
      if (!signal.aborted) setLoading(false)
    }
  }, [accessToken])

  useEffect(() => {
    const controller = new AbortController()
    void fetchData(controller.signal)
    return () => controller.abort()
  }, [fetchData, retryCount])

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search.trim().toLocaleLowerCase()), 250)
    return () => window.clearTimeout(timer)
  }, [search])

  useEffect(() => {
    setFilterCategoryId(urlCategoryId)
    setPage(1)
  }, [urlCategoryId])

  const filteredSubcategories = useMemo(() => {
    return subcategories.filter((subcategory) => {
      const matchesCategory = !filterCategoryId || subcategory.categoryId === filterCategoryId
      const matchesSearch = !debouncedSearch || subcategory.name.toLocaleLowerCase().includes(debouncedSearch)
      return matchesCategory && matchesSearch
    })
  }, [subcategories, filterCategoryId, debouncedSearch])

  const totalPages = Math.max(1, Math.ceil(filteredSubcategories.length / PAGE_SIZE))
  const visibleSubcategories = filteredSubcategories.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)

  useEffect(() => {
    setPage((current) => Math.min(current, totalPages))
  }, [totalPages])

  const handleDelete = async (subcategory: Subcategory) => {
    setDeleteError(null)
    try {
      const response = await fetch(`${API_BASE_URL}/subcategories/${subcategory.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${accessToken}` },
      })
      if (!response.ok) {
        const body = await response.json().catch(() => ({}))
        throw new Error(body.message ?? "Error al eliminar subcategoría")
      }
      setSubcategories((current) => current.filter((item) => item.id !== subcategory.id))
    } catch (caught) {
      setDeleteError(caught instanceof Error ? caught.message : "Error al eliminar subcategoría")
    }
  }

  const handleSaved = (saved: Subcategory) => {
    setSubcategories((current) => {
      const withoutSaved = current.filter((item) => item.id !== saved.id)
      return [...withoutSaved, saved].sort((left, right) => left.name.localeCompare(right.name))
    })
    setIsDialogOpen(false)
    setEditingSubcategory(null)
    setDeleteError(null)
  }

  const openCreate = () => {
    setEditingSubcategory(null)
    setIsDialogOpen(true)
  }

  const openEdit = (subcategory: Subcategory) => {
    setEditingSubcategory(subcategory)
    setIsDialogOpen(true)
  }

  const closeDialog = () => {
    setIsDialogOpen(false)
    setEditingSubcategory(null)
  }

  return (
    <div className={dataTableStyles.page}>
      <Header title="Subcategorías" />

      <main className={dataTableStyles.container}>
        <div className={dataTableStyles.filterBar}>
          <div className={styles.searchWrapper}>
            <Search size={16} className={styles.searchIcon} />
            <input
              className={styles.searchInput}
              value={search}
              onChange={(event) => { setSearch(event.target.value); setPage(1) }}
              placeholder="Buscar subcategoría…"
              aria-label="Buscar subcategorías"
            />
          </div>

          <div className={dataTableStyles.filterBarEnd}>
            <div className={styles.filterGroup}>
              <Folder size={16} className={styles.filterIcon} />
              <select
                className={styles.filterSelect}
                value={filterCategoryId}
                onChange={(event) => { setFilterCategoryId(event.target.value); setPage(1) }}
                aria-label="Filtrar por categoría"
              >
                <option value="">Todas las categorías</option>
                {parentCategories.map((category) => (
                  <option key={category.id} value={category.id}>{category.name}</option>
                ))}
              </select>
            </div>
            <button type="button" className={styles.newButton} onClick={openCreate}>
              <Plus size={16} /> Nueva subcategoría
            </button>
          </div>
        </div>

        {deleteError && (
          <div className={styles.errorBanner} role="alert">
            <AlertCircle size={16} />
            <span>{deleteError}</span>
            <button type="button" className={styles.errorDismiss} aria-label="Cerrar aviso" onClick={() => setDeleteError(null)}>×</button>
          </div>
        )}

        {error && (
          <div className={styles.errorBanner} role="alert">
            <AlertCircle size={16} />
            <span>{error}</span>
            <button type="button" className={styles.retryButton} onClick={() => setRetryCount((current) => current + 1)}>Reintentar</button>
          </div>
        )}

        <DataTableCard
          loading={loading}
          scrollResetKey={page}
          ariaLabel="Listado de subcategorías"
          footer={
            !error && filteredSubcategories.length > 0 ? (
              <Pagination
                className={dataTableStyles.fixedRegion}
                page={page}
                totalPages={totalPages}
                totalItems={filteredSubcategories.length}
                pageSize={PAGE_SIZE}
                itemLabel="subcategorías"
                loading={loading}
                disabled={loading}
                alwaysShow
                onPageChange={setPage}
              />
            ) : undefined
          }
        >
          <table className={`${dataTableStyles.table} ${dataTableStyles.densityCompact} ${styles.table}`}>
            <thead>
              <tr>
                <th className={`${dataTableStyles.th} ${styles.subcategoryColumn}`} scope="col">Subcategoría</th>
                <th className={`${dataTableStyles.th} ${styles.categoryColumn}`} scope="col">Categoría</th>
                <th className={`${dataTableStyles.th} ${dataTableStyles.thCenter} ${styles.actionsColumn}`} scope="col">Acciones</th>
              </tr>
            </thead>
            <tbody
              className={loading && visibleSubcategories.length > 0 ? dataTableStyles.tbodyLoading : undefined}
              aria-busy={loading}
            >
              {loading && visibleSubcategories.length === 0 ? (
                <tr>
                  <td colSpan={3}>
                    <div className={dataTableStyles.emptyState} role="status">
                      <Loader2 size={24} className={dataTableStyles.spinner} />
                      <span>Cargando subcategorías…</span>
                    </div>
                  </td>
                </tr>
              ) : visibleSubcategories.length > 0 ? visibleSubcategories.map((subcategory) => (
                <tr className={dataTableStyles.row} key={subcategory.id}>
                  <td className={`${dataTableStyles.td} ${styles.subcategoryCell}`}>
                    <div className={styles.subcategoryName} title={subcategory.name}>
                      <FolderTree size={15} />
                      <span>{subcategory.name}</span>
                    </div>
                  </td>
                  <td className={`${dataTableStyles.td} ${styles.categoryCell}`}>
                    <Link className={styles.categoryLink} href="/dashboard/categories" title="Ver categorías">
                      <Folder size={15} />
                      <span>{subcategory.category?.name ?? parentCategories.find((item) => item.id === subcategory.categoryId)?.name ?? "Categoría"}</span>
                    </Link>
                  </td>
                  <td className={`${dataTableStyles.td} ${styles.actionsCell}`}>
                    <div className={styles.rowActions}>
                      <button type="button" className={styles.iconButton} aria-label={`Editar ${subcategory.name}`} title="Editar" onClick={() => openEdit(subcategory)}>
                        <Pencil size={15} />
                      </button>
                      <button type="button" className={`${styles.iconButton} ${styles.iconButtonDestructive}`} aria-label={`Eliminar ${subcategory.name}`} title="Eliminar" onClick={() => void handleDelete(subcategory)}>
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </td>
                </tr>
              )) : (
                <tr>
                  <td className={dataTableStyles.adminTableEmpty} colSpan={3}>
                    {subcategories.length === 0
                      ? "No hay subcategorías. Crea la primera para organizar tus productos."
                      : "No hay subcategorías que coincidan con los filtros."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </DataTableCard>
      </main>

      {isDialogOpen && accessToken && (
        <SubcategoryFormModal
          accessToken={accessToken}
          categories={parentCategories}
          initialCategoryId={filterCategoryId}
          subcategory={editingSubcategory}
          onClose={closeDialog}
          onSaved={handleSaved}
        />
      )}
    </div>
  )
}
