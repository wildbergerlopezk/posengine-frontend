"use client"

import type React from "react"
import { useState, useEffect, useMemo, useRef, useCallback } from "react"
import { ChevronDown, Search } from "@/src/shared/components/icons"
import {
  Combobox,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxTrigger,
  ComboboxValue,
  type ComboboxItem as ComboboxOption,
} from "@/components/ui/combobox"
import { useAuthStore } from "@/src/features/auth/store/auth.store"
import { API_BASE_URL } from "@/src/shared/config/api"

export interface SupplierOption {
  id: string
  name: string
  ruc?: string | null
}

interface SupplierApiRecord {
  id: string
  name: string
  RUC?: string | null
}

interface SupplierComboboxProps {
  value: SupplierOption | null
  onChange: (supplier: SupplierOption | null) => void
  placeholder?: string
  emptyOptionLabel?: string
  triggerClassName?: string
  triggerRef?: React.RefObject<HTMLButtonElement | null>
  showChevron?: boolean
  ariaLabel?: string
  showRucInLabel?: boolean
}

const REMOTE_LIMIT = 20
const DEBOUNCE_MS = 250

function formatOptionLabel(supplier: SupplierOption, showRuc: boolean) {
  return showRuc && supplier.ruc ? `${supplier.name} · ${supplier.ruc}` : supplier.name
}

export function SupplierCombobox({
  value,
  onChange,
  placeholder = "Seleccionar proveedor…",
  emptyOptionLabel,
  triggerClassName,
  triggerRef,
  showChevron = false,
  ariaLabel = "Seleccionar proveedor",
  showRucInLabel = false,
}: SupplierComboboxProps) {
  const { accessToken } = useAuthStore()
  const [isOpen, setIsOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState("")
  const [results, setResults] = useState<SupplierOption[]>([])
  const [loading, setLoading] = useState(false)
  const [resolvedName, setResolvedName] = useState<{ id: string; name: string; ruc?: string | null } | null>(null)
  const loadedOnceRef = useRef(false)

  // Resolve a single supplier name only when an id is provided without a name (e.g. restored draft)
  useEffect(() => {
    if (!accessToken || !value?.id || value.name.trim()) return
    const controller = new AbortController()
    void fetch(`${API_BASE_URL}/suppliers/${value.id}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) return
        const data = (await res.json()) as SupplierApiRecord
        if (!controller.signal.aborted && data?.id && data?.name) {
          setResolvedName({ id: data.id, name: data.name, ruc: data.RUC ?? null })
        }
      })
      .catch(() => {
        // Ignore abort / lookup failure silently
      })
    return () => controller.abort()
  }, [accessToken, value?.id, value?.name])

  // Fetch matching suppliers only when the popup is open (zero requests on page mount)
  useEffect(() => {
    if (!isOpen || !accessToken) return
    const trimmed = searchQuery.trim()
    const controller = new AbortController()

    const runFetch = async () => {
      setLoading(true)
      try {
        const params = new URLSearchParams({
          page: "1",
          limit: String(REMOTE_LIMIT),
        })
        if (trimmed) params.set("search", trimmed)

        const res = await fetch(`${API_BASE_URL}/suppliers?${params}`, {
          headers: { Authorization: `Bearer ${accessToken}` },
          signal: controller.signal,
        })
        if (!res.ok || controller.signal.aborted) return

        const data = await res.json()
        const rawItems: SupplierApiRecord[] = Array.isArray(data)
          ? data
          : Array.isArray(data?.items)
            ? data.items
            : []

        if (!controller.signal.aborted) {
          loadedOnceRef.current = true
          setResults(
            rawItems.map((s) => ({
              id: s.id,
              name: s.name,
              ruc: s.RUC ?? null,
            })),
          )
        }
      } catch {
        // Ignore aborts or transient errors
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }

    const delay = !trimmed && !loadedOnceRef.current ? 0 : DEBOUNCE_MS
    const timer = window.setTimeout(() => {
      void runFetch()
    }, delay)

    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [accessToken, isOpen, searchQuery])

  const handleOpenChange = useCallback((open: boolean) => {
    setIsOpen(open)
    if (!open) setSearchQuery("")
  }, [])

  const items = useMemo<ComboboxOption[]>(() => {
    const mapped = results.map((s) => ({
      value: s.id,
      label: formatOptionLabel(s, showRucInLabel),
    }))
    if (emptyOptionLabel && !searchQuery.trim()) {
      return [{ value: "", label: emptyOptionLabel }, ...mapped]
    }
    return mapped
  }, [results, emptyOptionLabel, searchQuery, showRucInLabel])

  const selectedOption = useMemo<ComboboxOption | null>(() => {
    if (!value?.id) return null
    if (value.name.trim()) {
      return { value: value.id, label: formatOptionLabel(value, false) }
    }
    if (resolvedName?.id === value.id) {
      return { value: value.id, label: resolvedName.name }
    }
    return { value: value.id, label: "Proveedor seleccionado" }
  }, [value, resolvedName])

  const handleValueChange = useCallback((option: ComboboxOption | null) => {
    if (!option || !option.value) {
      onChange(null)
      return
    }
    const found = results.find((s) => s.id === option.value)
    if (found) {
      onChange(found)
      return
    }
    onChange({ id: option.value, name: option.label })
  }, [results, onChange])

  return (
    <Combobox
      items={items}
      value={selectedOption}
      onValueChange={handleValueChange}
      onOpenChange={handleOpenChange}
      onSearchChange={setSearchQuery}
      disableClientFilter
    >
      <ComboboxTrigger className={triggerClassName} buttonRef={triggerRef}>
        <ComboboxValue placeholder={placeholder} />
        {showChevron && <ChevronDown size={14} style={{ opacity: 0.65, flexShrink: 0 }} />}
      </ComboboxTrigger>
      <ComboboxPopup aria-label={ariaLabel}>
        <div style={{ borderBottom: "1px solid var(--color-border)", padding: "0.5rem" }}>
          <ComboboxInput
            placeholder="Buscar proveedor…"
            startAddon={<Search />}
          />
        </div>
        <ComboboxEmpty>
          {loading ? "Buscando proveedores…" : "No se encontraron proveedores"}
        </ComboboxEmpty>
        <ComboboxList>
          {(item) => (
            <ComboboxItem key={item.value || "__empty__"} value={item}>
              {item.label}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  )
}
