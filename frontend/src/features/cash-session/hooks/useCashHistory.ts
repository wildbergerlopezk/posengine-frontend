import { useState, useCallback } from 'react'
import { useAuthStore } from '@/src/features/auth/store/auth.store'
import { API_BASE_URL } from '@/src/shared/config/api'
import type { CashSession } from './useCashSession'

const API_BASE = `${API_BASE_URL}/cash-sessions`

export interface CashSessionReport {
  session: CashSession & { openedByName?: string }
  totals: {
    totalSales: number
    totalPurchases: number
    totalCreditSales: number
    totalCashSales: number
    totalPhysicalCashSales: number
    totalElectronicSales: number
    totalDebtPayments: number
    totalCashDebtPayments: number
    totalElectronicDebtPayments: number
    unclassifiedCustomerPayments: number
    totalCashPurchases: number
    totalCreditPurchases: number
    totalPurchaseDebtPayments: number
    totalCashPurchaseDebtPayments: number
    totalElectronicPurchaseDebtPayments: number
    unclassifiedSupplierPayments: number
    totalManualInflows: number
    totalManualOutflows: number
    cashReconciliationRequired: boolean
    expectedCashAmount: number | null
    movements: Array<{
      id: string
      amount: number
      type: 'IN' | 'OUT'
      description: string
      createdAt: string
    }>
  }
}

export function useCashHistory() {
  const { accessToken } = useAuthStore()
  const [sessions, setSessions] = useState<CashSession[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const fetchHistory = useCallback(
    async (year: number, month: number) => {
      if (!accessToken) return
      setLoading(true)
      setError(null)
      try {
        const res = await fetch(
          `${API_BASE}/history?year=${year}&month=${month}`,
          {
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${accessToken}`,
            },
          },
        )
        const data = await res.json()
        if (!res.ok) throw new Error(data?.message ?? 'Error al cargar historial')
        setSessions(data)
      } catch (err: any) {
        setError(err.message)
        setSessions([])
      } finally {
        setLoading(false)
      }
    },
    [accessToken],
  )

  const fetchSessionReport = useCallback(
    async (sessionId: string, signal?: AbortSignal): Promise<CashSessionReport> => {
      if (!accessToken) throw new Error('Sesión no autenticada')
      const res = await fetch(`${API_BASE}/${sessionId}/report`, {
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        signal,
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.message ?? 'Error al cargar el desglose')
      return data as CashSessionReport
    },
    [accessToken],
  )

  return { sessions, loading, error, fetchHistory, fetchSessionReport }
}
