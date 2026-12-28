import { useState, useEffect, useRef } from 'react'
import { X, Loader2, ArrowLeftRight } from '@/src/shared/components/icons'
import styles from './CloseCash.module.css'
import type { CashSession } from '../hooks/useCashSession'

interface Props {
  open: boolean
  session: CashSession | null
  loading: boolean
  onClose: () => void
  onConfirm: (closingAmount: number, notes?: string) => Promise<void>
  onOpenReconciliation?: () => void
}

type ContentProps = Omit<Props, 'open' | 'session'> & { session: CashSession }

type Line = [label: string, value: number]

function formatGs(val: number) {
  return `Gs. ${val.toLocaleString('es-PY')}`
}

function formatDisplay(val: string) {
  return val.replace(/\D/g, '').replace(/\B(?=(\d{3})+(?!\d))/g, '.')
}

function Lines({ lines, sign = '' }: { lines: Line[]; sign?: string }) {
  return (
    <>
      {lines.filter(([, value]) => value !== 0).map(([label, value]) => (
        <div key={label} className={styles.line}>
          <span>{label}</span>
          <span>{sign}{formatGs(value)}</span>
        </div>
      ))}
    </>
  )
}

function CloseCashModalContent({ session, loading, onClose, onConfirm, onOpenReconciliation }: ContentProps) {
  const [amount, setAmount] = useState('')
  const [notes, setNotes] = useState('')
  const [showNotes, setShowNotes] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const parsed = parseFloat(amount.replace(/\./g, '').replace(',', '.'))
  const isAmountValid = !isNaN(parsed)
  const expected = session.expectedCashAmount ?? null
  const difference = isAmountValid && expected !== null ? parsed - expected : null
  const hasDifference = difference !== null && difference !== 0

  const inflows: Line[] = [
    ['Ventas en efectivo', session.totalPhysicalCashSales ?? 0],
    ['Abonos de clientes', session.totalCashDebtPayments ?? 0],
    ['Ingresos manuales', session.totalManualInflows ?? 0],
  ]
  const outflows: Line[] = [
    ['Compras al contado', session.totalCashPurchases ?? session.totalPurchases ?? 0],
    ['Pagos a proveedores', session.totalCashPurchaseDebtPayments ?? 0],
    ['Egresos manuales', session.totalManualOutflows ?? 0],
  ]
  const nonCash: Line[] = [
    ['Ventas electrónicas', session.totalElectronicSales ?? 0],
    ['Abonos electrónicos', session.totalElectronicDebtPayments ?? 0],
    ['Ventas a crédito', session.totalCreditSales ?? 0],
    ['Compras a crédito', session.totalCreditPurchases ?? 0],
    ['Transferencias a proveedores', session.totalElectronicPurchaseDebtPayments ?? 0],
  ]
  const unclassified: Line[] = [
    ['Abonos de clientes sin clasificar', session.unclassifiedCustomerPayments ?? 0],
    ['Pagos a proveedores sin clasificar', session.unclassifiedSupplierPayments ?? 0],
  ]

  useEffect(() => {
    const timeoutId = window.setTimeout(() => inputRef.current?.focus(), 80)
    return () => window.clearTimeout(timeoutId)
  }, [])

  // Si hay diferencia, muestra las observaciones cuando se deja de escribir
  useEffect(() => {
    if (!hasDifference) return
    const timeoutId = window.setTimeout(() => setShowNotes(true), 1000)
    return () => window.clearTimeout(timeoutId)
  }, [amount, hasDifference])

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', handler, true)
    return () => window.removeEventListener('keydown', handler, true)
  }, [onClose])

  const handleClose = async () => {
    if (loading) return
    if (!isAmountValid) {
      setError('Ingresá un monto válido')
      return
    }
    if (expected === null) {
      setError('No se puede cerrar: hay pagos con medio sin clasificar que requieren conciliación.')
      return
    }

    setError(null)
    try {
      await onConfirm(parsed, notes.trim() || undefined)
    } catch (err: any) {
      setError(err.message)
    }
  }

  return (
    <div className={styles.overlay} onClick={onClose}>
      <div
        data-pos-modal
        className={styles.modal}
        role="dialog"
        aria-modal="true"
        aria-labelledby="close-cash-title"
        onClick={(e) => e.stopPropagation()}
      >
        <header className={styles.header}>
          <h2 id="close-cash-title" className={styles.title}>Cierre de caja</h2>
          <button className={styles.closeBtn} onClick={onClose} type="button" disabled={loading} aria-label="Cerrar">
            <X size={18} />
          </button>
        </header>

        <div>
          <div className={styles.summary}>
            <span className={styles.summaryTitle}>Monto inicial</span>
            <span className={styles.opening}>{formatGs(session.openingAmount)}</span>
          </div>
          <div className={styles.summary}>
            <span className={styles.summaryTitle}>Efectivo esperado</span>
            <span className={styles.expected}>
              {expected === null ? 'Pendiente' : formatGs(expected)}
            </span>
          </div>

          <details className={styles.details}>
            <summary>Ver movimientos</summary>
            <Lines lines={inflows} sign="+ " />
            <Lines lines={outflows} sign="− " />
            {nonCash.some(([, value]) => value !== 0) && (
              <>
                <p className={styles.groupTitle}>No afectan el efectivo</p>
                <Lines lines={nonCash} />
              </>
            )}
            {[...inflows, ...outflows, ...nonCash].every(([, value]) => value === 0) && (
              <p className={styles.groupTitle}>Sin movimientos en esta sesión.</p>
            )}
          </details>
        </div>

        {expected === null && (
          <div className={styles.warning} role="alert">
            <Lines lines={unclassified} />
            <p>Clasificá estos pagos para poder cerrar la caja.</p>
            {onOpenReconciliation && (
              <button type="button" className={styles.secondaryBtn} onClick={onOpenReconciliation} disabled={loading}>
                <ArrowLeftRight size={14} />
                Ir a conciliar pagos
              </button>
            )}
          </div>
        )}

        <div>
          <label className={styles.label} htmlFor="closing-amount">Efectivo contado</label>
          <div className={styles.inputWrap}>
            <span className={styles.muted}>Gs.</span>
            <input
              ref={inputRef}
              id="closing-amount"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              placeholder="0"
              value={amount}
              onChange={(e) => {
                setError(null)
                setAmount(formatDisplay(e.target.value))
              }}
              onKeyDown={(e) => e.key === 'Enter' && handleClose()}
              disabled={loading}
            />
          </div>

          <p
            className={`${styles.difference} ${difference === null ? '' : difference === 0 ? styles.ok : difference < 0 ? styles.short : styles.over}`}
            aria-live="polite"
          >
            {difference === null
              ? ''
              : difference === 0
                ? 'Cuadra'
                : `${difference < 0 ? 'Faltan' : 'Sobran'} ${formatGs(Math.abs(difference))}`}
          </p>
          {error && <p className={`${styles.difference} ${styles.short}`} role="alert">{error}</p>}
        </div>

        {showNotes ? (
          <div>
            <label className={styles.label} htmlFor="closing-notes">Observación (opcional)</label>
            <textarea
              id="closing-notes"
              className={styles.textarea}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              maxLength={300}
              rows={2}
              disabled={loading}
            />
          </div>
        ) : (
          <button type="button" className={styles.linkBtn} onClick={() => setShowNotes(true)}>
            + Agregar observación
          </button>
        )}

        <footer className={styles.footer}>
          <button type="button" className={styles.secondaryBtn} onClick={onClose} disabled={loading}>
            Cancelar
          </button>
          <button
            type="button"
            className={styles.confirmBtn}
            onClick={handleClose}
            disabled={loading || !isAmountValid || expected === null}
          >
            {loading ? <><Loader2 size={15} className={styles.spinner} /> Cerrando...</> : 'Cerrar caja'}
          </button>
        </footer>
      </div>
    </div>
  )
}

export function CloseCashModal({ open, session, ...props }: Props) {
  if (!open || !session) return null
  return <CloseCashModalContent session={session} {...props} />
}
