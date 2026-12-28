"use client"

import { useState, useEffect, useCallback } from "react"
import { Building2, MapPin, Globe, Phone, Mail, FileText, Upload, Hash, FileCode, Loader2, Lock } from "@/src/shared/components/icons"
import { toast } from "sonner"
import { Header } from "@/src/shared/components/Header"
import { ImageDropPasteArea } from "@/src/shared/components/ImageDropPasteArea"
import { Input } from "@/components/ui/input"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Field,
  FieldLabel,
  FieldGroup,
  FieldSet,
} from "@/components/ui/field"
import { useAuthStore } from "@/src/features/auth/store/auth.store"
import { API_BASE_URL } from "@/src/shared/config/api"
import styles from "./BusinessConfigPage.module.css"  
import { QuickPinSettings } from "@/src/features/auth/components/QuickPinSettings"

type ConfigTab = "business" | "security"

export default function BusinessConfigPage() {
  const { accessToken } = useAuthStore()
  const [activeTab, setActiveTab] = useState<ConfigTab>("security")
  const [companyId, setCompanyId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [isSaving, setIsSaving] = useState(false)
  const [logoPreview, setLogoPreview] = useState<string | null>(null)
  const [uploadingLogo, setUploadingLogo] = useState(false)
  const [saveSuccess, setSaveSuccess] = useState(false)

  const [formData, setFormData] = useState({
    slug: "",
    legalName: "",
    tradeName: "",
    taxId: "",
    address: "",
    city: "",
    state: "",
    phone: "",
    email: "",
    economicActivity: "",
    emissionPoint: "001-001",
    logoUrl: "",
    stampNumber: "",
    stampStartDate: "",
  })

  // Fetch company data from backend
  const fetchCompany = useCallback(async () => {
    if (!accessToken) return
    setLoading(true)
    try {
      const res = await fetch(`${API_BASE_URL}/companies`, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      })
      if (!res.ok) throw new Error("Error al obtener los datos de la empresa")
      
      const data = await res.json()
      const companies = data.items || data
      
      if (companies && companies.length > 0) {
        const comp = companies[0]
        setCompanyId(comp.id)
        setFormData({
          slug: comp.slug || "",
          legalName: comp.legalName || "",
          tradeName: comp.tradeName || "",
          taxId: comp.taxId || "",
          address: comp.address || "",
          city: comp.city || "",
          state: comp.state || "",
          phone: comp.phone || "",
          email: comp.email || "",
          economicActivity: comp.economicActivity || "",
          emissionPoint: comp.emissionPoint || "001-001",
          logoUrl: comp.logoUrl || "",
          stampNumber: comp.stampNumber || "",
          stampStartDate: comp.stampStartDate ? comp.stampStartDate.split("T")[0] : "",
        })
        if (comp.logoUrl) {
          setLogoPreview(comp.logoUrl)
        }
      }
    } catch (err: any) {
      toast.error(err.message || "Error al cargar la configuración")
    } finally {
      setLoading(false)
    }
  }, [accessToken])

  useEffect(() => {
    fetchCompany()
  }, [fetchCompany])

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target
    setFormData((prev) => ({ ...prev, [name]: value }))
  }

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!accessToken) return
    setIsSaving(true)

    const rawSlug = formData.slug.trim()
    const baseSource = rawSlug || formData.tradeName.trim() || formData.legalName.trim()
    const normalizedSlug = baseSource
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/^https?:\/\//i, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")

    if (!normalizedSlug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(normalizedSlug)) {
      toast.error("Ingresá un identificador único válido (ej: mi-empresa)")
      setIsSaving(false)
      return
    }

    const payload = {
      slug: normalizedSlug,
      legalName: formData.legalName.trim(),
      tradeName: formData.tradeName?.trim() || null,
      taxId: formData.taxId.trim(),
      address: formData.address.trim(),
      city: formData.city.trim(),
      state: formData.state?.trim() || null,
      phone: formData.phone?.trim() || null,
      email: formData.email?.trim() || null,
      economicActivity: formData.economicActivity?.trim() || null,
      emissionPoint: formData.emissionPoint || "001-001",
      logoUrl: formData.logoUrl?.trim() || null,
      stampNumber: formData.stampNumber?.trim() || null,
      stampStartDate: formData.stampStartDate ? new Date(formData.stampStartDate).toISOString() : null,
    }

    try {
      let res
      if (companyId) {
        // Update
        res = await fetch(`${API_BASE_URL}/companies/${companyId}`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify(payload),
        })
      } else {
        // Create
        res = await fetch(`${API_BASE_URL}/companies`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify(payload),
        })
      }

      if (!res.ok) {
        const errorData = await res.json()
        throw new Error(errorData.message || "Error al guardar los cambios")
      }

      const savedComp = await res.json()
      setCompanyId(savedComp.id)
      toast.success("Configuración de negocio guardada exitosamente")
      setSaveSuccess(true)
      setTimeout(() => {
        setSaveSuccess(false)
      }, 2000)
      fetchCompany()
    } catch (err: any) {
      toast.error(err.message || "Error al guardar cambios")
    } finally {
      setIsSaving(false)
    }
  }

  const handleReset = () => {
    fetchCompany()
    toast.info("Formulario restablecido a los valores guardados")
  }

  const handleLogoUpload = async (file: File) => {
    setUploadingLogo(true)
    const uploadData = new FormData()
    uploadData.append("file", file)
    try {
      const res = await fetch(`${API_BASE_URL}/upload`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        body: uploadData,
      })
      if (!res.ok) throw new Error("Error al subir la imagen")
      const data = await res.json()
      setLogoPreview(data.url)
      setFormData((prev) => ({ ...prev, logoUrl: data.url }))
      toast.success("Logo subido exitosamente")
    } catch (err: any) {
      toast.error(err.message || "Error al subir el logo")
    } finally {
      setUploadingLogo(false)
    }
  }

  if (loading) {
    return (
      <div className={styles.page}>
        <Header title="Configuración" />
        <div className={styles.loadingContainer}>
          <Loader2 className="w-7 h-7 animate-spin text-primary" />
          <span>Cargando configuración...</span>
        </div>
      </div>
    )
  }

  return (
    <div className={styles.page}>
      <Header title="Configuración" />
      <div className={styles.container}>
        <div className={styles.topBar}>
          <div className={styles.tabsBar} role="tablist" aria-label="Secciones de configuración">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "security"}
              className={`${styles.tabBtn} ${activeTab === "security" ? styles.tabBtnActive : ""}`}
              onClick={() => setActiveTab("security")}
            >
              <Lock size={15} />
              Inicio de sesión rápido
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "business"}
              className={`${styles.tabBtn} ${activeTab === "business" ? styles.tabBtnActive : ""}`}
              onClick={() => setActiveTab("business")}
            >
              <Building2 size={15} />
              Mi Negocio
            </button>
          </div>

          {activeTab === "business" && (
            <span className={styles.devBadge}>En Desarrollo</span>
          )}
        </div>

        <div className={styles.tabContent}>
          {activeTab === "business" ? (
            <div className={styles.devOverlayWrapper}>
              <form
                id="business-config-form"
                onSubmit={handleSave}
                className={`${styles.form} ${styles.devBlurred}`}
                aria-hidden="true"
              >
                <fieldset disabled className={styles.disabledFieldset}>
                  <div className={styles.formGrid}>
          {/* Left Column: General Info & Location */}
          <div className={styles.leftColumn}>
            {/* Section: Información General */}
            <Card className={styles.card}>
              <CardHeader className={styles.cardHeader}>
                <CardTitle className={styles.cardTitle}>
                  <Building2 className="w-5 h-5" style={{ color: "var(--primary)" }} />
                  Información General
                </CardTitle>
                <CardDescription className={styles.cardDescription}>Datos básicos y fiscales del establecimiento.</CardDescription>
              </CardHeader>
              <CardContent className={styles.cardContent}>
                <FieldSet className={styles.fieldsGrid}>
                  <Field className={styles.formRow}>
                    <FieldLabel htmlFor="tradeName" className={styles.label}>Nombre Comercial *</FieldLabel>
                    <Input
                      id="tradeName"
                      name="tradeName"
                      value={formData.tradeName}
                      onChange={handleInputChange}
                      className={styles.input}
                      placeholder="Ej. Mi Tiendita"
                    />
                  </Field>

                  <Field className={styles.formRow}>
                    <FieldLabel htmlFor="legalName" className={styles.label}>Razón Social *</FieldLabel>
                    <Input
                      id="legalName"
                      name="legalName"
                      value={formData.legalName}
                      onChange={handleInputChange}
                      className={styles.input}
                      required
                      placeholder="Ej. Comercial Pérez S.A."
                    />
                  </Field>

                  <Field className={styles.formRow}>
                    <FieldLabel htmlFor="taxId" className={styles.label}>RUC / ID Tributaria *</FieldLabel>
                    <Input
                      id="taxId"
                      name="taxId"
                      value={formData.taxId}
                      onChange={handleInputChange}
                      className={styles.input}
                      required
                      placeholder="Ej. 80012345-6"
                    />
                  </Field>

                  <Field className={styles.formRow}>
                    <FieldLabel htmlFor="slug" className={styles.label}>Identificador único (Slug) *</FieldLabel>
                    <div className={styles.inputWrapper}>
                      <Globe className={styles.inputIcon} size={16} />
                      <Input
                        id="slug"
                        name="slug"
                        type="text"
                        value={formData.slug}
                        onChange={handleInputChange}
                        className={`${styles.input} ${styles.inputWithIcon}`}
                        required
                        placeholder="mi-empresa"
                      />
                    </div>
                  </Field>

                  <Field className={styles.formRow}>
                    <FieldLabel htmlFor="email" className={styles.label}>Correo Electrónico</FieldLabel>
                    <div className={styles.inputWrapper}>
                      <Mail className={styles.inputIcon} size={16} />
                      <Input
                        id="email"
                        name="email"
                        type="email"
                        value={formData.email}
                        onChange={handleInputChange}
                        className={`${styles.input} ${styles.inputWithIcon}`}
                        placeholder="contacto@negocio.com"
                      />
                    </div>
                  </Field>

                  <Field className={styles.formRow}>
                    <FieldLabel htmlFor="phone" className={styles.label}>Teléfono</FieldLabel>
                    <div className={styles.inputWrapper}>
                      <Phone className={styles.inputIcon} size={16} />
                      <Input
                        id="phone"
                        name="phone"
                        value={formData.phone}
                        onChange={handleInputChange}
                        className={`${styles.input} ${styles.inputWithIcon}`}
                        placeholder="+595215551234"
                      />
                    </div>
                  </Field>
                </FieldSet>
              </CardContent>
            </Card>

            {/* Section: Ubicación */}
            <Card className={styles.card}>
              <CardHeader className={styles.cardHeader}>
                <CardTitle className={styles.cardTitle}>
                  <MapPin className="w-5 h-5" style={{ color: "var(--primary)" }} />
                  Ubicación
                </CardTitle>
                <CardDescription className={styles.cardDescription}>Dirección física de la sucursal principal.</CardDescription>
              </CardHeader>
              <CardContent className={styles.cardContent}>
                <FieldSet className={styles.fieldsGrid}>
                  <Field className={styles.formRow}>
                    <FieldLabel htmlFor="address" className={styles.label}>Dirección *</FieldLabel>
                    <Input
                      id="address"
                      name="address"
                      value={formData.address}
                      onChange={handleInputChange}
                      className={styles.input}
                      required
                      placeholder="Calle, Número, Barrio"
                    />
                  </Field>

                  <Field className={styles.formRow}>
                    <FieldLabel htmlFor="city" className={styles.label}>Ciudad *</FieldLabel>
                    <Input
                      id="city"
                      name="city"
                      value={formData.city}
                      onChange={handleInputChange}
                      className={styles.input}
                      required
                      placeholder="Ej. Asunción"
                    />
                  </Field>

                  <Field className={styles.formRow}>
                    <FieldLabel htmlFor="state" className={styles.label}>Provincia / Estado</FieldLabel>
                    <Input
                      id="state"
                      name="state"
                      value={formData.state}
                      onChange={handleInputChange}
                      className={styles.input}
                      placeholder="Ej. Central"
                    />
                  </Field>

                  <Field className={styles.formRow}>
                    <FieldLabel className={styles.label}>País</FieldLabel>
                    <Input
                      value="Paraguay"
                      className={styles.input}
                      disabled
                      style={{ opacity: 0.7, cursor: "not-allowed" }}
                    />
                  </Field>
                </FieldSet>
              </CardContent>
            </Card>
          </div>

          {/* Right Column: Logo and economicActivity/Facturación */}
          <div className={styles.rightColumn}>
            {/* Logo Card */}
            <Card className={styles.card}>
              <CardHeader className={styles.cardHeader}>
                <CardTitle className={styles.cardTitle}>Logo del Negocio</CardTitle>
                <CardDescription className={styles.cardDescription}>Aparecerá en los recibos.</CardDescription>
              </CardHeader>
              <CardContent className={styles.cardContent}>
                <ImageDropPasteArea className={styles.logoWrapper} onImage={handleLogoUpload} disabled={uploadingLogo}>
                  <div className={styles.logoBox}>
                    {uploadingLogo ? (
                      <div className={styles.uploadPlaceholder}>
                        <Loader2 className="w-8 h-8 animate-spin text-primary" />
                        <span>Subiendo...</span>
                      </div>
                    ) : logoPreview ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={logoPreview} alt="Logo preview" className={styles.logoImage} />
                    ) : (
                      <div className={styles.uploadPlaceholder}>
                        <Building2 className="w-10 h-10 text-primary" style={{ color: "var(--primary)", opacity: 0.8 }} />
                        <span>Subir Logo</span>
                      </div>
                    )}
                    <label className={styles.uploadOverlay} style={{ pointerEvents: uploadingLogo ? "none" : "auto" }}>
                      <Upload className="w-4 h-4" />
                      {uploadingLogo ? "Subiendo..." : "Cambiar"}
                      <input type="file" accept="image/png, image/jpeg, image/webp" className={styles.fileInput} disabled={uploadingLogo} />
                    </label>
                  </div>
                  <p className={styles.logoHint}>
                    Formatos: JPG, PNG o WebP. Máximo 5 MB. Arrastrá una imagen o pegala aquí con Ctrl+V.
                  </p>
                </ImageDropPasteArea>
              </CardContent>
            </Card>

            {/* Section: Actividad Económica y Facturación */}
            <Card className={styles.card}>
              <CardHeader className={styles.cardHeader}>
                <CardTitle className={styles.cardTitle}>
                  <FileCode className="w-5 h-5 text-primary" style={{ color: "var(--primary)" }} />
                  Facturación y Actividad
                </CardTitle>
                <CardDescription className={styles.cardDescription}>Configuración de comprobantes y datos fiscales.</CardDescription>
              </CardHeader>
              <CardContent className={styles.cardContent}>
                <FieldSet className={styles.fieldsGrid}>
                  <Field className={styles.formRow} style={{ alignItems: "start" }}>
                    <FieldLabel htmlFor="economicActivity" className={styles.label} style={{ marginTop: "0.5rem" }}>Actividad Económica</FieldLabel>
                    <div className={styles.inputWrapper}>
                      <FileText className={styles.inputIcon} size={16} style={{ top: "0.75rem" }} />
                      <textarea
                        id="economicActivity"
                        name="economicActivity"
                        value={formData.economicActivity}
                        onChange={handleInputChange}
                        className={`${styles.input} ${styles.inputWithIcon} ${styles.textarea}`}
                        rows={2}
                        placeholder="Venta de suministros de oficina y consultoría tecnológica avanzada."
                      />
                    </div>
                  </Field>

                  <Field className={styles.formRow}>
                    <FieldLabel htmlFor="emissionPoint" className={styles.label}>Punto de Emisión *</FieldLabel>
                    <div className={styles.inputWrapper}>
                      <Hash className={styles.inputIcon} size={16} />
                      <Input
                        id="emissionPoint"
                        name="emissionPoint"
                        value={formData.emissionPoint}
                        onChange={handleInputChange}
                        className={`${styles.input} ${styles.inputWithIcon}`}
                        required
                        placeholder="Ej. 001"
                      />
                    </div>
                  </Field>

                  <Field className={styles.formRow}>
                    <FieldLabel htmlFor="stampNumber" className={styles.label}>Nro de Timbrado</FieldLabel>
                    <div className={styles.inputWrapper}>
                      <Hash className={styles.inputIcon} size={16} />
                      <Input
                        id="stampNumber"
                        name="stampNumber"
                        value={formData.stampNumber}
                        onChange={handleInputChange}
                        className={`${styles.input} ${styles.inputWithIcon}`}
                        placeholder="Ej. 1134567890"
                      />
                    </div>
                  </Field>



                </FieldSet>
              </CardContent>
            </Card>
          </div>
                  </div>
                </fieldset>
              </form>
              <div className={styles.devOverlay}>
                <div className={styles.devNoticeCard}>
                  <span className={styles.devBadge}>En Desarrollo</span>
                  <h3 className={styles.devNoticeTitle}>Configuración de Mi Negocio</h3>
                  <p className={styles.devNoticeText}>
                    Esta sección se encuentra en desarrollo y estará disponible próximamente.
                  </p>
                </div>
              </div>
            </div>
          ) : (
            <div className={styles.securityPanel}>
              <QuickPinSettings />
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
