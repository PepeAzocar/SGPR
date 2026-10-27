# Diagnóstico técnico: acumuladores parametrizables

Motor `C2.4` (commit 1c985f7). Este documento es solo diagnóstico: no hay código, migraciones ni cambios de
datos. Todo lo descrito como «actual» está verificado en el código; lo «propuesto» es una recomendación.

## 1. Situación actual (verificada)

GPR no tiene una entidad de acumuladores: no existe modelo, mantenedor, versión ni persistencia propia. Los
acumuladores existen de forma implícita en el código del motor.

| Acumulador implícito | Dónde se calcula | Regla de pertenencia actual | Quién lo usa |
|---|---|---|---|
| Conjunto de haberes (`EARNING_CODES`) | CORE-ANTECEDENTES, CT-01L, CORE-FORMULAS (`state.info`) | Lista fija `SUELDO_BASE`, `GRATIFICACION` + imputaciones HAB + configurables EARNING + licencias | CT-02, CT-03, CT-07S, CT-09, distribución contable |
| Base gratificación art. 50 | CT-02 (variable local) | Haberes con `pensionable` | GRATIFICACION |
| `IMPONIBLE`, `IMPONIBLE_TOPADO`, `SALUD_BASE`, `AFC_BASE:<contrato>`, `TRIBUTABLE_BRUTO` | CT-03 (`state.values`) | Marcas por línea: `pensionable`, `healthTaxable`, `unemploymentTaxable`, `incomeTaxable` | CT-04..CT-08, CT-10, CT-07S |
| `AFP_TRABAJADOR`, `SALUD_LEGAL`, `AFC_TRABAJADOR`, `APV_B` | CT-04..CT-07 | Conceptos fijos de cada algoritmo | CT-08 |
| `BASE_TRIBUTABLE` | CT-08 | Fórmula fija | Impuesto, `totalTaxable` |
| Bases de cuotas sindicales (`IMPONIBLE`, `TOTAL_HABERES`, `SUELDO_BASE`, `IMPONIBLE_TOPADO` por contrato) | CT-07S (mapa local) | Recalculadas dentro del algoritmo | Cuotas en porcentaje |
| Totales (haberes, descuentos legales, otros, líquido) | CT-09 (`Totals`) | Lista fija `LEGAL` = AFP, AFP_COMISION, SALUD, SALUD_ADICIONAL, AFC, IMPUESTO_UNICO | `PayrollResult` (10 columnas), recibo, auditoría, correcciones |
| `COSTO_EMPLEADOR` | CT-09 | Líneas con `employerCost` | `PayrollResult.totalEmployerCost` |

**Origen de las marcas.** Las imputaciones y los conceptos configurables toman sus marcas de `PayrollConcept`
(`pensionTaxable`, `healthTaxable`, `afcTaxable`, `incomeTaxable`). Los algoritmos legales las fijan en el código
(`EARNING_FLAGS` en `ct-route.ts`).

**Consumidores fuera del motor** (dependen de las columnas de `PayrollResult` o de las marcas de cada línea):
`payroll-results/payroll-receipt.ts` (secciones imponible y no imponible), `payroll-results/payroll-audit.ts`
(reconciliación de bases y totales), `payroll-run/correction-diff.ts` (diferencias de 10 totales),
`medical-leaves/medical-leave-economics.service.ts` (`totalPensionable` de las 3 últimas liquidaciones),
`splitter.ts` (distribución de las cotizaciones según el imponible de cada segmento). Desde C2.4,
`engineTrace.accumulators` guarda los valores intermedios, pero solo como traza.

### Problemas que esto produce

1. **No parametrizable:** una base nueva (p. ej. base de una asignación por convenio, base de un descuento
   sobre el total de haberes) exige programar.
2. **Las fórmulas no ven los acumuladores:** CORE-FORMULAS corre antes de CT-02/CT-03 y solo dispone de sueldo,
   días, jornada, UF/UTM/IMM, parámetros, tablas, funciones de Clases de Datos y otros configurables.
3. **Inconsistencias de datos:** en `gpr`, `SUELDO_BASE` y `GRATIFICACION` figuran con
   `pensionTaxable = false` e `incomeTaxable = false`, aunque el motor los trata como imponibles y tributables
   (marcas fijas). El maestro muestra «No imponible» para el sueldo base.
4. **Clasificación fija:** un descuento legal configurado fuera de la lista `LEGAL` cae en «otros descuentos».
5. **Semántica ambigua:** `nonTaxableEarnings` suma los haberes no imponibles, no los no tributables.
6. **Duplicación de lógica:** CT-07S recalcula sus propias bases; el recibo y la auditoría repiten las reglas
   de pertenencia con las marcas de cada línea.
7. **Sin versión ni historia:** un cambio en qué integra una base no queda versionado, así que no se puede
   reproducir un período anterior con la regla vigente en ese momento.

## 2. Requisitos para el diseño

- Acumuladores definibles y versionados por vigencia, con ciclo de vida como el de las fórmulas.
- Pertenencia explícita: concepto, signo, factor e inclusión/exclusión, con la posibilidad de derivarla de
  las marcas existentes.
- Relación con fórmulas: lectura de acumuladores como variables, con dependencias declaradas y control de ciclos.
- Relación con Clases de Datos: documentación del origen (los conceptos se alimentan de Clases de Datos) y
  acumulados históricos leídos de liquidaciones anteriores.
- Los acumuladores legales (bases y topes normativos) no los modifica el operador; los topes siguen en
  `LegalParameter`.
- Alcances: liquidación, contrato y segmento (para la distribución del Splitter).
- Reproducibilidad: versión vigente en el período y valores persistidos por liquidación.
- Compatibilidad: las 10 columnas de `PayrollResult` y sus consumidores siguen funcionando.

