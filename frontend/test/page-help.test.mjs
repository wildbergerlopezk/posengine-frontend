import test from "node:test"
import assert from "node:assert/strict"
import {
  PAGE_HELP_MAP,
  DEFAULT_PAGE_HELP,
  resolvePageHelp,
} from "../src/shared/components/PageHelp/page-help.content.ts"

test("every PAGE_HELP_MAP entry has complete title, objective, steps, and benefits", () => {
  const routes = Object.keys(PAGE_HELP_MAP)
  assert.ok(routes.length >= 20, "expected help coverage for all dashboard sections")

  for (const route of routes) {
    const entry = PAGE_HELP_MAP[route]
    assert.ok(entry.title.trim().length > 0, `missing title for ${route}`)
    assert.ok(entry.objective.trim().length > 0, `missing objective for ${route}`)
    assert.ok(entry.howToUse.length >= 2, `expected at least 2 steps for ${route}`)
    assert.ok(entry.benefits.length >= 2, `expected at least 2 benefits for ${route}`)
    for (const step of entry.howToUse) {
      assert.ok(step.trim().length > 0, `empty step in ${route}`)
    }
    for (const benefit of entry.benefits) {
      assert.ok(benefit.trim().length > 0, `empty benefit in ${route}`)
    }
  }
})

test("resolvePageHelp matches exact routes and trailing slashes", () => {
  assert.equal(resolvePageHelp("/dashboard").title, "Panel principal (Dashboard)")
  assert.equal(resolvePageHelp("/dashboard/sales/pos").title, "Punto de venta (POS)")
  assert.equal(resolvePageHelp("/dashboard/clients/").title, "Clientes")
  assert.equal(resolvePageHelp("/dashboard/reports").title, "Reportes y análisis")
  assert.equal(resolvePageHelp("/dashboard/businessConfig").title, "Configuración")
  assert.equal(resolvePageHelp("/dashboard/cash").title, "Caja")
  assert.equal(resolvePageHelp("/dashboard/products").title, "Productos")
})

test("resolvePageHelp resolves nested subroutes using longest prefix and falls back safely", () => {
  assert.equal(resolvePageHelp("/dashboard/products/edit/123").title, "Productos")
  assert.equal(resolvePageHelp("/dashboard/clients/payments/abc").title, "Cobro de deudas")
  assert.equal(resolvePageHelp("/dashboard/unknown-route"), DEFAULT_PAGE_HELP)
  assert.equal(resolvePageHelp(null).title, "Panel principal (Dashboard)")
  assert.equal(resolvePageHelp(undefined).title, "Panel principal (Dashboard)")
})
