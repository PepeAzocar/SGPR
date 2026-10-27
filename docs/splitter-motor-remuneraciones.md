# Splitter del motor de remuneraciones (segmentación temporal)

Motor `C2.4`. Referencia conceptual: WPBP splits de SAP Payroll. Sin migraciones: los segmentos y la
distribución contable se guardan en `PayrollResult.engineTrace` (columna JSON existente).

## 1. Qué hace

Divide el período de **cada contrato** en segmentos contiguos, sin superposición ni días duplicados,
en cada fecha en que cambia un antecedente que afecta el cálculo. Los segmentos **no son liquidaciones**:
la liquidación sigue siendo una por colaborador y proceso (B6). Cada concepto produce sus líneas
consolidadas; el detalle por segmento queda en la traza.

```
Clase de Datos ─► CORE-SPLITTER ─► CT-01 / CT-01L / CORE-FORMULAS ─► CT-02..CT-10 (acumuladores y topes
                  (segmentos)       (cálculo por segmento,               sobre el consolidado) ─► CT-09
                                     una línea consolidada)                                       │
                                                                     distribución contable ◄─────┘
                                                                     (engineTrace.costDistribution)
```

Plan CT (15 pasos): CORE-ANTECEDENTES › **CORE-SPLITTER v1** › CT-01 v2 › CORE-FORMULAS v3 › CT-01L v2 › CT-02 ›
CT-03 › CT-04 › CT-05 › CT-06 › CT-07 › CT-07S › CT-08 › CT-10 › CT-09. Las versiones nuevas quedan en cada línea
(`algorithmVersion`) y en la ficha de procedimientos (`procedure-manifest.ts`).

**Traza para reconstruir** (`engineTrace`): `segments` (fechas, días, motivos, valores con `recordId`), `algorithms`
(orden, versión, parámetros), `eligibility` (fórmula, versión, variables y resultado de cada concepto configurable),
`accumulators` (IMPONIBLE, IMPONIBLE_TOPADO, BASE_TRIBUTABLE, COSTO_EMPLEADOR, DIAS…), `costDistribution`.

Código: `apps/api/src/payroll-engine/splitter.ts` (catálogo, reglas de días, `buildSegments`, `runsOf`,
`rangeParts`, `distributeAmount`, `costDistribution`, `splitterAlgorithm`).

## 2. Eventos que generan segmento

| Antecedente (Clase de Datos) | Efecto | ¿Corta? |
|---|---|---|
| `CTR.SUELDO_BASE` | Monto | Sí |
| `CTR.JORNADA_SEMANAL` | Monto, elegibilidad | Sí |
| `CTR.CALIDAD` (tipo de contrato) | Elegibilidad | Sí |
| `CTR.ESTAMENTO` | Elegibilidad | Sí |
| `CTR.POSICION`, `CTR.AREA` | Elegibilidad, contable | Sí |
| `CTR.CENTRO_COSTO` | Contable, elegibilidad | Sí |
| `LIC.MEDICA` (inicio y día siguiente al término) | Tiempo | Sí |
| Ingreso / término del contrato | Tiempo | Ventana del contrato (`CalcContract.from/to`) |
| Tramo nuevo con el mismo valor | — | No (se funde con el anterior) |
| Ausencias y permisos sin goce | Tiempo | **No** (brecha S-02) |
| Asignaciones del Maestro de conceptos | Monto | Vía versiones de fórmula, no corte (ver §4) |

Cada segmento guarda: `id` (`contrato:fecha`), `from`/`to`, `calendarDays`, `computableDays`, `dayRule`,
`reasons` (tipo, elemento, registro de origen, efectos), `values` (lectura vigente de cada antecedente con
`recordId`) y `events` (licencias activas).

## 3. Días computables y proporcionalidad

### 3.1 Regla por régimen (no universal)

`DAY_RULES` asocia una regla de días a cada régimen del motor. **Hoy solo el Código del Trabajo tiene regla**
(`MES_COMERCIAL_30`), y es el mismo criterio que CT-01 usaba antes del splitter: un **criterio de cálculo de
GPR pendiente de validación normativa** (C2), no una norma verificada. Los demás regímenes (Estatuto Docente,
Asistentes de la Educación, APS Ley 19.378, honorarios) **no tienen regla**: no se segmentan ni se les aplica
el mes de 30 días. Para incorporarlos hay que validar su normativa y registrar su propia regla. Cada
segmento guarda también sus `calendarDays` (días reales), para que una regla futura pueda usar días calendario.

