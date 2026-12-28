import { Suspense } from "react"
import { ReportsPage } from "@/src/features/reports/pages/ReportsPage"

export default function Page() {
  return (
    <Suspense fallback={null}>
      <ReportsPage />
    </Suspense>
  )
}
