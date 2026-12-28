"use client"

import type React from "react"
import { useState, useRef, useEffect, useCallback } from "react"
import { Trash2, ShoppingCart, Check, Loader2, Plus, AlertCircle } from "@/src/shared/components/icons"
import { formatCurrency } from "@/src/shared/hooks/useFormatCurrency"
import styles from "../pages/SalesPage.module.css"
import ui from "./SaleItemsTable.module.css"
import tableStyles from "@/src/features/products/pages/ProductsPage.module.css"
import transactionTableStyles from "@/src/shared/components/TransactionItemsTable/TransactionItemsTable.module.css"
import dataTableStyles from "@/src/shared/components/DataTable/DataTable.module.css"

interface Product {
  id: string
  name: string
  barcode?: string
  sku?: string
  price: number
  wholesalePrice: number
  cost?: number
  stock: number
  unitType: "UNIT" | "KG" | "G" | "L" | "ML" | "MG"
}

interface SaleItem {
  product: Product
  quantity: number
  unitPrice: number
  priceType: "PUBLIC" | "WHOLESALE"
}

interface Customer {
  id: string
  name: string
  creditEnabled: boolean
  creditLimit: number
  currentDebt: number
  documentNumber?: string
}

interface SaleItemsTableProps {
  items: SaleItem[]
  setItems: React.Dispatch<React.SetStateAction<SaleItem[]>>
  paymentMethod: "CASH" | "CREDIT"
  onPaymentMethodChange: (method: "CASH" | "CREDIT") => void
  selectedCustomer: Customer | null
  onOpenCustomerModal: () => void
  onOpenProductModal: () => void
  total: number
  submitting: boolean
  success: boolean
  salesDisabled: boolean
  onOpenConfirmModal: () => void
  onTriggerPriceSelector: (index: number) => void
}

function isUnitType(unitType: string) {
  return unitType === "UNIT"
}

function formatQuantity(qty: number, unitType: string) {
  if (isUnitType(unitType)) return String(qty)
  return qty % 1 === 0 ? String(qty) : qty.toFixed(3)
}