## 3. Modelo propuesto (no implementado)

| Entidad | Contenido |
|---|---|
| `PayrollAccumulator` | `code`, `name`, `kind` (BASE, TOTAL, TOPE, INTERMEDIO, INFORMATIVO), `scope` (LIQUIDACION, CONTRATO, SEGMENTO), `isSystem` (legal, protegido), regímenes, `dataClassCode` documental |
| `PayrollAccumulatorVersion` | vigencia, estado (borrador → prueba → aprobación → activa → inactiva), redondeo, tope (código de `LegalParameter` y unidad), dependencias de otros acumuladores, aprobador distinto del autor |
| `PayrollAccumulatorMember` | versión, selector (concepto puntual, categoría o marca: imponible, salud, AFC, tributable, aporte del empleador), signo (+1/−1), factor, inclusión/exclusión, motivo |
| `PayrollResultAccumulator` | liquidación, acumulador, versión, alcance (contrato o segmento), valor y miembros aplicados (traza) |

Siembra inicial: los acumuladores actuales como acumuladores del sistema (IMPONIBLE, IMPONIBLE_TOPADO,
SALUD_BASE, AFC_BASE, TRIBUTABLE_BRUTO, BASE_TRIBUTABLE, BASE_GRATIFICACION_ART50, TOTAL_HABERES,
DESCUENTOS_LEGALES, OTROS_DESCUENTOS, LIQUIDO, COSTO_EMPLEADOR), con miembros derivados de las marcas actuales.
Antes de sembrarlos hay que corregir, con autorización, las marcas de SUELDO_BASE y GRATIFICACION.

## 4. Integración con el motor existente (sin reconstruirlo)

1. **`AccumulatorResolver`** (servicio puro): recibe las líneas, la versión vigente de cada acumulador y su
   alcance, y devuelve valores y traza. Usa el mismo orden topológico con detección de ciclos que
   `AlgorithmRegistry`/`dependencyOrder`, extendido al grafo concepto → acumulador → concepto.
2. **Modo sombra primero** (igual que PROC-002): CT-03, CT-08 y CT-09 siguen calculando como hoy; el resolver
   calcula en paralelo y la traza compara. Solo se promueve cuando la comparación da 0 diferencias en la
   comparación diferencial de 400 casos y en el banco de integración.
3. **Fórmulas sobre acumuladores:** un segundo paso configurable (`CORE-FORMULAS-POST`, registrado con
   dependencia de CT-03) expone variables `ACUM_<CODIGO>`; CORE-FORMULAS actual no cambia. Un concepto que
   alimenta el acumulador que lee se rechaza como ciclo.
4. **Splitter:** con alcance SEGMENTO, la distribución contable puede usar acumuladores explícitos en lugar
   del criterio fijo «según imponible».
5. **Clases de Datos:** los acumulados históricos (p. ej. imponible de las últimas 3 liquidaciones, que hoy
   las licencias leen de `totalPensionable`) se leen desde `PayrollResultAccumulator` de liquidaciones FINAL,
   o se integran como elementos de una Clase de Datos de acumulados.
6. **Compatibilidad:** las columnas de `PayrollResult` pasan a ser proyecciones de acumuladores del sistema;
   el recibo, la auditoría y las correcciones no cambian en la primera etapa.

## 5. Migraciones que requeriría (no se crean ahora)

4 tablas nuevas (`PayrollAccumulator`, `PayrollAccumulatorVersion`, `PayrollAccumulatorMember`,
`PayrollResultAccumulator`) con sus enums, índices de vigencia y la restricción de una versión activa por
acumulador y alcance, más la siembra de los acumuladores del sistema. Sin cambios destructivos. Procedimiento
habitual: respaldo verificado de `gpr`, ensayo en base temporal y luego migración autorizada.

## 6. Riesgos

| Riesgo | Mitigación |
|---|---|
| Doble conteo o cambio de bases legales | Acumuladores legales protegidos; modo sombra con 0 diferencias antes de promover |
| Ciclos concepto ↔ acumulador | Grafo único con detección de ciclos y bloqueo (como hoy entre conceptos) |
| Reliquidaciones con reglas actuales | Versión vigente en el período y valores persistidos por liquidación |
| Consumidores atados a columnas | Columnas como proyección; migración gradual de consumidores |
| Rendimiento del cálculo masivo | Resolver en memoria sobre las líneas ya calculadas (sin consultas por línea) |

## 7. Plan por etapas propuesto

| Etapa | Contenido | Verificación |
|---|---|---|
| A0 | Inventario cerrado y pruebas de equivalencia de los acumuladores actuales | Pruebas unitarias sobre la traza |
| A1 | Modelo, migración y siembra (con autorización) | Base temporal; diff de esquema vacío |
| A2 | `AccumulatorResolver` en modo sombra | Comparación diferencial y banco: 0 diferencias |
| A3 | Promoción de los acumuladores del sistema | Banco completo y comparación diferencial |
| A4 | `CORE-FORMULAS-POST` con variables de acumuladores | Pruebas de ciclos y dependencias |
| A5 | Mantenedor (pantalla) y ciclo de aprobación | Pruebas de UI y de permisos |
| A6 | Acumulados históricos y alcance por segmento | Recálculos históricos |

## 8. Decisiones pendientes del usuario

- ¿El operador podrá crear acumuladores que alteren bases legales, o solo bases configurables e informativas?
  (Recomendado: solo configurables e informativas.)
- Corrección de las marcas de SUELDO_BASE y GRATIFICACION en `gpr`.
- Nombres y códigos de los acumuladores del sistema.
- Si los acumulados históricos se leen de las liquidaciones o se integran como una Clase de Datos.
