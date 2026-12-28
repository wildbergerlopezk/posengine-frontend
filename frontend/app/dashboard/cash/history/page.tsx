"use client"

import { useEffect, useMemo, useState } from "react"
import Link from "next/link"
import {
  ArrowLeft,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Lock,
  Unlock,
  AlertCircle,
} from "@/src/shared/components/icons"
import { Header } from "@/src/shared/components/Header"
import { DataTableCard, dataTableStyles } from "@/src/shared/components/DataTable"
import { formatCurrency } from "@/src/shared/hooks/useFormatCurrency"
import { useCashHistory } from "@/src/features/cash-session/hooks/useCashHistory"

const MONTHS_ES = [
  "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
  "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre",
]

function formatDateTime(value?: string | null) {
  if (!value) return "—"
  return new Date(value).toLocaleString("es-PY", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  })
}

export default function CashHistoryPage() {
  const today = useMemo(() => new Date(), [])
  const [year, setYear] = useState(today.getFullYear())
  const [month, setMonth] = useState(today.getMonth()) // 0-indexed
  const { sessions, loading, error, fetchHistory } = useCashHistory()

  useEffect(() => {
    void fetchHistory(year, month + 1)
  }, [year, month, fetchHistory])

  const isCurrentMonth = year === today.getFullYear() && month === today.getMonth()

  const prevMonth = () => {
    if (month === 0) {
      setMonth(11)
      setYear((y) => y - 1)
    } else {
      setMonth((m) => m - 1)
    }
  }

  const nextMonth = () => {
    if (isCurrentMonth) return
    if (month === 11) {
      setMonth(0)
      setYear((y) => y + 1)
    } else {
      setMonth((m) => m + 1)
    }
  }

  const summary = useMemo(() => {
    return sessions.reduce(
      (acc, session) => {
        acc.totalSales += Number(session.totalSales ?? 0)
        acc.totalPurchases += Number(session.totalPurchases ?? 0)
        if (session.status === "CLOSED") acc.closedCount += 1
        else acc.openCount += 1
        return acc
      },
      { totalSales: 0, totalPurchases: 0, closedCount: 0, openCount: 0 },
    )
  }, [sessions])

  return (
    <div className={dataTableStyles.page} style={{ background: "var(--color-background)" }}>
      <Header title="Historial de Caja" />

      <div className={dataTableStyles.container}>
        <div style={{ display: "flex", flex: "0 0 auto", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "0.75rem" }}>
          <Link
            href="/dashboard/cash"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "0.4rem",
              padding: "0.5rem 0.875rem",
              borderRadius: "0.5rem",
              border: "1px solid var(--color-border)",
              background: "var(--color-card)",
              color: "var(--color-foreground)",
              fontSize: "0.875rem",
              fontWeight: 500,
              textDecoration: "none",
            }}
          >
            <ArrowLeft size={16} /> Volver a Caja
          </Link>

          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "0.5rem",
              padding: "0.35rem 0.5rem",
              borderRadius: "0.625rem",
              border: "1px solid var(--color-border)",
              background: "var(--color-card)",
            }}
          >
            <button
              type="button"
              onClick={prevMonth}
              aria-label="Mes anterior"
              style={{ border: "none", background: "transparent", color: "var(--color-foreground)", cursor: "pointer", padding: "0.25rem", display: "flex" }}
            >
              <ChevronLeft size={18} />
            </button>
            <span style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem", minWidth: 150, justifyContent: "center", fontWeight: 600, fontSize: "0.9rem" }}>
              <Calendar size={15} style={{ color: "var(--color-primary)" }} />
              {MONTHS_ES[month]} {year}
            </span>
            <button
              type="button"
              onClick={nextMonth}
              disabled={isCurrentMonth}
              aria-label="Mes siguiente"
              style={{
                border: "none",
                background: "transparent",
                color: "var(--color-foreground)",
                cursor: isCurrentMonth ? "not-allowed" : "pointer",
                opacity: isCurrentMonth ? 0.35 : 1,
                padding: "0.25rem",
                display: "flex",
              }}
            >
              <ChevronRight size={18} />
            </button>
          </div>
        </div>

        <div style={{ display: "grid", flex: "0 0 auto", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "0.75rem" }}>
          <div style={{ padding: "1rem", borderRadius: "0.75rem", border: "1px solid var(--color-border)", background: "var(--color-card)" }}>
            <div style={{ fontSize: "0.75rem", color: "var(--color-muted-foreground)", textTransform: "uppercase", fontWeight: 600 }}>Sesiones del mes</div>
            <div style={{ fontSize: "1.4rem", fontWeight: 700, marginTop: "0.25rem" }}>
              {sessions.length} <span style={{ fontSize: "0.8rem", fontWeight: 500, color: "var(--color-muted-foreground)" }}>({summary.closedCount} cerradas · {summary.openCount} abiertas)</span>
            </div>
          </div>
          <div style={{ padding: "1rem", borderRadius: "0.75rem", border: "1px solid var(--color-border)", background: "var(--color-card)" }}>
            <div style={{ fontSize: "0.75rem", color: "var(--color-muted-foreground)", textTransform: "uppercase", fontWeight: 600 }}>Ventas acumuladas</div>
            <div style={{ fontSize: "1.4rem", fontWeight: 700, marginTop: "0.25rem", color: "#16a34a" }}>{formatCurrency(summary.totalSales)}</div>
          </div>
          <div style={{ padding: "1rem", borderRadius: "0.75rem", border: "1px solid var(--color-border)", background: "var(--color-card)" }}>
            <div style={{ fontSize: "0.75rem", color: "var(--color-muted-foreground)", textTransform: "uppercase", fontWeight: 600 }}>Compras acumuladas</div>
            <div style={{ fontSize: "1.4rem", fontWeight: 700, marginTop: "0.25rem", color: "#dc2626" }}>{formatCurrency(summary.totalPurchases)}</div>
          </div>
        </div>

        {error && (
          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", padding: "0.75rem 1rem", borderRadius: "0.625rem", border: "1px solid rgba(239,68,68,0.4)", background: "rgba(239,68,68,0.08)", color: "#dc2626", fontSize: "0.875rem" }}>
            <AlertCircle size={16} />
            {error}
          </div>
        )}

        <DataTableCard
          loading={loading}
          scrollResetKey={`${year}-${month}`}
          ariaLabel="Historial de caja"
        >
          <table className={`${dataTableStyles.table} ${dataTableStyles.densityCompact}`} style={{ minWidth: 880 }}>
            <thead>
              <tr>
                <th className={dataTableStyles.th} style={{ width: "11%" }}>Estado</th>
                <th className={dataTableStyles.th} style={{ width: "15%" }}>Apertura</th>
                <th className={dataTableStyles.th} style={{ width: "15%" }}>Cierre</th>
                <th className={`${dataTableStyles.th} ${dataTableStyles.thRight}`} style={{ width: "10%" }}>Inicial</th>
                <th className={`${dataTableStyles.th} ${dataTableStyles.thRight}`} style={{ width: "10%" }}>Ventas</th>
                <th className={`${dataTableStyles.th} ${dataTableStyles.thRight}`} style={{ width: "10%" }}>Compras</th>
                <th className={`${dataTableStyles.th} ${dataTableStyles.thRight}`} style={{ width: "10%" }}>Esperado</th>
                <th className={`${dataTableStyles.th} ${dataTableStyles.thRight}`} style={{ width: "10%" }}>Contado</th>
                <th className={`${dataTableStyles.th} ${dataTableStyles.thRight}`} style={{ width: "9%" }}>Diferencia</th>
              </tr>
            </thead>
            <tbody
              className={loading && sessions.length > 0 ? dataTableStyles.tbodyLoading : undefined}
              aria-busy={loading}
            >
              {loading && sessions.length === 0 ? (
                <tr>
                  <td colSpan={9}>
                    <div className={dataTableStyles.emptyState}>
                      <Loader2 size={24} className={dataTableStyles.spinner} />
                      <span>Cargando historial de caja…</span>
                    </div>
                  </td>
                </tr>
              ) : sessions.length === 0 ? (
                <tr>
                  <td colSpan={9}>
                    <div className={dataTableStyles.emptyState}>
                      No hay sesiones de caja registradas en {MONTHS_ES[month]} {year}.
                    </div>
                  </td>
                </tr>
              ) : (
                sessions.map((session) => {
                  const diff = session.difference !== undefined && session.difference !== null
                    ? Number(session.difference)
                    : null
                  const diffColor =
                    diff === null
                      ? "var(--color-muted-foreground)"
                      : diff === 0
                        ? "#16a34a"
                        : diff > 0
                          ? "#2563eb"
                          : "#dc2626"

                  return (
                    <tr key={session.id} className={dataTableStyles.row}>
                      <td className={dataTableStyles.td}>
                        <span
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "0.3rem",
                            padding: "0.15rem 0.55rem",
                            borderRadius: "9999px",
                            fontSize: "0.75rem",
                            fontWeight: 600,
                            background: session.status === "OPEN" ? "rgba(16,185,129,0.12)" : "var(--color-muted)",
                            color: session.status === "OPEN" ? "#10b981" : "var(--color-muted-foreground)",
                          }}
                        >
                          {session.status === "OPEN" ? <Unlock size={12} /> : <Lock size={12} />}
                          {session.status === "OPEN" ? "Abierta" : "Cerrada"}
                        </span>
                      </td>
                      <td className={dataTableStyles.td} style={{ whiteSpace: "nowrap" }}>{formatDateTime(session.openedAt)}</td>
                      <td className={dataTableStyles.td} style={{ whiteSpace: "nowrap" }}>{formatDateTime(session.closedAt)}</td>
                      <td className={`${dataTableStyles.td} ${dataTableStyles.tdRight}`}>{formatCurrency(Number(session.openingAmount ?? 0))}</td>
                      <td className={`${dataTableStyles.td} ${dataTableStyles.tdRight}`} style={{ color: "#16a34a", fontWeight: 600 }}>{formatCurrency(Number(session.totalSales ?? 0))}</td>
                      <td className={`${dataTableStyles.td} ${dataTableStyles.tdRight}`} style={{ color: "#dc2626" }}>{formatCurrency(Number(session.totalPurchases ?? 0))}</td>
                      <td className={`${dataTableStyles.td} ${dataTableStyles.tdRight}`}>
                        {session.expectedAmount !== undefined && session.expectedAmount !== null
                          ? formatCurrency(Number(session.expectedAmount))
                          : "—"}
                      </td>
                      <td className={`${dataTableStyles.td} ${dataTableStyles.tdRight}`}>
                        {session.closingAmount !== undefined && session.closingAmount !== null
                          ? formatCurrency(Number(session.closingAmount))
                          : "—"}
                      </td>
                      <td className={`${dataTableStyles.td} ${dataTableStyles.tdRight}`} style={{ fontWeight: 600, color: diffColor }}>
                        {diff === null ? "—" : `${diff > 0 ? "+" : ""}${formatCurrency(diff)}`}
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
