# PREV-01 · Archivo de cotizaciones PREVIRED

**Estado: APTO PARA PRUEBA DE CARGA en código y pruebas; NO APTO con los datos actuales de Imaginadem SpA** (ver «Pendientes reales»). No está validado por Previred: no hay ninguna carga real documentada.

## Formato

- Previred, formato estándar de 105 campos, **versión 101 (noviembre 2026)**, en sus dos variantes:
  - largo fijo por posición: 861 posiciones por línea;
  - largo variable por separador «;».
- Es la versión vigente publicada el 11-11-2026. Reemplaza las referencias v96 y v95 indicadas en el pedido.
- Huellas SHA-256 de los PDF oficiales en `apps/api/src/previred/previred-format.ts`.
- Codificación ANSI y fin de línea CRLF.
- Línea 00 principal; línea 01 para movimientos de personal adicionales, inmediatamente después de la principal.

## Origen de los datos (sin recálculo)

Nóminas definitivas del empleador y mes: la regular más las correcciones cerradas. Las correcciones se guardan como diferencias por concepto y contrato, y su base reemplaza la regular.

Hay **una línea principal por trabajador**: el motor consolida sus contratos simultáneos con un tope conjunto.

Correspondencia entre campos y conceptos del motor:

| Campo | Contenido |
|---|---|
| 27 | Base topada del motor |
| 28 | AFP + comisión + **0,1 % de la Ley 21.735 a la cuenta individual** |
| 29 | SIS |
| 94 | Expectativa de vida |
| 95 | Rentabilidad protegida |
| 64 / 70 / 90 | Fonasa con distribución CCAF |
| 77–81 | Isapre: plan en UF (desde la afiliación de salud) y adicional |
| 100–102 | AFC |
| 96–98 | Mutual (71 si es ISL) |
| 18–22, 91 | Asignación familiar |
| 40–43 | APV |
| 30 | Cuenta 2 |
| 15–17, 92, 103–104 | Movimientos: contratación (1 o 7), retiro (2), licencia (3 o 6, con RIMA y pagadora), permiso sin goce (4) |

## Validaciones

Se aplica la Lógica de Validación v101 (tolerancia 0):
- Tablas de equivalencia, RUT con módulo 11, días y movimientos con sus fechas.
- Régimen AFP / IPS / SIP; Fonasa versus Isapre; CCAF y mutual coherentes con el empleador.
- Topes AFP/salud y AFC con la UF del último día del mes de devengo (verificado contra los Indicadores Previsionales de Previred); el tope IPS usa la del mes anterior.
- Cuadratura de cada cotización: base × tasa del motor = monto, sin tolerancia.

Cada incidencia indica el trabajador, el campo y el módulo donde se corrige. Nada se completa por defecto.

## Cuadratura

GPR → archivo → planillas registradas, por institución:
- Ley 21.735 separada.
- Diferencias individuales con causa y origen.
- Diferencia de las planillas declaradas o pagadas contra el archivo.
- Comparación con el mes anterior.

## Gestión y trazabilidad

**Menú:** Nómina → Archivo Previred (`/previred-file`).

1. Elegir empresa y período.
2. Revisar la nómina previsional y su validación.
3. Revisar la cuadratura.
4. Generar el archivo (una emisión con errores queda BLOQUEADA, sin archivo).
5. **Autorización por otra persona.** Se compara cuenta y RUN; quien generó el archivo no lo autoriza.
6. Descargar (solo después de autorizar; el archivo se verifica contra su huella).
7. Registrar las etapas con evidencia, en orden: CARGADO → ACEPTADO / OBSERVADO / RECHAZADO → DECLARADO (con montos de planilla) → PAGADO; también RECTIFICADO.

Generar el archivo no equivale a que Previred lo acepte. Si el período ya fue declarado o pagado, una nueva emisión es una **rectificación** con motivo obligatorio y la anterior se conserva.

Hay además una verificación local de cualquier archivo, sin envío a Previred.

## Permisos y roles

La migración `20261217090000_prev01_previred` no asigna ningún rol a personas.

- **Permisos:** `payroll.previred.view`, `.export` y `.register`; `.authorize` es un permiso de control, que el ADMIN legado no hereda.
- **Roles:** `PREVIRED_OPERATOR` y `PREVIRED_AUTHORIZER`, incompatibles entre sí.
- **Reversión validada:** `deploy/recuperacion/revertir_20261217090000_prev01_previred.sql` deja esquema y datos idénticos.

## Pruebas

- **Unitarias:** 15 del formato; 784 en la suite completa de la API.
- **E2E 54/54** en la copia temporal `gpr_prev_e2e`, con trabajadores ficticios que cubren:
  - AFP Habitat y PlanVital; Fonasa e Isapre con plan en UF;
  - licencias con RIMA y pagadora; permiso sin goce;
  - asignación familiar; APV;
  - contratación a plazo fijo en el mes; dos contratos simultáneos con retiro de uno;
  - corrección cerrada; Ley 21.735;
  - diferencia de redondeo inyectada; autorización por otra persona; descarga;
  - carga, aceptación, declaración y pago; rectificación; largo variable;
  - nóminas intactas (huella antes y después).

## Pendientes reales

### Ensayo en modo lectura con los datos de Imaginadem SpA (noviembre 2026), sobre una copia temporal

1. El empleador no tiene registrado el organismo de la Ley 16.744 (mutualidad o ISL). Se corrige en Empresas → Afiliaciones.
2. El RUT del empleador `76.123.456-7` no cumple el módulo 11; con ese número, el dígito verificador correcto es 0. Se corrige en Empresas → Datos del empleador. Afecta también al LRE.
3. Un trabajador tiene el sexo sin registrar.
4. **Renta imponible sobre el tope:** el motor topó con la UF del 30-11 (3.716.591) y no con la del 31-10 (3.712.287). Previred valida el tope con la UF del último día del mes anterior. Corregirlo exige cambiar el cálculo y recalcular, y eso requiere autorización.
5. La Corrección N°1 está APROBADA pero no cerrada; no integra la nómina previsional.

### Datos que GPR no registra

- **Tipo de trabajador (pensionado o exento):** se informa 0, de forma coherente con el cálculo.
- **N° de FUN de Isapre:** queda en blanco, con advertencia.
- **Distribución Fonasa/CCAF:** se requiere el parámetro legal `CCAF_COTIZACION_NO_AFILIADOS_ISAPRE_PCT` para trabajadores Fonasa de empresas con CCAF. Hoy no está cargado; la prueba usó 0,6 % solo en la copia temporal.

### Por confirmar en la primera carga de prueba

- Tildes en nombres.
- Configuración del centro de costos en Previred.
- Contenido exacto de la línea 01.

### Sin cubrir

- Régimen IPS (ex cajas).
- Trabajo pesado (GPR no calcula su cotización).
- APVC y afiliado voluntario.
- Gratificaciones con tipo de pago 02.
