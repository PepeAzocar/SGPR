# GPR · CT-02 · Conceptos remuneracionales representativos (Código del Trabajo), LRE y Previred

Migración `20261218090000_ct02_conceptos_representativos` (aditiva). Aplicada en `gpr` el 2026-11-12 junto con
`20261216090000_lre02_roles_aprobacion` y `20261217090000_prev01_previred` (112 migraciones).
Respaldo previo: `RESPALDOS_BD/gpr_pre_ct02_20261112_225621_pg18.backup` (+ sha256, restauración verificada).
Reversión validada: `deploy/recuperacion/revertir_20261218090000_ct02_conceptos_representativos.sql`.

## 1. Los 10 conceptos representativos

Cada uno es una copia **propia** de su modelo de la biblioteca (que sigue siendo solo de práctica). Quedan con la versión 1
**«A prueba»**, vigentes desde **2026-12-01** (noviembre 2026 ya está cerrado). Aprobarlos (otra persona) y activarlos es
un acto humano.

| Formato | Código | Fórmula | Ejemplo comprobado | Tratamiento | LRE propuesto | Semana corrida |
|---|---|---|---|---|---|---|
| F01 Monto fijo mensual | `HAB_F01_ASIG_RESPONSABILIDAD` | `MONTO_BASE` ($50.000, proporcional) | mes completo $50.000; ingreso el 11 → $33.333 | imponible y tributable | 2111 | no |
| F02 Fijo por evento | `HAB_F02_AGUINALDO` | `MONTO_BASE` por ocurrencia ($60.000) | 2 eventos → $120.000 | imponible y tributable, eventual | 2110 | no |
| F03 Fijo condicionado | `HAB_F03_BONO_ASISTENCIA` | `MONTO_BASE` si `DIAS_AUSENCIA(PERIODO)=0` y `MINUTOS_ATRASO(PERIODO)=0` | $30.000 o $0; sin asistencia: bloquea | imponible y tributable | 2113 | no |
| F04 Cantidad × tarifa | `HAB_F04_BONO_PRODUCCION` | `CANTIDAD * MONTO_BASE` ($1.500) | 40 × $1.500 = $60.000 | imponible y tributable (trato) | 2112 | **sí** |
| F05 % de una base | `HAB_F05_ASIG_RESP_PCT` | `MONTO_BASE` = 10 % del sueldo base | 10 % de $900.000 = $90.000 | imponible y tributable | 2111 | no |
| F06 Comisión | `HAB_F06_COMISION_VENTAS` | `MONTO_IMPUTADO * HAB_F06_COMISION_PCT / 100` (3 %, parámetro propio) | $2.000.000 → $60.000 | imponible y tributable | 2103 | **sí** |
| F07 Tramos | `HAB_F07_BONO_PRODUCTIVIDAD` | `LOOKUP(HAB_F07_TRAMOS_PRODUCTIVIDAD, CANTIDAD)` (tabla propia) | 99 → $0; 160 → $60.000 | imponible y tributable | 2113 | no (mensual) |
| F08 Por día | `HAB_F08_BONO_DIARIO` | `MIN(CANTIDAD, DIAS_MES) * MONTO_BASE` ($8.000) | 12 días → $96.000; 45 → $240.000 | imponible y tributable | 2113 | **sí** |
| F09 Reembolso con tope | `HAB_F09_REEMBOLSO_GASTOS` | `MIN(MONTO_IMPUTADO, MONTO_BASE)` (3 UF) | $50.000 → $50.000; $500.000 → 3 UF | **no** imponible ni tributable (art. 41 inc. 2); exige documento | 2306 | no |
| F10 Diferencia retroactiva | `HAB_F10_DIFERENCIA_RETRO` | `MAX(0, CANTIDAD * VALOR_UNITARIO - MONTO_IMPUTADO)` | 3 × $950.000 − $2.700.000 = $150.000; nunca negativo | imponible y tributable | **pendiente** (los meses cerrados se rectifican con nómina de corrección) | no |

