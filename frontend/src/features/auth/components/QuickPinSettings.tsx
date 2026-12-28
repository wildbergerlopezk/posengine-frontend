"use client"

import { FormEvent, useEffect, useState } from 'react'
import { quickPinApi } from '../api/quick-pin.api'
import { PinIllustration } from './PinIllustration'
import { SixDigitPinInput } from './SixDigitPinInput'
import styles from './QuickPinSettings.module.css'

const emptyPin = () => Array.from({ length: 6 }, () => '')

export function QuickPinSettings() {
  const [enabled, setEnabled] = useState(false)
  const [deviceAuthorized, setDeviceAuthorized] = useState(false)
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [pin, setPin] = useState<string[]>(emptyPin)
  const [confirmPin, setConfirmPin] = useState<string[]>(emptyPin)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [loading, setLoading] = useState(true)
  const [statusError, setStatusError] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let mounted = true
    quickPinApi.status()
      .then((result) => {
        if (!mounted) return
        setEnabled(result.enabled)
        setDeviceAuthorized(result.deviceAuthorized)
      })
      .catch(() => { if (mounted) setStatusError(true) })
      .finally(() => { if (mounted) setLoading(false) })
    return () => { mounted = false }
  }, [])

  const code = pin.join('')
  const confirmation = confirmPin.join('')
  const complete = /^\d{6}$/.test(code) && /^\d{6}$/.test(confirmation)
  const mismatch = complete && code !== confirmation
  const canSave = !saving && !!password && complete && !mismatch

  const clearFields = () => {
    setPassword('')
    setShowPassword(false)
    setPin(emptyPin())
    setConfirmPin(emptyPin())
  }

  // Envuelve las tres acciones: limpia avisos, bloquea botones y muestra errores
  const run = async (action: () => Promise<string>, fallback: string) => {
    setError('')
    setMessage('')
    setSaving(true)
    try {
      setMessage(await action())
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : fallback)
    } finally {
      setSaving(false)
    }
  }

  const setup = (event: FormEvent) => {
    event.preventDefault()
    if (!canSave) return
    void run(async () => {
      await quickPinApi.setup(password, code, confirmation)
      const wasEnabled = enabled
      setEnabled(true)
      setDeviceAuthorized(true)
      clearFields()
      return wasEnabled
        ? 'Código actualizado. Este dispositivo quedó autorizado por 30 días.'
        : 'Acceso rápido activado y dispositivo autorizado por 30 días.'
    }, 'No se pudo configurar el acceso rápido.')
  }

  const disable = () => {
    if (!password) return setError('Ingresá tu contraseña actual para desactivar el acceso rápido.')
    void run(async () => {
      await quickPinApi.disable(password)
      setEnabled(false)
      setDeviceAuthorized(false)
      clearFields()
      return 'El acceso rápido fue desactivado en todos los dispositivos.'
    }, 'No se pudo desactivar el acceso rápido.')
  }

  const revokeDevice = () => {
    void run(async () => {
      await quickPinApi.revokeDevice()
      setDeviceAuthorized(false)
      return 'Este dispositivo ya no puede acceder mediante PIN. El código de tu cuenta sigue configurado.'
    }, 'No se pudo revocar el dispositivo.')
  }

  if (loading) {
    return <p className={styles.loading} role="status">Consultando configuración…</p>
  }

  if (statusError) {
    return <p className={styles.error} role="alert">No se pudo consultar la configuración del PIN. Recargá para volver a intentar.</p>
  }

  const status = !enabled
    ? 'PIN sin configurar en esta cuenta'
    : deviceAuthorized
      ? 'PIN activo · este equipo está autorizado'
      : 'PIN activo en tu cuenta · este equipo no está autorizado'

  return (
    <section className={styles.section} aria-labelledby="quick-pin-title">
      <div className={styles.panel}>
        <header className={styles.header}>
          <h2 id="quick-pin-title" className={styles.title}>
            {enabled ? 'Cambiar PIN de acceso rápido' : 'Configurar PIN de acceso rápido'}
          </h2>
        </header>

        <form className={styles.form} onSubmit={setup}>
          <div className={styles.field}>
            <label htmlFor="quick-pin-password">Contraseña actual</label>
            <span className={styles.hint}>La pedimos para confirmar que sos el titular de la cuenta.</span>
            <div className={styles.password}>
              <input
                id="quick-pin-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                placeholder="Ingresá tu contraseña actual"
                value={password}
                onChange={(event) => { setPassword(event.target.value); setError(''); setMessage('') }}
                disabled={saving}
              />
              <button type="button" onClick={() => setShowPassword((value) => !value)} aria-pressed={showPassword}>
                {showPassword ? 'Ocultar' : 'Mostrar'}
              </button>
            </div>
          </div>

          <hr className={styles.divider} />

          <div className={styles.pinField}>
            <span>{enabled ? 'Nuevo PIN (6 dígitos)' : 'PIN de acceso rápido (6 dígitos)'}</span>
            <span className={styles.hint}>Elegí 6 números fáciles de recordar.</span>
            <SixDigitPinInput label={enabled ? 'Nuevo PIN' : 'PIN'} value={pin} onChange={setPin} disabled={saving} />
          </div>

          <div className={styles.pinField}>
            <span>Confirmar PIN</span>
            <span className={styles.hint}>Volvé a escribir los mismos 6 números.</span>
            <SixDigitPinInput label="Confirmar PIN" value={confirmPin} onChange={setConfirmPin} disabled={saving} />
          </div>

          {mismatch && <p className={styles.error} role="alert">Los PIN no coinciden.</p>}
          {error && <p className={styles.error} role="alert">{error}</p>}
          {message && <p className={styles.success} role="status">{message}</p>}

          <button type="submit" className={styles.save} disabled={!canSave}>
            {saving ? 'Guardando…' : enabled ? 'Guardar nuevo PIN' : 'Activar acceso rápido'}
          </button>
        </form>

        {enabled && (
          <div className={styles.secondary}>
            {deviceAuthorized && (
              <button type="button" disabled={saving} onClick={revokeDevice}>
                Olvidar este dispositivo
              </button>
            )}
            <button type="button" className={styles.danger} disabled={saving} onClick={disable}>
              Desactivar acceso rápido
            </button>
          </div>
        )}

        <p className={`${styles.status} ${enabled ? styles.statusOn : ''}`} role="status">
          {status}
        </p>
      </div>

      <PinIllustration
        className={styles.illustration}
        digits={pin.filter(Boolean).length}
        locked={(complete && !mismatch) || (enabled && pin.every((digit) => !digit))}
      />
    </section>
  )
}