export function SaleItemsTable({
  items,
  setItems,
  paymentMethod,
  onPaymentMethodChange,
  selectedCustomer,
  onOpenCustomerModal,
  onOpenProductModal,
  total,
  submitting,
  success,
  salesDisabled,
  onOpenConfirmModal,
  onTriggerPriceSelector,
}: SaleItemsTableProps) {
  // ── Último producto agregado ───────────────────────────────────────────────
  const [lastId, setLastId] = useState<string | null>(null)
  const previousQty = useRef(new Map<string, number>())
  const lastRowRef = useRef<HTMLTableRowElement>(null)

  useEffect(() => {
    // Un producto nuevo, o uno cuya cantidad subió (se volvió a escanear)
    const changed = items.filter(
      (i) => i.quantity > (previousQty.current.get(i.product.id) ?? 0)
    )
    previousQty.current = new Map(items.map((i) => [i.product.id, i.quantity]))
    if (changed.length) setLastId(changed[changed.length - 1].product.id)
  }, [items])

  useEffect(() => {
    lastRowRef.current?.scrollIntoView({ block: "nearest" })
  }, [lastId])

  // ── Edición inline ─────────────────────────────────────────────────────────
  const [editingRowIndex, setEditingRowIndex] = useState<number | null>(null)
  const [editingField, setEditingField] = useState<"quantity" | "unitPrice" | null>(null)
  const [editingValue, setEditingValue] = useState("")
  const editingInputRef = useRef<HTMLInputElement>(null)

  const cancelEdit = useCallback(() => {
    setEditingRowIndex(null)
    setEditingField(null)
    setEditingValue("")
  }, [])

  const startEdit = useCallback((index: number, field: "quantity" | "unitPrice", current: number) => {
    setEditingRowIndex(index)
    setEditingField(field)
    setEditingValue(String(current))
  }, [])

  useEffect(() => {
    if (editingRowIndex !== null && editingField !== null) {
      const t = setTimeout(() => {
        editingInputRef.current?.focus()
        editingInputRef.current?.select()
      }, 30)
      return () => clearTimeout(t)
    }
  }, [editingRowIndex, editingField])

  const commitEdit = useCallback(() => {
    if (editingRowIndex === null || editingField === null) return
    const val = parseFloat(editingValue)
    if (isNaN(val) || val <= 0) { cancelEdit(); return }

    setItems(prev => prev.map((item, idx) => {
      if (idx !== editingRowIndex) return item

      if (editingField === "quantity") {
        const qty = isUnitType(item.product.unitType) ? Math.round(val) : val
        return { ...item, quantity: qty }
      }

      const basePrice =
        item.priceType === "WHOLESALE" && item.product.wholesalePrice > 0
          ? item.product.wholesalePrice
          : item.product.price
      return { ...item, unitPrice: Math.max(val, basePrice) }
    }))

    const targetIndex = editingRowIndex
    const wasQuantityEdit = editingField === "quantity"
    const targetItem = items[targetIndex]
    const hasWholesaleOption =
      targetItem !== undefined &&
      Number(targetItem.product.wholesalePrice) > 0 &&
      Number(targetItem.product.wholesalePrice) !== Number(targetItem.product.price)
    cancelEdit()

    if (wasQuantityEdit && hasWholesaleOption) {
      onTriggerPriceSelector(targetIndex)
    }
  }, [editingRowIndex, editingField, editingValue, items, cancelEdit, setItems, onTriggerPriceSelector])

  const removeItem = (index: number) => {
    setItems(prev => prev.filter((_, i) => i !== index))
    cancelEdit()
  }

  const chargeLabel = success
    ? <><Check size={15} /> Guardado</>
    : submitting
      ? <><Loader2 size={15} className={tableStyles.spinner} /> Guardando…</>
      : null

  return (
    <div className={`${tableStyles.tableCard} ${dataTableStyles.flexColumn} ${transactionTableStyles.itemsTableCard} ${salesDisabled ? styles.disabledArea : ""}`}>
      {/* Toolbar */}
      <div className={`${transactionTableStyles.itemsToolbar} ${styles.salesItemsToolbar}`}>
        <span className={transactionTableStyles.itemsTitle}>
          Productos <span className={transactionTableStyles.itemsCount}>{items.length}</span>
        </span>
        <div className={transactionTableStyles.itemsActions}>
          <button
            type="button"
            className={`${tableStyles.newButton} ${styles.chargeActionBtn}`}
            onClick={onOpenConfirmModal}
            disabled={items.length === 0 || submitting || success || salesDisabled}
            title="Cobrar venta (F12)"
          >
            {chargeLabel ?? <><Check size={15} /> Cobrar <kbd className={transactionTableStyles.kbdInline}>F12</kbd></>}
          </button>
          <button
            type="button"
            className={`${ui.outline} ${selectedCustomer ? ui.outlineCredit : ""}`}
            onClick={onOpenCustomerModal}
          >
            Cliente: {selectedCustomer ? selectedCustomer.name : "Consumidor Final"} <kbd className={ui.key}>F8</kbd>
          </button>
          <button
            type="button"
            className={`${ui.outline} ${paymentMethod === "CREDIT" ? ui.outlineCredit : ""}`}
            onClick={() => onPaymentMethodChange(paymentMethod === "CASH" ? "CREDIT" : "CASH")}
          >
            Tipo de venta: {paymentMethod === "CASH" ? "Contado" : "Crédito"} <kbd className={ui.key}>F9</kbd>
          </button>
          <button type="button" className={ui.outline} onClick={onOpenProductModal}>
            <Plus size={15} /> Agregar producto <kbd className={ui.key}>F2</kbd>
          </button>
        </div>
      </div>

      {paymentMethod === "CREDIT" && selectedCustomer && (selectedCustomer.currentDebt + Math.max(0, total) > selectedCustomer.creditLimit) && (
        <div className={`${tableStyles.errorBanner} ${transactionTableStyles.tableNotice}`} style={{ marginTop: 8, marginBottom: 8 }}>
          <AlertCircle size={16} />
          Límite de crédito superado para {selectedCustomer.name}. Disponible: {formatCurrency(Math.max(0, selectedCustomer.creditLimit - selectedCustomer.currentDebt))}, Requerido: {formatCurrency(total)}
        </div>
      )}

      <div className={dataTableStyles.viewport}>
        <table className={`${tableStyles.table} ${dataTableStyles.naturalRows} ${dataTableStyles.compactCells} ${transactionTableStyles.saleItemsTable}`}>
          <thead className={tableStyles.tableHeader}>
            <tr>
              <th className={tableStyles.tableHeaderCell} style={{ width: 40 }}>#</th>
              <th className={tableStyles.tableHeaderCell} style={{ width: 130 }}>Código</th>
              <th className={tableStyles.tableHeaderCell}>Descripción</th>
              <th className={`${tableStyles.tableHeaderCell} ${tableStyles.tableHeaderCellRight}`} style={{ width: 110 }}>Cant.</th>
              <th className={tableStyles.tableHeaderCell} style={{ width: 100 }}>Tipo</th>
              <th className={`${tableStyles.tableHeaderCell} ${tableStyles.tableHeaderCellRight}`} style={{ width: 140 }}>Precio unit.</th>
              <th className={`${tableStyles.tableHeaderCell} ${tableStyles.tableHeaderCellRight}`} style={{ width: 140 }}>SubTotal</th>
              <th className={tableStyles.tableHeaderCell} style={{ width: 44 }} />
            </tr>
          </thead>
          <tbody>
            {items.length === 0 ? (
              <tr>
                <td colSpan={8}>
                  <div className={`${tableStyles.emptyState} ${transactionTableStyles.itemsTableEmptyState}`}>
                    <ShoppingCart size={36} className={tableStyles.emptyStateIcon} />
                    <p className={tableStyles.emptyStateTitle}>Sin productos</p>
                    <p>Escaneá un código de barras o presioná <kbd className={transactionTableStyles.kbdInline}>F2</kbd> para buscar</p>
                  </div>
                </td>
              </tr>
            ) : (
              items.map((item, idx) => {
                const isLast = item.product.id === lastId
                const isUnit = isUnitType(item.product.unitType)
                const basePrice =
                  item.priceType === "WHOLESALE" && item.product.wholesalePrice > 0
                    ? item.product.wholesalePrice
                    : item.product.price

                return (
                  <tr
                    key={item.product.id}
                    ref={isLast ? lastRowRef : undefined}
                    className={`${tableStyles.tableRow} ${isLast ? ui.lastRow : ""}`}
                  >
                    <td className={tableStyles.tableCell}>
                      <span className={transactionTableStyles.rowNum}>{idx + 1}</span>
                    </td>

                    <td className={tableStyles.tableCell}>
                      <span className={transactionTableStyles.codeChip}>{item.product.barcode || item.product.sku || "—"}</span>
                    </td>

                    <td className={tableStyles.tableCell}>
                      <span style={{ fontWeight: 500 }}>{item.product.name}</span>
                      {!isUnit && (
                        <span className={transactionTableStyles.unitBadge}>{item.product.unitType}</span>
                      )}
                    </td>

                    {/* Cantidad */}
                    <td className={`${tableStyles.tableCell} ${tableStyles.tableCellRight}`}>
                      {editingRowIndex === idx && editingField === "quantity" ? (
                        <input
                          ref={editingInputRef}
                          className={styles.inlineInput}
                          type="number"
                          value={editingValue}
                          onChange={e => setEditingValue(e.target.value)}
                          onKeyDown={e => {
                            if (e.key === "Enter" || e.key === "Tab") {
                              e.preventDefault()
                              e.stopPropagation()
                              commitEdit()
                            }
                            if (e.key === "Escape") cancelEdit()
                          }}
                          onBlur={commitEdit}
                          min={isUnit ? "1" : "0.001"}
                          step={isUnit ? "1" : "0.001"}
                        />
                      ) : (
                        <button
                          type="button"
                          className={ui.quantity}
                          onClick={() => startEdit(idx, "quantity", item.quantity)}
                          title="Clic para editar"
                        >
                          {formatQuantity(item.quantity, item.product.unitType)}
                        </button>
                      )}
                    </td>

                    {/* Tipo de precio: solo resalta el mayorista */}
                    <td className={tableStyles.tableCell}>
                      <button
                        type="button"
                        className={item.priceType === "WHOLESALE"
                          ? `${styles.priceTypeBtn} ${styles.priceTypeBtnWholesale}`
                          : ui.publicType}
                        onClick={() => setItems(prev => prev.map((it, i) => {
                          if (i !== idx) return it
                          const newType = it.priceType === "PUBLIC" ? "WHOLESALE" : "PUBLIC"
                          const newPrice = newType === "WHOLESALE" ? it.product.wholesalePrice : it.product.price
                          return { ...it, priceType: newType, unitPrice: newPrice }
                        }))}
                        title="Cambiar tipo de precio (Público/Mayorista)"
                      >
                        {item.priceType === "WHOLESALE" ? "Mayorista" : "Público"}
                      </button>
                    </td>

                    {/* Precio unitario */}
                    <td className={`${tableStyles.tableCell} ${tableStyles.tableCellRight}`}>
                      {editingRowIndex === idx && editingField === "unitPrice" ? (
                        <input
                          ref={editingInputRef}
                          className={styles.inlineInput}
                          type="number"
                          value={editingValue}
                          onChange={e => setEditingValue(e.target.value)}
                          onKeyDown={e => {
                            if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); commitEdit() }
                            if (e.key === "Escape") cancelEdit()
                          }}
                          onBlur={commitEdit}
                          min={basePrice}
                          step="any"
                        />
                      ) : (
                        <button
                          type="button"
                          className={`${ui.price} ${item.unitPrice > basePrice ? ui.priceModified : ""}`}
                          onClick={() => startEdit(idx, "unitPrice", item.unitPrice)}
                          title={`Precio base: ${formatCurrency(basePrice)}. Clic para modificar (solo se puede subir)`}
                        >
                          {formatCurrency(item.unitPrice)}
                        </button>
                      )}
                    </td>

                    <td className={`${tableStyles.tableCell} ${tableStyles.tableCellRight}`}>
                      <strong>{formatCurrency(item.quantity * item.unitPrice)}</strong>
                    </td>

                    <td className={tableStyles.tableCell}>
                      <button
                        type="button"
                        className={transactionTableStyles.removeBtn}
                        onClick={() => removeItem(idx)}
                        title="Eliminar"
                      >
                        <Trash2 size={14} />
                      </button>
                    </td>
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Footer totales */}
      {items.length > 0 && (
        <div className={transactionTableStyles.tableFooter}>
          <div className={transactionTableStyles.totalsBlock}>
            <div className={`${transactionTableStyles.totalRow} ${transactionTableStyles.totalRowFinal}`}>
              <span className={transactionTableStyles.totalLabel}>Total</span>
              <span className={transactionTableStyles.totalValueFinal}>{formatCurrency(total)}</span>
            </div>
          </div>
          <div className={styles.footerActions}>
            <button
              type="button"
              className={tableStyles.cancelButton}
              onClick={() => { setItems([]); cancelEdit() }}
              disabled={submitting}
            >
              Limpiar
            </button>
            <button
              type="button"
              className={tableStyles.submitButton}
              onClick={onOpenConfirmModal}
              disabled={submitting || success}
            >
              {chargeLabel ?? <><Check size={15} /> Cobrar <kbd className={styles.kbdWhite}>F12</kbd></>}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
