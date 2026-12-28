export interface PageHelpEntry {
  title: string
  objective: string
  howToUse: string[]
  benefits: string[]
  tip?: string
}

export const DEFAULT_PAGE_HELP: PageHelpEntry = {
  title: "PosEngine",
  objective:
    "Esta sección forma parte del sistema de gestión comercial y punto de venta PosEngine para administrar tu negocio desde un solo lugar.",
  howToUse: [
    "Usá el menú lateral izquierdo para moverte entre ventas, productos, stock, clientes, proveedores, caja y reportes.",
    "Presioná el ícono de teclado en la barra superior (o Ctrl + /) para ver todos los atajos rápidos.",
    "Si necesitás ayuda adicional, ingresá a la sección Ayuda y soporte desde el menú lateral.",
  ],
  benefits: [
    "Centraliza la operación diaria del local con datos actualizados en tiempo real.",
    "Reduce errores manuales en cobros, stock y cierres de caja.",
  ],
}

export const PAGE_HELP_MAP: Record<string, PageHelpEntry> = {
  "/dashboard": {
    title: "Panel principal (Dashboard)",
    objective:
      "Resumir en un vistazo cómo va tu negocio hoy y este mes: ventas, ganancia estimada, caja, cuentas pendientes y productos con movimiento.",
    howToUse: [
      "Revisá las tarjetas de arriba para comparar ventas de hoy contra ayer, ver el ticket promedio, el estado de la caja y la ganancia estimada del mes.",
      "Usá las tarjetas de cuentas y compras para saltar directo a Cobro de deudas o al Historial de compras.",
      "Consultá la evolución de los últimos 7 días, los productos más vendidos del mes y las alertas de stock bajo, estancado o pedidos por clientes.",
    ],
    benefits: [
      "Concentra la información clave del negocio sin tener que recorrer varias pantallas.",
      "Te avisa rápido qué cobrar, qué pagar y qué mercadería reponer.",
    ],
    tip: "La app abre directo en el Punto de venta (POS). Podés venir acá cuando quieras desde el menú o con Ctrl + D.",
  },
  "/dashboard/sales/pos": {
    title: "Punto de venta (POS)",
    objective:
      "Registrar ventas rápidas al contado o a crédito con cálculo automático del total y del vuelto.",
    howToUse: [
      "Apretá F2 o el botón Agregar producto para buscar por nombre, SKU o código de barras.",
      "Ajustá las cantidades (enteros para unidades o decimales para kg/litros) y verificá el total grande en Gs. arriba.",
      "Elegí el cliente con F8 (por defecto Consumidor Final) y alterná Contado / Crédito con F9.",
      "Apretá F12 o el botón Cobrar, ingresá con cuánto paga el cliente para ver el vuelto y confirmá la venta.",
    ],
    benefits: [
      "Cobrar más rápido y sin sumar a mano ni equivocarte en el vuelto.",
      "Descuenta el stock y suma el ingreso en la caja activa de forma automática.",
    ],
    tip: "Podés operar casi toda la venta usando solo el teclado: F2, F8, F9 y F12.",
  },
  "/dashboard/sales": {
    title: "Punto de venta (POS)",
    objective:
      "Registrar ventas rápidas al contado o a crédito con cálculo automático del total y del vuelto.",
    howToUse: [
      "Apretá F2 o el botón Agregar producto para buscar por nombre, SKU o código de barras.",
      "Ajustá las cantidades y revisá el total destacado en Gs. en la parte superior.",
      "Usá F8 para asignar un cliente y F9 para cambiar entre Contado y Crédito.",
      "Apretá F12 o Cobrar para confirmar la operación y calcular el vuelto.",
    ],
    benefits: [
      "Agiliza la atención en mostrador y evita errores de cálculo.",
      "Actualiza automáticamente tu inventario y tu sesión de caja.",
    ],
  },
  "/dashboard/sales/history": {
    title: "Historial de ventas",
    objective:
      "Consultar todas las ventas realizadas, revisar sus detalles, emitir comprobantes internos o gestionar anulaciones.",
    howToUse: [
      "Buscá por nombre de cliente o ID de venta y filtrá por estado (Completada / Anulada) o rango de fechas.",
      "Hacé clic en el ícono de ojo de una fila para abrir el detalle completo de los productos vendidos.",
      "Desde el detalle podés emitir o reimprimir un comprobante interno en PDF o anular la venta si corresponde.",
    ],
    benefits: [
      "Te da respaldo y trazabilidad de cada venta cuando un cliente consulta o reclama.",
      "Facilita el control diario y la revisión de ventas a crédito pendientes.",
    ],
  },
  "/dashboard/sales/returns": {
    title: "Devoluciones",
    objective:
      "Espacio reservado para administrar devoluciones de ventas y sus ajustes de stock y caja.",
    howToUse: [
      "Esta sección se encuentra actualmente en desarrollo.",
      "Mientras tanto, podés revisar ventas anteriores desde Historial de ventas.",
    ],
    benefits: [
      "Permitirá controlar cambios y devoluciones con impacto automático en el inventario.",
      "Mantendrá ordenado el historial financiero del negocio.",
    ],
  },
  "/dashboard/purchases/new": {
    title: "Registrar compra",
    objective:
      "Cargar las facturas de mercadería comprada a tus proveedores para reponer stock y registrar costos.",
    howToUse: [
      "Seleccioná el proveedor, el número de factura y el tipo de pago (Contado o Crédito).",
      "Buscá y agregá los productos comprados indicando cantidad y costo unitario.",
      "Verificá el total de la factura y confirmá la carga para sumar la mercadería al inventario.",
    ],
    benefits: [
      "Aumenta el stock y actualiza tus costos de referencia en un solo paso.",
      "Dejar las compras registradas te permite ver márgenes reales de ganancia en Reportes.",
    ],
  },
  "/dashboard/purchases/history": {
    title: "Historial de compras",
    objective:
      "Revisar las compras cargadas a proveedores, filtrarlas y consultar su estado de pago o devolución.",
    howToUse: [
      "Filtrá por factura, proveedor, RUC, estado, tipo de pago (Contado / Crédito) o fechas.",
      "Hacé clic en el ícono de ojo para abrir el detalle de la compra y sus ítems.",
      "Desde el detalle podés consultar saldos y gestionar las opciones habilitadas para esa factura.",
    ],
    benefits: [
      "Te ayuda a controlar cuánto y cuándo compraste a cada proveedor.",
      "Facilita verificar facturas antes de pagar o reponer mercadería.",
    ],
  },
  "/dashboard/products": {
    title: "Productos",
    objective:
      "Administrar tu catálogo completo de mercadería: precios, costos, unidades, códigos e imágenes.",
    howToUse: [
      "Buscá cualquier producto por nombre, SKU o código de barras desde la barra superior.",
      "Usá Nuevo producto para cargar un artículo con precio público, mayorista, costo, stock mínimo y foto.",
      "Desde el botón Solicitados anotá productos que los clientes piden pero todavía no vendés; luego podés crearlos directo desde ahí.",
      "En cada fila usá el menú de tres puntos para editar, activar/desactivar o eliminar.",
    ],
    benefits: [
      "Mantiene precios, fotos y códigos ordenados para vender y etiquetar sin confusiones.",
      "El registro de Solicitados te ayuda a decidir qué nueva mercadería conviene traer.",
    ],
    tip: "Si un producto se vende por peso o volumen, elegí kg, g, l o ml para poder cargar decimales en el POS.",
  },
  "/dashboard/categories": {
    title: "Categorías",
    objective:
      "Organizar tus productos en familias principales para mantener el catálogo ordenado y facilitar los reportes.",
    howToUse: [
      "Creá categorías principales (por ejemplo: Bebidas, Limpieza, Ferretería).",
      "Desplegá una categoría para ver, crear, editar o eliminar sus subcategorías asociadas.",
      "Usá el buscador para encontrar rápido una categoría o subcategoría específica.",
    ],
    benefits: [
      "Ordena el catálogo cuando tenés cientos o miles de productos.",
      "Permite analizar qué rubros generan más ingresos en Reportes.",
    ],
  },
  "/dashboard/subcategories": {
    title: "Subcategorías",
    objective:
      "Clasificar los productos dentro de cada categoría principal para filtrar y organizar mejor el inventario.",
    howToUse: [
      "Filtrá por categoría principal o buscá por nombre para revisar las subcategorías existentes.",
      "Hacé clic en Nueva subcategoría para agregar una nueva dentro de la categoría que elijas.",
      "Usá los íconos de editar o eliminar en cada fila para mantener la lista al día.",
    ],
    benefits: [
      "Agiliza la búsqueda y el mantenimiento de catálogos grandes.",
      "Ayuda a agrupar líneas de productos similares con claridad.",
    ],
  },
  "/dashboard/inventory/subcategories": {
    title: "Subcategorías",
    objective:
      "Clasificar los productos dentro de cada categoría principal para filtrar y organizar mejor el inventario.",
    howToUse: [
      "Filtrá por categoría principal o buscá por nombre para revisar las subcategorías existentes.",
      "Hacé clic en Nueva subcategoría para agregar una nueva dentro de la categoría que elijas.",
      "Usá los íconos de editar o eliminar en cada fila para mantener la lista al día.",
    ],
    benefits: [
      "Agiliza la búsqueda y el mantenimiento de catálogos grandes.",
      "Ayuda a agrupar líneas de productos similares con claridad.",
    ],
  },
  "/dashboard/stock": {
    title: "Gestión de stock",
    objective:
      "Controlar existencias actuales frente al stock mínimo y realizar ajustes manuales de entrada o salida.",
    howToUse: [
      "Cambiá entre Todos, Stock Bajo y Stock Normal para enfocarte en los productos que necesitan reposición.",
      "Buscá un producto por nombre o código para verificar su cantidad disponible.",
      "Usá los botones Entrada o Salida para registrar ajustes manuales (por ejemplo: mercadería dañada o conteo físico).",
    ],
    benefits: [
      "Evita perder ventas por falta de mercadería detectando faltantes a tiempo.",
      "Deja cada ajuste manual registrado para que nunca se pierda el rastro del stock.",
    ],
  },
  "/dashboard/stock/history": {
    title: "Historial de stock",
    objective:
      "Ver la trazabilidad completa de cada movimiento de inventario: cuánto había antes, cuánto cambió y cuánto quedó.",
    howToUse: [
      "Buscá por producto, SKU o nota, y filtrá por tipo de movimiento (Inicial, Compra, Venta, Manual).",
      "Acotá por rango de fechas para auditar un día o semana específica.",
      "Revisá las columnas Cantidad, Antes y Después junto al Detalle para entender el origen de cada cambio.",
    ],
    benefits: [
      "Permite explicar al instante cualquier diferencia en el conteo de mercadería.",
      "Asegura transparencia total en entradas, salidas, ventas y compras.",
    ],
  },
  "/dashboard/clients": {
    title: "Clientes",
    objective:
      "Administrar tu cartera de clientes, sus datos de contacto/facturación y sus cuentas de crédito.",
    howToUse: [
      "Buscá clientes por nombre, CI, RUC o teléfono y filtrá por Todo crédito, Con crédito o Sin crédito.",
      "Usá Nuevo cliente para registrar sus datos y, si corresponde, habilitar crédito con un límite máximo en Gs.",
      "Revisá en cada fila el límite, la deuda total y el crédito disponible; usá los íconos de acción para ver, editar o eliminar.",
    ],
    benefits: [
      "Controla cuánto puede deber cada cliente para evitar pasarse del límite acordado.",
      "Acelera las ventas a crédito y la emisión de comprobantes con los datos ya guardados.",
    ],
  },
  "/dashboard/clients/payments": {
    title: "Cobro de deudas",
    objective:
      "Registrar pagos a cuenta de clientes con crédito, descontando automáticamente de sus ventas pendientes más antiguas (FIFO).",
    howToUse: [
      "Buscá y seleccioná el cliente deudor para ver su deuda actual y sus ventas pendientes.",
      "Ingresá el monto que paga, elegí el medio de pago y agregá una nota si lo necesitás.",
      "Confirmá el pago para actualizar la deuda del cliente; si hubo un error, podés anular el pago desde su historial.",
    ],
    benefits: [
      "Evita llevar cuentas fiadas en cuadernos o perder seguimiento de saldos.",
      "Calcula y distribuye el abono automáticamente sin errores manuales.",
    ],
  },
  "/dashboard/suppliers": {
    title: "Proveedores",
    objective:
      "Mantener una agenda ordenada de proveedores con RUC, teléfono y dirección para usarlos al cargar compras.",
    howToUse: [
      "Buscá un proveedor por nombre o RUC desde la barra superior.",
      "Usá Nuevo proveedor para registrar un proveedor (nombre y RUC son obligatorios).",
      "Editá o eliminá registros desde los íconos al final de cada fila.",
    ],
    benefits: [
      "Acelera el registro de facturas en Compras.",
      "Mantiene los datos de contacto a mano cuando necesitás hacer pedidos.",
    ],
  },
  "/dashboard/cash": {
    title: "Caja",
    objective:
      "Gestionar la apertura, los movimientos de efectivo, la conciliación de pagos y el cierre diario del turno.",
    howToUse: [
      "Abrí la caja indicando el monto inicial de efectivo en gaveta.",
      "Durante el turno, registrá ingresos o egresos manuales (gastos chicos, retiros, refuerzos).",
      "Si quedan pagos pendientes de conciliación, clasificalos desde el botón de conciliación (también accesible al cerrar).",
      "Al finalizar el día, ingresá el monto contado y cerrá la caja para ver el sobrante o faltante.",
    ],
    benefits: [
      "Asegura que el dinero real en caja coincida con las ventas y compras del sistema.",
      "Detecta diferencias en el momento del cierre en vez de días después.",
    ],
    tip: "Si el botón Cerrar caja está bloqueado por pagos sin conciliar, usá el botón Ir a conciliar pagos dentro del mismo modal.",
  },
  "/dashboard/cash/history": {
    title: "Historial de caja",
    objective:
      "Consultar mes por mes todas las sesiones de caja cerradas y abiertas con sus totales y diferencias.",
    howToUse: [
      "Usá las flechas junto al mes para navegar entre períodos anteriores y el actual.",
      "Revisá el resumen superior de sesiones, ventas y compras acumuladas del mes.",
      "Compará Esperado vs Contado y la columna Diferencia en cada fila para auditar tus cierres.",
    ],
    benefits: [
      "Te da visibilidad histórica de la salud financiera y el orden de tus arqueos.",
      "Facilita revisar fechas pasadas ante cualquier duda contable.",
    ],
  },
  "/dashboard/reports": {
    title: "Reportes y análisis",
    objective:
      "Convertir tus ventas y stock en información clara para decidir qué reponer, qué promocionar y cuánto ganás.",
    howToUse: [
      "Elegí la pestaña Más y menos vendidos para ver el ranking de productos por unidades e ingresos.",
      "Entrá a Stock estancado para detectar productos con existencias paradas hace 30, 60 o 90 días y cuánto capital representan.",
      "Usá Resumen y rentabilidad para consultar facturación, costo estimado, ganancia bruta, margen y exportar a CSV.",
    ],
    benefits: [
      "Identifica qué productos dejan más ganancia y cuáles te tienen plata inmovilizada.",
      "Te ayuda a comprar mejor y mejorar los resultados del negocio con datos reales.",
    ],
  },
  "/dashboard/printing/internal-receipts": {
    title: "Comprobantes internos",
    objective:
      "Emitir, consultar, imprimir o anular comprobantes administrativos en PDF vinculados a ventas.",
    howToUse: [
      "Filtrá por estado (Todos, Activos, Anulados) o rango de fechas.",
      "Usá Emitir comprobante para generar un nuevo PDF a partir de una venta registrada.",
      "En cada fila podés abrir la vista previa para imprimir/descargar, hacer impresión rápida, anular o eliminar.",
    ],
    benefits: [
      "Entrega un respaldo prolijo y numerado al cliente en segundos.",
      "Conserva el historial de comprobantes emitidos para futuras reimpresiones.",
    ],
  },
  "/dashboard/printing/labels": {
    title: "Etiquetas de productos",
    objective:
      "Diseñar e imprimir planchas de etiquetas con nombre, precio y código de barras listas para góndolas o productos.",
    howToUse: [
      "Buscá y agregá los productos que querés etiquetar indicando cuántas copias necesitás de cada uno.",
      "Elegí el formato: chicas (60 por hoja) o grandes (20 por hoja).",
      "Revisá la vista previa de la hoja y enviá a imprimir.",
    ],
    benefits: [
      "Ahorra papel organizando automáticamente varias etiquetas por hoja.",
      "Mantiene precios y códigos legibles y profesionales en todo el local.",
    ],
  },
  "/dashboard/printing/invoices": {
    title: "Facturas",
    objective:
      "Sección destinada a la emisión e impresión de facturas legales.",
    howToUse: [
      "Esta sección se encuentra preparada para futuras integraciones de facturación fiscal.",
      "Mientras tanto, podés emitir comprobantes de control interno desde Comprobantes internos.",
    ],
    benefits: [
      "Centralizará la documentación fiscal junto a tus ventas.",
      "Evitará cargar los mismos datos dos veces en sistemas separados.",
    ],
  },
  "/dashboard/businessConfig": {
    title: "Configuración",
    objective:
      "Administrar el PIN de acceso rápido de este equipo y revisar las futuras opciones de configuración del negocio.",
    howToUse: [
      "En Inicio de sesión rápido, ingresá tu contraseña actual y definí un PIN de 6 dígitos (repitiéndolo para confirmar).",
      "Una vez activado, este dispositivo queda autorizado para entrar más rápido sin escribir correo y contraseña cada vez.",
      "La pestaña Mi Negocio está marcada como En Desarrollo para futuras configuraciones comerciales.",
    ],
    benefits: [
      "Agiliza el inicio de sesión diario en la computadora del mostrador.",
      "Mantiene protegida la cuenta con confirmación mediante contraseña.",
    ],
  },
  "/dashboard/help": {
    title: "Ayuda y soporte",
    objective:
      "Reunir guías generales, atajos de teclado y canales de soporte para resolver dudas sobre PosEngine.",
    howToUse: [
      "Revisá las secciones de ayuda disponibles cuando necesites repasar un proceso.",
      "En cualquier pantalla de la app podés hacer clic en el botón ? de la barra superior para ver la guía específica de esa sección.",
    ],
    benefits: [
      "Facilita aprender a usar el sistema sin depender de memoria.",
      "Resuelve dudas comunes en segundos desde la propia aplicación.",
    ],
  },
}

export function resolvePageHelp(pathname: string | null | undefined): PageHelpEntry {
  const normalized = (pathname ?? "").replace(/\/+$/, "") || "/dashboard"

  if (PAGE_HELP_MAP[normalized]) {
    return PAGE_HELP_MAP[normalized]
  }

  let bestMatchKey = ""
  for (const key of Object.keys(PAGE_HELP_MAP)) {
    if (key === "/dashboard") continue
    if (normalized.startsWith(`${key}/`) && key.length > bestMatchKey.length) {
      bestMatchKey = key
    }
  }

  return bestMatchKey ? PAGE_HELP_MAP[bestMatchKey] : DEFAULT_PAGE_HELP
}