Efectos: los imponibles alimentan los acumuladores BASE_PREVISIONAL, BASE_AFP, BASE_SALUD, BASE_AFC y BASE_TRIBUTABLE, la
gratificación del art. 50, las cotizaciones (AFP, salud, AFC, SIS, Ley 21.735, Ley 16.744), el impuesto único, el
líquido, el LRE (por su código) y la renta imponible de Previred (campos 27, 64, 84, 100). F09 solo suma a haberes y
líquido. El tratamiento se define y valida **en cada concepto**: dos conceptos del mismo formato pueden diferir.

## 2. Reglas legales propias (no son fórmulas genéricas) — motor CT-02 v2

- **Horas extraordinarias (art. 32)** `HORAS_EXTRAORDINARIAS` (LRE 2102): horas de la declaración de asistencia
  (`ASI.HORAS_EXTRA`) × sueldo convenido × 7 / (30 × jornada semanal) × 1,5. Si el sueldo es menor que el ingreso mínimo,
  la base es el ingreso mínimo (proporcional a la jornada parcial). Ej.: $900.000, 42 h, 10 h → $75.000. Si las mismas
  horas llegan también como novedad (p. ej. el concepto `1010`), el cálculo se **bloquea** (no paga doble).
- **Semana corrida (art. 45)** `SEMANA_CORRIDA` (LRE 2104): variable de los conceptos marcados «Integra la base de la
  semana corrida» ÷ días efectivamente trabajados (`ASI.DIAS_TRABAJADOS`, nuevo) × domingos y festivos nacionales con
  contrato. Sin días trabajados declarados, bloquea. Ej.: $60.000 / 24 × 5 = $12.500 (noviembre 2026).
- **Gratificación art. 50**: sin cambios; su base ahora incluye horas extraordinarias y semana corrida.

## 3. Mantenedor (Nómina → Maestro de conceptos)

- Ficha de cada concepto con formato: recuadro «Cómo parametrizar Fxx» (pasos y ejemplo).
- Campos nuevos: **Código LRE propuesto** (validado contra la clasificación: 21xx/22xx/23xx/24xx, 3xxx, 41xx) y **Integra
  la base de la semana corrida** (solo haberes imponibles; también lo impone la base de datos).
- Crear concepto nuevo: «Duplicar concepto» (copia clasificación, LRE, semana corrida y fórmula en borrador) o «Nuevo».
- Validaciones: sintaxis, variables, dependencias circulares, segregación (quien crea la versión no la aprueba) y
  **ninguna vigencia** (concepto, duplicado o fórmula; desde, aprobación, activación o término) puede alcanzar un período
  con nómina cerrada.
- Simulador: nuevo campo «Días efectivamente trabajados».

## 4. LRE

- Configuración LRE → **«Proponer conceptos nuevos del maestro»**: agrega al borrador los conceptos activos sin línea,
  con el código que propone cada uno (o PENDIENTE). No aprueba nada; partir del borrador abierto evita duplicados.
- Guardar y aprobar el mapeo valida la coherencia código ↔ clasificación (excepción fundada: 2201 subsidio, que cotiza la
  entidad pagadora).
- Un concepto con montos y sin línea aprobada no se informa y queda como incidencia que indica el código propuesto.

## 5. Previred

- **UF del tope**: el motor usa la UF del último día del **mes de devengo** (Compendio de la Superintendencia de
  Pensiones). El «defecto» informado el 11-11 era del validador de Previred, que usaba la del mes anterior: corregido.
  No se modificó el motor ni se recalculó ningún período. (El tope del IPS usa la del mes anterior: GPR no calcula
  régimen IPS.)
- **Antecedentes del trabajador** (Archivo Previred): N° de FUN (campo 76) y tipo de trabajador (campo 12), versionados,
  con respaldo e inalterables.

## 6. Pruebas (2026-11-12)

Unitarias 803/803 · E2E CT-02 66/66 · CT-HAB-01 68/68 (base nueva con seed) · LRE-02 109/109 · PREV-01 66/66 ·
reversión: esquema y datos idénticos · histórico de `gpr` idéntico antes y después · comprobación de solo lectura con la
nómina real de noviembre.
