"use client"

import type React from "react"
import { useState } from "react"
import {
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Loader2,
} from "@/src/shared/components/icons"
import { parsePageJump } from "./pagination.utils"
import styles from "./Pagination.module.css"

export interface PaginationProps {
  page: number
  totalPages: number
  onPageChange: (page: number) => void
  totalItems?: number
  pageSize?: number
  itemLabel?: string
  disabled?: boolean
  loading?: boolean
  compact?: boolean
  showPageJump?: boolean
  alwaysShow?: boolean
  className?: string
  summaryText?: React.ReactNode
  ariaLabel?: string
}

export function Pagination({
  page,
  totalPages,
  onPageChange,
  totalItems,
  pageSize,
  itemLabel,
  disabled = false,
  loading = false,
  compact = false,
  showPageJump,
  alwaysShow = false,
  className,
  summaryText,
  ariaLabel = "Paginación",
}: PaginationProps) {
  const [jumpValue, setJumpValue] = useState("")

  const safeTotalPages = Math.max(0, Math.floor(totalPages))
  const safePage = safeTotalPages > 0 ? Math.min(safeTotalPages, Math.max(1, Math.floor(page))) : 1
  const canJump = (showPageJump ?? safeTotalPages > 2) && safeTotalPages > 2
  const formattedTotalPages = Math.max(1, safeTotalPages).toLocaleString("es-PY")
  const indicatorMinWidthCh = Math.max(13, formattedTotalPages.length * 2 + 11)

  if (!alwaysShow && safeTotalPages <= 1) return null
  if (alwaysShow && totalItems === 0 && safeTotalPages === 0) return null

  const goTo = (nextPage: number) => {
    if (disabled || safeTotalPages < 1) return
    const clamped = Math.min(safeTotalPages, Math.max(1, nextPage))
    if (clamped !== safePage) onPageChange(clamped)
  }

  const commitJump = () => {
    const target = parsePageJump(jumpValue, safeTotalPages)
    if (target !== null) {
      goTo(target)
    }
    setJumpValue("")
  }

  const hasRangeSummary =
    typeof totalItems === "number" &&
    typeof pageSize === "number" &&
    pageSize > 0

  const rangeStart = hasRangeSummary && totalItems! > 0 ? (safePage - 1) * pageSize! + 1 : 0
  const rangeEnd = hasRangeSummary ? Math.min(safePage * pageSize!, totalItems!) : 0

  const defaultSummary = hasRangeSummary ? (
    <>
      Mostrando{" "}
      <strong>
        {rangeStart.toLocaleString("es-PY")}–{rangeEnd.toLocaleString("es-PY")}
      </strong>{" "}
      de <strong>{totalItems!.toLocaleString("es-PY")}</strong>
      {itemLabel ? ` ${itemLabel}` : ""}
    </>
  ) : (
    <>
      Página <strong>{safePage.toLocaleString("es-PY")}</strong> de{" "}
      <strong>{Math.max(1, safeTotalPages).toLocaleString("es-PY")}</strong>
    </>
  )

  const atStart = safePage <= 1 || disabled
  const atEnd = safePage >= safeTotalPages || safeTotalPages <= 1 || disabled

  return (
    <nav
      className={[
        styles.pagination,
        compact ? styles.compact : "",
        className ?? "",
      ]
        .filter(Boolean)
        .join(" ")}
      aria-label={ariaLabel}
    >
      <span className={styles.summary} role="status" aria-live="polite">
        {loading && (
          <Loader2 size={14} className={styles.spinner} aria-hidden="true" />
        )}
        <span>{summaryText ?? defaultSummary}</span>
      </span>

      <div className={styles.actions}>
        <div className={styles.controls}>
          <button
            type="button"
            className={styles.pageBtn}
            onClick={() => goTo(1)}
            disabled={atStart}
            aria-label="Primera página"
            title="Primera página"
          >
            <ChevronsLeft size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={styles.pageBtn}
            onClick={() => goTo(safePage - 1)}
            disabled={atStart}
            aria-label="Página anterior"
            title="Página anterior"
          >
            <ChevronLeft size={15} aria-hidden="true" />
          </button>

          <span
            className={styles.pageIndicator}
            style={{ minWidth: `${indicatorMinWidthCh}ch` }}
            aria-current="page"
          >
            Página <strong>{safePage.toLocaleString("es-PY")}</strong> de{" "}
            <strong>{formattedTotalPages}</strong>
          </span>

          <button
            type="button"
            className={styles.pageBtn}
            onClick={() => goTo(safePage + 1)}
            disabled={atEnd}
            aria-label="Página siguiente"
            title="Página siguiente"
          >
            <ChevronRight size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={styles.pageBtn}
            onClick={() => goTo(safeTotalPages)}
            disabled={atEnd}
            aria-label="Última página"
            title="Última página"
          >
            <ChevronsRight size={15} aria-hidden="true" />
          </button>
        </div>

        {canJump && (
          <div className={styles.jumpForm} role="group" aria-label="Ir a página">
            <span className={styles.jumpLabel}>Ir a</span>
            <input
              type="text"
              inputMode="numeric"
              className={styles.jumpInput}
              value={jumpValue}
              onChange={(e) => setJumpValue(e.target.value.replace(/\D/g, ""))}
              onKeyDown={(e) => {
                // Prevent host forms/modals from submitting or stealing keys while typing a page number.
                e.stopPropagation()
                if (e.key === "Enter") {
                  e.preventDefault()
                  commitJump()
                }
              }}
              placeholder={String(safePage)}
              aria-label="Ir a la página"
              disabled={disabled}
              autoComplete="off"
            />
            <button
              type="button"
              className={styles.jumpBtn}
              onClick={commitJump}
              disabled={disabled || !jumpValue}
            >
              Ir
            </button>
          </div>
        )}
      </div>
    </nav>
  )
}
