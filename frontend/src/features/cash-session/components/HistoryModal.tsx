import { useState, useEffect, useRef, useMemo } from 'react'
import { X, ChevronLeft, ChevronRight, Loader2, AlertTriangle } from '@/src/shared/components/icons'
import { useCashHistory, type CashSessionReport } from '../hooks/useCashHistory'
import type { CashSession } from '../hooks/useCashSession'
import styles from './HistoryModal.module.css'

interface Props {
  open: boolean
  loading?: boolean
  onClose: () => void
}

const DAYS_ES = ['Lu', 'Ma', 'Mi', 'Ju', 'Vi', 'Sá', 'Do']
const MONTHS_ES = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
]

function formatGs(val?: number | null) {
  return `Gs. ${Number(val ?? 0).toLocaleString('es-PY')}`
}

function formatTime(dateStr?: string | null) {
  if (!dateStr) return '—'
  return new Date(dateStr).toLocaleTimeString('es-PY', { hour: '2-digit', minute: '2-digit' })
}

function BreakdownRow({
  label,
  value,
  sign = '',
  tone,
}: {
  label: string
  value: number
  sign?: string
  tone?: 'positive' | 'negative'
}) {
  const isZero = value === 0
  return (
    <div className={`${styles.breakdownRow} ${isZero ? styles.zero : ''}`}>
      <span>{label}</span>
      <span className={!isZero && tone ? styles[tone] : ''}>
        {isZero ? '' : sign}{formatGs(value)}
      </span>
    </div>
  )
}

