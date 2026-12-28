import { apiClient } from '@/src/shared/api/apiClient'

export interface DailySalesPoint {
  date: string
  total: number
  salesCount: number
}

export interface TopSellingProduct {
  id: string
  name: string
  unitType: 'UNIT' | 'KG' | 'G' | 'L' | 'ML' | 'MG'
  unitsSold: number
  revenue: number
}

export interface DashboardDataResponse {
  timezone: string
  returnTrackingAvailable: boolean
  billing: {
    today: number
    todayReturns: number
    netToday: number
    todaySalesCount: number
    todayAverageTicket?: number
    creditBalanceToday: number
    yesterday?: number
    yesterdaySalesCount?: number
    month: number
    monthReturns: number
    netMonth: number
    monthSalesCount?: number
    monthEstimatedCost?: number
    monthEstimatedProfit?: number
    monthMarginPercent?: number
  }
  collections: {
    today: number
    cash: number
    card: number
    transfer: number
    electronic: number
    unclassified: number
  }
  cash: {
    status: 'OPEN' | 'CLOSED'
    expectedAmount: number | null
    reconciliationPending: boolean
  }
  receivables: {
    balance: number
    customersCount: number
  }
  purchases?: {
    monthTotal: number
    monthCount: number
  }
  payables?: {
    balance: number
    debtsCount: number
  }
  stock: {
    lowStockCount: number
    outOfStockCount: number
    stagnantCount?: number
    stagnantCapital?: number
    stagnantDaysThreshold?: number
    pendingRequestsCount?: number
    items: LowStockProduct[]
  }
  dailySales?: DailySalesPoint[]
  topProducts?: TopSellingProduct[]
  recentSales: RecentSale[]
}

export interface LowStockProduct {
  id: string
  name: string
  sku: string | null
  stock: number
  stockMinimum: number
  unitType: 'UNIT' | 'KG' | 'G' | 'L' | 'ML' | 'MG'
}

export interface RecentSale {
  id: string
  total: number
  saleDate: string
  customerName: string
  paymentType: 'CASH' | 'CREDIT'
  itemCount: number
}

const inFlightRequests = new Map<string, Promise<DashboardDataResponse>>()

export function getDashboardData(accessToken: string): Promise<DashboardDataResponse> {
  const currentRequest = inFlightRequests.get(accessToken)
  if (currentRequest) return currentRequest

  const request = apiClient.get<DashboardDataResponse>('/dashboard/stats', {
    headers: { Authorization: `Bearer ${accessToken}` },
  })

  inFlightRequests.set(accessToken, request)
  void request.finally(() => {
    if (inFlightRequests.get(accessToken) === request) inFlightRequests.delete(accessToken)
  }).catch(() => undefined)
  return request
}