Excepción conocida: la simulación de conceptos sin motor legal (`prepareStandalone`, BIE-004) cuenta los días
de vigencia del contrato con `commercialDays`. Es solo una simulación (no genera liquidación) y queda como
brecha S-12.

### 3.2 Regla actual del Código del Trabajo (MES_COMERCIAL_30)

- El día *d* vale min(*d*, 30) y el **último día del mes vale 30** (`commercialDay`, `ct-rules.ts`).
- Ventana del contrato [inicio, término] = valor(término) − valor(inicio) + 1 (`commercialDays`, sin cambios).
- Segmento [a, b] dentro de la ventana = valor(b) − valor(a − 1); el primero = valor(b) − valor(inicio) + 1.
  La suma de los segmentos es exactamente la ventana.
- Montos mensuales: monto × días / 30, con un solo redondeo por concepto (sueldo, licencias, carencia,
  proporcionales configurables). El tope de la gratificación art. 50 se prorratea con los días del contrato
  principal.

### 3.3 Diferencias entre meses de 28, 29, 30 y 31 días (resultado efectivo de la regla)

| Situación | Feb (28) | Feb bisiesto (29) | 30 días | 31 días |
|---|---|---|---|---|
| Mes completo | 30 | 30 | 30 | 30 |
| Ingreso el día 15 | 16 | 16 | 16 | 16 |
| Ingreso el penúltimo día | 4 (día 27) | 3 (día 28) | 2 (día 29) | 1 (día 30) |
| Ingreso el último día | 1 | 1 | 1 | 1 |
| Término el día 15 | 15 | 15 | 15 | 15 |
| Término el penúltimo día | 27 | 28 | 29 | 30 |
| Cambio de condiciones el día 16 | 15 + 15 | 15 + 15 | 15 + 15 | 15 + 15 |
| Cambio de condiciones el último día | 27 + 3 | 28 + 2 | 29 + 1 | 30 + 0 |

Observaciones **pendientes de validación normativa** (se documentan, no se cambian):

- En febrero el último día absorbe los días faltantes hasta 30: un cambio el 28-02 vale 3 días, mientras que
  un **ingreso** el mismo día vale 1 (la regla de la ventana de CT-01 se conservó tal cual).
- En meses de 31 días el día 31 no suma días: un término el día 30 paga el mes completo y un cambio el día 31
  da un segmento de 0 días (con 1 día calendario en la traza).
- El ingreso el penúltimo día da 4, 3, 2 o 1 días según el largo del mes.

Correcciones hechas con el splitter (para que los segmentos no dupliquen ni pierdan días): antes, un cambio
vigente el día 31 sumaba 1/30 extra y un cambio el último día de febrero perdía 2 días (28) o 1 día (29).

## 4. Tratamiento de cada concepto

| Naturaleza | Cómo se resuelve | Ejemplo |
|---|---|---|
| Proporcional por segmento | Versión de fórmula con **Proporcional a días trabajados**: se evalúa con el sueldo, la jornada y la cobertura de cada segmento; Σ teórico × días / 30; **un** redondeo | Bono 10 % proporcional |
| Una vez por período | Versión **no** proporcional: antecedentes al cierre, una vez | Bono fijo mensual |
| Dependiente de condiciones | Condiciones y cobertura; en proporcionales con varios segmentos, la cobertura se evalúa por segmento | — |
| Exclusivo de un segmento | Proporcional con cobertura (p. ej. centro de costo): solo suma los días de los segmentos que cumplen | Asignación solo para Educación |
| Por ocurrencia | Imputación HAB/DES: monto informado; su fecha la asigna al segmento (contable) | Descuento del 05-10 |
| No afectado | Algoritmos sobre el total (CT-02..CT-10): no se segmentan | AFP, salud, AFC, impuesto |

No se aplica proporcionalidad automática: los conceptos no proporcionales siguen igual.

## 5. Ejemplo obligatorio (octubre 2026, mes de 31 días)

Sueldo $1.000.000 en Administración del 1 al 15 y $1.200.000 en Educación desde el 16. AFP Modelo,
Fonasa, indefinido; parámetros aprobados de octubre 2026.

1. **Identificación del cambio.** CORE-SPLITTER lee con `DataClassReader.segments()` los tramos de cada
   antecedente al corte `dataAsOf`: `CTR.SUELDO_BASE` y `CTR.CENTRO_COSTO` tienen un tramo que termina el
   15-10 y otro que empieza el 16-10.
