"use client"

import { useCallback } from "react"

export function formatCurrency(value: number, currency = "PYG") {
  const numericValue = Number(value) || 0
  if (currency === "PYG") {
    const rounded = Math.round(numericValue)
    return rounded < 0
      ? `-Gs. ${Math.abs(rounded).toLocaleString("es-PY")}`
      : `Gs. ${rounded.toLocaleString("es-PY")}`
  }

  return new Intl.NumberFormat("es-PY", {
    style: "currency",
    currency,
    minimumFractionDigits: 0,
  }).format(numericValue)
}

export function useFormatCurrency(currency = "PYG") {
  return useCallback(
    (value: number) => formatCurrency(value, currency),
    [currency],
  )
}