export function HistoryModal({ open, onClose }: Props) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const reportCacheRef = useRef(new Map<string, CashSessionReport>())
  const today = new Date()
  const [year, setYear] = useState(today.getFullYear())
  const [month, setMonth] = useState(today.getMonth())
  const [selectedDay, setSelectedDay] = useState<number | null>(null)
  const [sessionIndex, setSessionIndex] = useState(0)
  const [activeReport, setActiveReport] = useState<CashSessionReport | null>(null)
  const [reportLoading, setReportLoading] = useState(false)
  const [reportError, setReportError] = useState<string | null>(null)
  const { sessions, loading, error, fetchHistory, fetchSessionReport } = useCashHistory()

  useEffect(() => {
    if (open) fetchHistory(year, month + 1)
  }, [open, year, month, fetchHistory])

  useEffect(() => {
    if (!open) {
      setSelectedDay(null)
      setSessionIndex(0)
      setActiveReport(null)
      setReportError(null)
      setReportLoading(false)
      reportCacheRef.current.clear()
      return
    }
    dialogRef.current?.focus()
    const handler = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', handler, true)
    return () => window.removeEventListener('keydown', handler, true)
  }, [open, onClose])

  const sessionsByDay = useMemo(() => {
    const map = new Map<number, CashSession[]>()
    if (loading) return map
    const sorted = [...sessions].sort(
      (a, b) => new Date(a.openedAt).getTime() - new Date(b.openedAt).getTime()
    )
    sorted.forEach((session) => {
      const day = new Date(session.openedAt).getDate()
      map.set(day, [...(map.get(day) ?? []), session])
    })
    return map
  }, [sessions, loading])

  // Sin elegir nada, muestra el último día con sesiones
  const activeDay = selectedDay ?? (sessionsByDay.size ? Math.max(...sessionsByDay.keys()) : null)
  const daySessions = activeDay === null ? [] : sessionsByDay.get(activeDay) ?? []
  const session = daySessions[sessionIndex] ?? daySessions[0]
  const activeSessionId = open ? session?.id ?? null : null

  useEffect(() => {
    if (!activeSessionId) {
      setActiveReport(null)
      setReportError(null)
      setReportLoading(false)
      return
    }

    const cached = reportCacheRef.current.get(activeSessionId)
    if (cached) {
      setActiveReport(cached)
      setReportError(null)
      setReportLoading(false)
      return
    }

    const controller = new AbortController()
    setActiveReport(null)
    setReportError(null)
    setReportLoading(true)

    fetchSessionReport(activeSessionId, controller.signal)
      .then((report) => {
        if (controller.signal.aborted) return
        reportCacheRef.current.set(activeSessionId, report)
        setActiveReport(report)
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        setReportError(err instanceof Error ? err.message : 'Error al cargar el desglose')
      })
      .finally(() => {
        if (!controller.signal.aborted) setReportLoading(false)
      })

    return () => controller.abort()
  }, [activeSessionId, fetchSessionReport])

  if (!open) return null

  const expected = session ? session.expectedAmount ?? session.expectedCashAmount : null
  const startOffset = (new Date(year, month, 1).getDay() + 6) % 7
  // Siempre 6 semanas, para que el modal no cambie de alto entre meses
  const cells = Array.from({ length: 42 }, (_, i) => new Date(year, month, i - startOffset + 1))
  const isCurrentMonth = year === today.getFullYear() && month === today.getMonth()
  const years = Array.from({ length: 5 }, (_, i) => today.getFullYear() - i)

  const goTo = (newYear: number, newMonth: number) => {
    let date = new Date(newYear, newMonth, 1)
    if (date > today) date = new Date(today.getFullYear(), today.getMonth(), 1)
    setYear(date.getFullYear())
    setMonth(date.getMonth())
    setSelectedDay(null)
    setSessionIndex(0)
  }

  const reportTotals = activeReport?.session.id === session?.id ? activeReport?.totals : null
  const openedByName = activeReport?.session.id === session?.id ? activeReport?.session.openedByName : undefined

  return (
    <div className={styles.overlay} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={dialogRef}
        data-pos-modal
        role="dialog"
        aria-modal="true"
        aria-labelledby="cash-history-title"
        tabIndex={-1}
        className={styles.modal}
      >
        <header className={styles.header}>
          <h2 id="cash-history-title" className={styles.title}>Historial de caja</h2>
          <button type="button" className={styles.iconBtn} onClick={onClose} aria-label="Cerrar">
            <X size={18} />
          </button>
        </header>

        <div className={styles.layout}>
          {/* Calendario */}
          <section className={styles.calendarSection}>
            <div className={styles.nav}>
              <button type="button" className={styles.iconBtn} onClick={() => goTo(year, month - 1)} aria-label="Mes anterior">
                <ChevronLeft size={20} />
              </button>
              <div className={styles.selects}>
                <select value={month} onChange={(e) => goTo(year, Number(e.target.value))} aria-label="Mes">
                  {MONTHS_ES.map((name, i) => (
                    <option key={name} value={i} disabled={year === today.getFullYear() && i > today.getMonth()}>
                      {name}
                    </option>
                  ))}
                </select>
                <select value={year} onChange={(e) => goTo(Number(e.target.value), month)} aria-label="Año">
                  {years.map((y) => <option key={y} value={y}>{y}</option>)}
                </select>
              </div>
              <button type="button" className={styles.iconBtn} onClick={() => goTo(year, month + 1)} disabled={isCurrentMonth} aria-label="Mes siguiente">
                <ChevronRight size={20} />
              </button>
            </div>

            <div className={styles.weekdays}>
              {DAYS_ES.map((name) => <span key={name}>{name}</span>)}
            </div>

            <div className={styles.grid}>
              {cells.map((date) => {
                const day = date.getDate()
                const inMonth = date.getMonth() === month
                const list = inMonth ? sessionsByDay.get(day) ?? [] : []
                const isToday = date.toDateString() === today.toDateString()

                return (
                  <button
                    type="button"
                    key={date.getTime()}
                    className={`${styles.day} ${isToday ? styles.today : ''} ${inMonth && day === activeDay ? styles.selected : ''}`}
                    disabled={list.length === 0}
                    aria-pressed={inMonth && day === activeDay}
                    aria-label={`${day} de ${MONTHS_ES[date.getMonth()]}, ${list.length} sesiones`}
                    onClick={() => { setSelectedDay(day); setSessionIndex(0) }}
                  >
                    {day}
                  </button>
                )
              })}
            </div>
          </section>

          {/* Detalle del día */}
          <section className={styles.detail} aria-live="polite">
            {loading ? (
              <p className={styles.empty}><Loader2 size={20} className={styles.spinner} /> Cargando…</p>
            ) : error ? (
              <p className={`${styles.empty} ${styles.negative}`}><AlertTriangle size={18} /> {error}</p>
            ) : !session || activeDay === null ? (
              <p className={styles.empty}>No hay sesiones en este mes.</p>
            ) : (
              <div key={`${month}-${activeDay}`} className={styles.enter}>
                <h3 className={styles.date}>
                  {new Date(year, month, activeDay).toLocaleDateString('es-PY', { weekday: 'long', day: 'numeric', month: 'long' })}
                </h3>

                {daySessions.length > 1 && (
                  <div className={styles.tabs}>
                    {daySessions.map((s, i) => (
                      <button
                        type="button"
                        key={s.id}
                        className={s.id === session.id ? styles.tabActive : ''}
                        aria-pressed={s.id === session.id}
                        onClick={() => setSessionIndex(i)}
                      >
                        {formatTime(s.openedAt)}
                      </button>
                    ))}
                  </div>
                )}

                <div key={session.id} className={styles.enter}>
                  <p className={styles.time}>
                    {session.status === 'OPEN'
                      ? `Abierta desde las ${formatTime(session.openedAt)}`
                      : `De ${formatTime(session.openedAt)} a ${formatTime(session.closedAt)}`}
                  </p>
                  {openedByName && (
                    <p className={styles.openedBy}>Abierta por {openedByName}</p>
                  )}

                  {session.difference != null && (
                    <p className={`${styles.result} ${session.difference === 0 ? styles.positive : session.difference < 0 ? styles.negative : styles.warning}`}>
                      {session.difference === 0
                        ? 'Cuadró'
                        : `${session.difference < 0 ? 'Faltaron' : 'Sobraron'} ${formatGs(Math.abs(session.difference))}`}
                    </p>
                  )}

                  <dl className={styles.list}>
                    {([
                      ['Monto inicial', session.openingAmount],
                      ['Efectivo esperado', expected],
                      ['Efectivo contado', session.closingAmount],
                      ['Ventas', session.totalSales],
                      ['Compras', session.totalPurchases],
                    ] as [string, number | null | undefined][])
                      .filter(([, value]) => value != null)
                      .map(([label, value]) => (
                        <div key={label}>
                          <dt>{label}</dt>
                          <dd>{formatGs(value)}</dd>
                        </div>
                      ))}
                  </dl>

                  <details className={styles.details}>
                    <summary>Ver desglose completo</summary>
                    {reportLoading ? (
                      <p className={styles.reportHint}>
                        <Loader2 size={14} className={styles.spinner} /> Cargando desglose…
                      </p>
                    ) : reportError ? (
                      <p className={`${styles.reportHint} ${styles.negative}`}>{reportError}</p>
                    ) : reportTotals ? (
                      <div className={styles.breakdown}>
                        <div className={styles.breakdownGroup}>
                          <p className={styles.breakdownTitle}>Ventas registradas</p>
                          <BreakdownRow label="Efectivo" value={reportTotals.totalPhysicalCashSales} sign="+ " tone="positive" />
                          <BreakdownRow label="Electrónico" value={reportTotals.totalElectronicSales} sign="+ " />
                          <BreakdownRow label="A crédito" value={reportTotals.totalCreditSales} sign="+ " />
                        </div>

                        <div className={styles.breakdownGroup}>
                          <p className={styles.breakdownTitle}>Cobros de deudas</p>
                          <BreakdownRow label="Efectivo" value={reportTotals.totalCashDebtPayments} sign="+ " tone="positive" />
                          <BreakdownRow label="Electrónico" value={reportTotals.totalElectronicDebtPayments} sign="+ " />
                        </div>

                        <div className={styles.breakdownGroup}>
                          <p className={styles.breakdownTitle}>Compras registradas</p>
                          <BreakdownRow label="Al contado" value={reportTotals.totalCashPurchases} sign="− " tone="negative" />
                          <BreakdownRow label="A crédito" value={reportTotals.totalCreditPurchases} sign="− " />
                        </div>

                        <div className={styles.breakdownGroup}>
                          <p className={styles.breakdownTitle}>Pagos a proveedores</p>
                          <BreakdownRow label="En efectivo" value={reportTotals.totalCashPurchaseDebtPayments} sign="− " tone="negative" />
                          <BreakdownRow label="Transferencias (no afectan efectivo)" value={reportTotals.totalElectronicPurchaseDebtPayments} />
                        </div>

                        <div className={styles.breakdownGroup}>
                          <p className={styles.breakdownTitle}>Movimientos manuales</p>
                          <BreakdownRow label="Ingresos manuales" value={reportTotals.totalManualInflows} sign="+ " tone="positive" />
                          <BreakdownRow label="Egresos manuales" value={reportTotals.totalManualOutflows} sign="− " tone="negative" />

                          {reportTotals.movements.length > 0 && (
                            <ul className={styles.movementList}>
                              {reportTotals.movements.map((movement) => (
                                <li key={movement.id} className={styles.movementItem}>
                                  <div className={styles.movementMeta}>
                                    <span className={styles.movementDesc}>{movement.description}</span>
                                    <span className={styles.movementTime}>{formatTime(movement.createdAt)}</span>
                                  </div>
                                  <span className={movement.type === 'IN' ? styles.positive : styles.negative}>
                                    {movement.type === 'IN' ? '+ ' : '− '}{formatGs(movement.amount)}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      </div>
                    ) : null}
                  </details>
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