2. **Segmentos.** Cortes en el 01-10 y el 16-10: [01–15] 15 días y [16–31] 15 días (la regla del mes
   comercial da 30 − 15). Un solo corte con dos motivos (sueldo y centro de costo).
3. **Clase de Datos.** CTR (contractuales), registros bitemporales `PayrollDataRecord`.
4. **Sueldo vigente.** `segment.values['CTR.SUELDO_BASE']` con el `recordId` del tramo.
5. **Concepto sueldo base (CT-01 v2).** `runsOf` agrupa los segmentos consecutivos con el mismo sueldo:
   1.000.000 × 15/30 = **500.000** y 1.200.000 × 15/30 = **600.000**. Dos líneas `SUELDO_BASE` (una por
   sueldo vigente), cada una con `segmentShares`.
6. **Acumuladores.** CT-03 suma las líneas por sus marcas: imponible = tributable = 1.100.000.
7. **Consolidado.** Sueldo base 1.100.000 en una liquidación.
8. **Descuentos legales sobre el consolidado** (topes una sola vez): AFP 10 % 110.000; comisión 0,58 %
   6.380; salud 7 % 77.000; AFC 0,6 % 6.600. Tributable 1.100.000 − 116.380 − 77.000 − 6.600 = 900.020
   (12,47 UTM) → impuesto 0. **Líquido 900.020.**
9. **Distribución contable.** Sueldo 500.000 → Administración y 600.000 → Educación; AFP según el
   imponible de cada segmento (5/11 y 6/11): 50.000 y 60.000; SIS 19.580 → 8.900 y 10.680. Resto exacto
   al centavo: la suma siempre es el monto de la línea.

**Segundo ejemplo: licencia del 10 al 20 que atraviesa el cambio** (carencia de 3 días pagada).
Segmentos [01–09] 9, [10–15] 6, [16–20] 5 y [21–31] 10. Ajuste de licencia con el sueldo de cada
segmento: −(1.000.000 × 6/30 + 1.200.000 × 5/30) = **−400.000** (antes del splitter se usaba el sueldo
al cierre: −440.000). Carencia del 10 al 12: 1.000.000 × 3/30 = 100.000. Haberes 800.000; AFP 80.000,
comisión 4.640, salud 56.000, AFC 4.800; líquido 654.560. Ajuste: −200.000 a Administración y −200.000 a
Educación.

## 6. Split temporal y distribución contable

- **Split temporal**: cambia cómo se calculan los montos (sueldo, licencias, proporcionales).
- **Distribución contable** (`costDistribution`): **no** cambia montos. Criterios: participación por
  segmento (`SEGMENTO`); líneas de un contrato sin participación, por días (`DIAS_CONTRATO`); líneas del
  total (cotizaciones, impuesto, cargos del empleador), según el imponible de cada segmento (`IMPONIBLE`).
- Cada asignación guarda concepto, contrato, segmento, fechas, centro de costo, área, posición, monto,
  criterio y tipo (haber, descuento, aporte del empleador), además del resumen `byCostCenter`. Es la base
  para una futura imputación presupuestaria (clasificador presupuestario) sin crear un módulo contable nuevo.

## 7. Recálculos históricos

- Antecedentes: lectura bitemporal al corte `dataAsOf` (ya existía).
- Parámetros legales: por fecha del período (ya existía).
- **Fórmulas (corregido):** el motor toma la versión vigente en el período entre `ACTIVE` e `INACTIVE`
  (INACTIVE solo se alcanza desde ACTIVE: reemplazo o desactivación). Antes solo leía ACTIVE, y un
  recálculo de un mes anterior perdía la versión reemplazada.
- **Activación (corregido):** la versión reemplazada rige hasta el día anterior a la nueva (antes
  compartían un día).
- Resultados cerrados: siguen protegidos por triggers; las diferencias van por correcciones (B7,
  `correction-diff.ts`). Nada se reemplaza silenciosamente.

## 8. Pruebas y resultados

