"use client"

import type React from "react"
import { useState } from "react"
import { AlertCircle } from "@/src/shared/components/icons"
import { formatCurrency } from "@/src/shared/hooks/useFormatCurrency"
import styles from "../pages/SalesPage.module.css"

interface Customer {
  id: string
  name: string
  creditEnabled: boolean
  creditLimit: number
  currentDebt: number
  documentNumber?: string
}

interface SaleConfirmModalProps {
  total: number
  paymentMethod: "CASH" | "CREDIT"
  selectedCustomer: Customer | null
  amountPaid: number
  onAmountPaidChange: (amount: number) => void
  initialPaymentMethod: "" | "CASH" | "TRANSFER"
  onInitialPaymentMethodChange: (method: "" | "CASH" | "TRANSFER") => void
  confirmSelectedBtn: "accept" | "cancel"
  amountPaidInputRef: React.RefObject<HTMLInputElement | null>
  confirmAcceptRef: React.RefObject<HTMLButtonElement | null>
  confirmCancelRef: React.RefObject<HTMLButtonElement | null>
  onClose: () => void
  onConfirm: () => void
}

export function SaleConfirmModal({
  total,
  paymentMethod,
  selectedCustomer,
  amountPaid,
  onAmountPaidChange,
  initialPaymentMethod,
  onInitialPaymentMethodChange,
  confirmSelectedBtn,
  amountPaidInputRef,
  confirmAcceptRef,
  confirmCancelRef,
  onClose,
  onConfirm,
}: SaleConfirmModalProps) {
  const [cashReceivedInput, setCashReceivedInput] = useState("")

  const cashReceivedDigits = cashReceivedInput.replace(/\D/g, "")
  const hasCashReceived = cashReceivedDigits.length > 0
  const cashReceivedAmount = hasCashReceived ? Number(cashReceivedDigits) : 0
  const cashDifference = cashReceivedAmount - total

  const formatGsInput = (val: string) => {
    const digits = val.replace(/\D/g, "")
    return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".")
  }

  const isCreditOverLimit =
    paymentMethod === "CREDIT" &&
    selectedCustomer !== null &&
    selectedCustomer.currentDebt + Math.max(0, total - amountPaid) > selectedCustomer.creditLimit

  return (
    <div className={styles.modalOverlay}>
      <div data-pos-modal className={styles.confirmModal}>
        <div className={styles.confirmIcon}>
          <AlertCircle size={40} />
        </div>
        <h2 className={styles.confirmTitle}>¿Confirmar venta?</h2>
        <p className={styles.confirmDescription}>
          Total: <strong>{formatCurrency(total)}</strong>
        </p>

        {paymentMethod === "CASH" && (
          <div className={styles.cashChangeBox}>
            <div className={styles.cashChangeHeader}>
              <label htmlFor="cash-received-input" className={styles.cashChangeLabel}>
                Paga con (Gs.) <span className={styles.cashChangeOptional}>(opcional)</span>
              </label>
              <div className={styles.cashChangeQuickActions}>
                <button
                  type="button"
                  className={styles.cashChangeQuickBtn}
                  onClick={() => setCashReceivedInput(formatGsInput(String(Math.round(total))))}
                >
                  Exacto
                </button>
                {hasCashReceived && (
                  <button
                    type="button"
                    className={styles.cashChangeQuickBtn}
                    onClick={() => setCashReceivedInput("")}
                  >
                    Limpiar
                  </button>
                )}
              </div>
            </div>
            <div className={styles.cashChangeInputRow}>
              <span className={styles.cashChangePrefix}>Gs.</span>
              <input
                id="cash-received-input"
                type="text"
                inputMode="numeric"
                className={styles.cashChangeInput}
                value={cashReceivedInput}
                onChange={e => setCashReceivedInput(formatGsInput(e.target.value))}
                placeholder={Math.round(total).toLocaleString("es-PY")}
                autoComplete="off"
              />
            </div>
            {hasCashReceived && (
              <div
                className={`${styles.cashChangeResult} ${
                  cashDifference >= 0 ? styles.cashChangePositive : styles.cashChangeShort
                }`}
                aria-live="polite"
              >
                <span className={styles.cashChangeResultLabel}>
                  {cashDifference === 0
                    ? "Pago exacto"
                    : cashDifference > 0
                      ? "Vuelto"
                      : "Falta"}
                </span>
                <span className={styles.cashChangeResultValue}>
                  {formatCurrency(Math.abs(cashDifference))}
                </span>
              </div>
            )}
          </div>
        )}

        {paymentMethod === "CREDIT" && (
          <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem", width: "100%", marginBottom: "1rem", textAlign: "left" }}>
            <div>
              <span style={{ fontSize: "0.825rem", color: "var(--color-muted-foreground)", fontWeight: 600, display: "block" }}>
                Cliente seleccionado
              </span>
              <div style={{ fontSize: "1rem", fontWeight: 700, padding: "0.5rem", borderRadius: "0.25rem", background: "var(--color-muted, #f3f4f6)", color: "var(--color-foreground)" }}>
                {selectedCustomer ? selectedCustomer.name : "Consumidor Final"}
              </div>
            </div>
            <div>
              <label style={{ fontSize: "0.825rem", color: "var(--color-muted-foreground)", fontWeight: 600, display: "block", marginBottom: "0.25rem" }}>
                Monto abonado / Seña (Gs.)
              </label>
              <input
                id="amount-paid-input"
                ref={amountPaidInputRef as any}
                type="number"
                min="0"
                max={total}
                value={amountPaid || ""}
                onChange={e => onAmountPaidChange(Number(e.target.value) || 0)}
                placeholder="0"
                style={{
                  width: "100%",
                  height: "2.5rem",
                  borderRadius: "0.375rem",
                  border: "1px solid var(--color-border)",
                  background: "var(--color-background)",
                  color: "var(--color-foreground)",
                  padding: "0 0.5rem",
                  fontSize: "0.875rem"
                }}
              />
            </div>
            {amountPaid > 0 && (
              <div>
                <label
                  htmlFor="initial-payment-method"
                  style={{ fontSize: "0.825rem", color: "var(--color-muted-foreground)", fontWeight: 600, display: "block", marginBottom: "0.25rem" }}
                >
                  Medio de cobro de la seña
                </label>
                <select
                  id="initial-payment-method"
                  value={initialPaymentMethod}
                  onChange={e => onInitialPaymentMethodChange(e.target.value as "" | "CASH" | "TRANSFER")}
                  required
                  style={{
                    width: "100%",
                    height: "2.5rem",
                    borderRadius: "0.375rem",
                    border: "1px solid var(--color-border)",
                    background: "var(--color-background)",
                    color: "var(--color-foreground)",
                    padding: "0 0.5rem",
                    fontSize: "0.875rem",
                  }}
                >
                  <option value="">Seleccioná un medio</option>
                  <option value="CASH">Efectivo</option>
                  <option value="TRANSFER">Transferencia</option>
                </select>
              </div>
            )}
          </div>
        )}

        <div className={styles.confirmButtons}>
          <button
            ref={confirmCancelRef as any}
            className={`${styles.confirmCancel} ${confirmSelectedBtn === "cancel" ? styles.buttonFocused : ""}`}
            onClick={onClose}
          >
            Cancelar
          </button>
          <button
            ref={confirmAcceptRef as any}
            className={`${styles.confirmAccept} ${confirmSelectedBtn === "accept" ? styles.buttonFocused : ""}`}
            disabled={isCreditOverLimit}
            style={{
              opacity: isCreditOverLimit ? 0.5 : 1,
              cursor: isCreditOverLimit ? "not-allowed" : "pointer"
            }}
            onClick={onConfirm}
          >
            Confirmar
          </button>
        </div>
        <div className={styles.confirmHint}>
          <kbd>←→</kbd> Navegar <kbd>Enter</kbd> Confirmar <kbd>Esc</kbd> Cancelar
        </div>
      </div>
    </div>
  )
}
