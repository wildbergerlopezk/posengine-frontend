"use client"

import { useEffect, useRef } from "react"
import type React from "react"
import styles from "./DataTable.module.css"

export interface DataTableCardProps {
  children: React.ReactNode
  footer?: React.ReactNode
  loading?: boolean
  scrollResetKey?: string | number
  className?: string
  viewportClassName?: string
  ariaLabel?: string
}

export function DataTableCard({
  children,
  footer,
  loading = false,
  scrollResetKey,
  className,
  viewportClassName,
  ariaLabel,
}: DataTableCardProps) {
  const viewportRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (scrollResetKey !== undefined) {
      viewportRef.current?.scrollTo({ top: 0 })
    }
  }, [scrollResetKey])

  return (
    <section
      className={className ? `${styles.tableCard} ${className}` : styles.tableCard}
      aria-label={ariaLabel}
    >
      <div
        ref={viewportRef}
        className={viewportClassName ? `${styles.viewport} ${viewportClassName}` : styles.viewport}
        aria-busy={loading}
      >
        {children}
      </div>
      {footer}
    </section>
  )
}