| Verificación | Resultado |
|---|---|
| Las 8 pruebas que fallaban (`ct-reference.spec.ts` 7, `algorithm.spec.ts` 1) | **Desactualizadas, no defectos**: dobles sin `payrollConcept`/`instances` (CT-01L, CT-07S) y plan esperado sin CT-01L/CT-07S. Con los dobles completos pasan con los **mismos valores esperados**. |
| `splitter.spec.ts` | 12/12: sin cambios, uno y varios cambios, día 31 y febrero (28/29), cambio simultáneo, fusión, ingreso/término, licencia, partes, repetición, reparto exacto y distribución |
| `splitter-engine.spec.ts` | 12/12: sin cambios = resultado previo; ejemplo obligatorio; licencia que cruza el cambio; topes consolidados; proporcional, no proporcional y exclusivo de segmento; ocurrencia; ingreso/término; 28 y 31 días; repetición idéntica; recálculo histórico de fórmulas; activación |
| Suite unitaria completa | 220/220 |
| **Comparación exacta motor anterior (b41360f) vs nuevo** | 400 casos aleatorios (200 sin splits y 200 con cambio de sueldo que no cae en los bordes corregidos; ingreso/término, licencias, gratificación, Isapre, APV, fórmulas, descuentos; meses de 28, 29, 30 y 31 días): **0 diferencias** en líneas, totales, costo empleador y bloqueos |
| Banco de integración (48 suites, cada una en base temporal restaurada desde respaldo) | Corrida completa: **924/925**; POS-03 corregida y reejecutada sola: 12/12 (total 925/925). C3 47/47 incluye la reconstrucción desde `engineTrace` (f1 sin cambios, f5 cambio de renta del 16-10, f6 contratos sucesivos): segmentos, registros de origen en `PayrollDataRecord`, acumuladores = totales persistidos y distribución = detalle concepto por concepto. MOTOR 24/24 reconstruye la versión y la expresión de la fórmula aplicada. POS-03 fallaba por la fecha (el calendario del respaldo cerró su integración el 24-10) y por consultar una columna inexistente (`r.subject`); con la prueba corregida (ventana vigente solo en la base temporal, `r."contractId"` y lectura tras la integración) da **12/12**. |
| Expectativas del banco actualizadas (solo estructura de traza) | C1, C3, C4, MOTOR y PROC-003: plan con CORE-SPLITTER, 15 pasos, versión C2.4 y versiones de CT-01/CT-01L/CORE-FORMULAS. Ninguna verificación económica cambió. PROC-003 detectó que faltaba la ficha de CORE-SPLITTER y la de CT-01 v2: corregido en `procedure-manifest.ts`. |
| Base productiva `gpr` | Sin cambios: 72 migraciones, 6 liquidaciones (última del 23-10), 1 fórmula. Sin migraciones nuevas. |

## 9. Limitaciones y brechas

| ID | Brecha | Situación | Requerido |
|---|---|---|---|
| S-01 | Regímenes distintos del CT | Sin regla de días ni motor legal: no se segmentan | Regla de días y ruta legal por régimen (19.070, 19.464/21.109, 19.378, honorarios) |
| S-02 | Ausencias y permisos sin goce | `ASI.DIAS_AUSENCIA` es un conteo sin fechas; `Leave` no integra otras ausencias a Clases de Datos | Elemento con fechas en una Clase de Datos (p. ej. AUS) y su tratamiento por régimen |
| S-03 | Catálogo de antecedentes que cortan | Constante `SPLIT_TRIGGERS` en código | Marca en `PayrollDataItem` (requiere migración autorizada) |
| S-04 | Naturaleza del concepto | Derivada de *proporcional* y del origen (fórmula/imputación) | Campo explícito de tratamiento por segmento en la versión (migración) |
| S-05 | Columnas contables en el detalle | Distribución solo en `engineTrace` (JSON) | Columnas o tabla de distribución en `PayrollResultDetail` para consultas contables (migración) |
| S-06 | Gratificación art. 50 | Base sobre el consolidado; el tope usa los días del contrato principal | Validar el criterio con varios contratos |
| S-07 | Condiciones (no cobertura) por segmento | Las condiciones se evalúan una vez por período | Evaluación por segmento si la normativa del concepto lo exige |
| S-08 | Procedimientos y tablas de bienios | `CalculationProcedureVersion` y `BienniumFactorTable` siguen leyendo solo ACTIVE | Mismo criterio de vigencia histórica que las fórmulas |
| S-09 | Criterio del mes comercial | Heredado de CT-01; pendiente de ratificación del usuario | Ratificación |
| S-12 | Simulación sin motor legal | `prepareStandalone` cuenta días con el mes comercial aunque el régimen no tenga regla validada | Regla de días del régimen |
| S-11 | Imputaciones con fecha | En las pruebas de motor se usa `effectiveFrom`; el banco no tiene un caso de imputación DES aprobada con cambio de centro de costo | Caso de integración cuando exista la pantalla de descuentos |
