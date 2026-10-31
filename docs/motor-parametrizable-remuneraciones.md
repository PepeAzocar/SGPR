# Motor parametrizable de remuneraciones (motor C3.0)

Rama `fase13-base`, sobre el Splitter C2.4 (`1c985f7`). Migración aditiva
`20261112090000_param_engine_groups_accumulators`. Permite construir un cálculo nuevo desde GPR,
sin tocar código: a quién aplica (grupo objetivo sobre Clases de Datos), cómo se calcula (fórmula
versionada), qué acumuladores alimenta y cómo se comporta frente al Splitter.

## 1. Flujo del cálculo (ruta Código del Trabajo, 17 pasos)

```
CORE-ANTECEDENTES › CORE-SPLITTER › CT-01 › CORE-FORMULAS (PRE) › CT-01L › CT-02 › CT-03 › CT-04 › CT-05
› CT-06 › CT-07 › CT-07S › CT-08 › CT-10 › CORE-FORMULAS-POST › CT-09 › CORE-ACUMULADORES
```

| Etapa | Qué calcula | Qué puede leer |
|---|---|---|
| **PRE** (`CORE-FORMULAS v4`) | Haberes imponibles y tributables (antes de bases, topes e impuesto) | Clases de Datos, parámetros legales (`PL_`), resultados de conceptos (`CONCEPTO_`), dependencias |
| **POST** (`CORE-FORMULAS-POST v1`) | Descuentos, aportes y haberes no imponibles ni tributables | Lo anterior + acumuladores `ACUM_` (bases legales y configurables) |
| `CORE-ACUMULADORES v1` | Valor final de todos los acumuladores vigentes | Líneas y totales de CT-09 |

Un haber imponible o tributable en etapa POST se **bloquea** (alteraría bases ya calculadas). Los
topes previsionales e impuesto los siguen aplicando CT-03…CT-08 una sola vez sobre el consolidado del período.

## 2. Modelo de datos (migración aditiva)

| Tabla | Uso |
|---|---|
| `PayrollTargetGroup` / `PayrollTargetGroupVersion` | Grupo objetivo; versiones con vigencia, `include`/`exclude` (árbol JSON), `dataItems`, auditoría (creó/activó/desactivó). Índice parcial: una sola versión ACTIVE por grupo. |
| `PayrollAccumulator` / `PayrollAccumulatorVersion` / `PayrollAccumulatorMember` | Acumuladores SISTEMA (proyección de bases y totales legales) y CONFIGURABLE (miembros CONCEPTO, MARCA, TIPO, ACUMULADOR con inclusión, signo y factor). Una versión ACTIVE por acumulador. |
| `PayrollResultAccumulator` | Valor de cada acumulador por liquidación con la versión aplicada y el detalle por línea. |
| `PayrollFormula.targetGroupId`, `.segmentation`, `.stage` | Grupo, comportamiento frente al Splitter y etapa de cada versión de fórmula. |

Semilla: 11 acumuladores del sistema (`BASE_PREVISIONAL`, `BASE_AFP`, `BASE_SALUD`, `BASE_AFC`,
`BASE_TRIBUTABLE`, `TOTAL_HABERES`, `DESCUENTOS_LEGALES`, `TOTAL_DESCUENTOS`, `LIQUIDO`,
`APORTES_PATRONALES`, `COSTO_TOTAL_EMPLEADOR`) y 3 configurables (`HABERES_IMPONIBLES`,
`HABERES_NO_IMPONIBLES`, `DESCUENTOS_VOLUNTARIOS`). Las bases legales **no son equivalentes**
entre sí (`BASE_AFP` es topada; `HABERES_IMPONIBLES` no).

Las liquidaciones históricas no se modifican: las tablas nuevas solo se llenan en cálculos nuevos y
las columnas nuevas de `PayrollFormula` tienen valores por defecto que reproducen el comportamiento anterior
(`stage = PRE`, `segmentation = NULL` ⇒ según la marca «proporcional»).

## 3. Selector de Clases de Datos y grupos objetivo

`apps/api/src/target-groups/` — `criteria.ts` (evaluador), `group-attributes.ts` (resolución de antecedentes),
`target-groups.service.ts` (mantenedor y previsualización).

- Hojas `{ elemento, operador, valor }` sobre los elementos activos del catálogo de Clases de Datos y atributos
  derivados (`DER.ANTIGUEDAD_ANIOS/MESES`, `DER.UNIDAD_N1..N3`, `DER.ESTABLECIMIENTO`, `DER.GRADO`,
  `DER.TIENE_LICENCIA`, `DER.TIENE_NOVEDAD_HAB/DES`); grupos `AND`/`OR` anidables (6 niveles).
- Operadores: `=`, `!=`, `>`, `<`, `>=`, `<=`, `ENTRE`, `EN`, `NO EN`, `EXISTE`, `NO EXISTE`, validados contra el tipo
  del elemento (los de orden solo en DECIMAL, INTEGER y DATE).
- Resultado de tres valores: CUMPLE, NO CUMPLE, **NO VERIFICABLE** (antecedente ausente; nunca se convierte en falso).
  Exclusión: si cumple la exclusión, el contrato queda fuera.
- Sin SQL ni código: el árbol se evalúa en memoria contra los antecedentes vigentes a la fecha o del segmento.
- Previsualización (`POST /target-groups/preview`): contratos con antecedentes vigentes, resultado y explicación por condición.
- Duplicaciones: una versión de fórmula tiene un solo grupo; el concepto se calcula una vez por contrato aunque
  el colaborador cumpla varios grupos, y cada línea cuenta una vez por acumulador.

## 4. Conceptos y fórmulas

Mantenedor existente (`/concept-master`), ampliado: naturaleza imponible y tributable independientes,
grupo objetivo, comportamiento frente al Splitter, etapa, acumuladores que alimenta/consulta y asociación
a un acumulador (crea una versión nueva del acumulador). Flujo de versiones sin cambios:
Borrador › En prueba › Pendiente de aprobación › Aprobada › Activa (la anterior rige hasta el día previo).

Variables de fórmula: Clases de Datos y variables del motor (`SUELDO_BASE`, `DIAS_TRABAJADOS`…),
`MONTO_BASE` (reajustabilidad: fijo, % sueldo, UF, UTM, IMM), `PL_<código>` (parámetro legal vigente),
`CONCEPTO_<código>` (resultado de un concepto ya calculado), `ACUM_<código>` (solo POST),
`CANTIDAD`/`VALOR_UNITARIO`/`MONTO_IMPUTADO` (por ocurrencia), dependencias y `<código>_TEORICO`.
Funciones autorizadas: `IF`, `ROUND`, `MIN`, `MAX`, `SUM`, `ABS`, `LOOKUP` y las consultas del catálogo
de Clases de Datos. Evaluación con parser propio en **Decimal** (`evaluateFormulaDecimal`); nunca `eval`.
Los conceptos legales protegidos siguen calculados por sus algoritmos y no admiten fórmula.

## 4 bis. Dependencias entre etapas: nunca un cero supuesto

Regla: una dependencia **no disponible** jamás se lee como 0; un **0 legítimo** del cálculo sí se usa.

| Lectura | Cuándo se permite | Si no está disponible |
|---|---|---|
| `X` (declarado en «Depende de») misma etapa | Siempre: X se calcula antes (orden topológico) | X bloqueado o no verificable ⇒ el dependiente queda NO VERIFICABLE |
| `X` («Depende de») desde POST, X en PRE | Valor PRE: 0 legítimo si X no fue elegible; `X_TEORICO` = teórico registrado en PRE | X bloqueado o no verificable en PRE ⇒ NO VERIFICABLE |
| `CONCEPTO_X`, X configurable de la misma etapa | Solo si X está en «Depende de» | BLOQUEADO (la validación lo rechaza al guardar) |
| `CONCEPTO_X` desde PRE, X con fórmula POST | Nunca | BLOQUEADO (y rechazado al guardar) |
| `CONCEPTO_X` desde PRE, X legal posterior (AFP, impuesto…) | Nunca (solo `SUELDO_BASE`) | BLOQUEADO (y rechazado al guardar) |
| `CONCEPTO_X` desde POST, X de PRE | Sí: 0 legítimo si X no fue elegible | X bloqueado o no verificable ⇒ BLOQUEADO |
| `ACUM_X` | Solo en POST; bases legales y configurables | Total de CT-09, ciclo, o acumulador que incluiría un concepto PRE bloqueado ⇒ BLOQUEADO |

Los acumuladores se resuelven en orden de dependencias (un compuesto después de sus miembros); un ciclo deja el
valor en blanco con su motivo y la validación lo rechaza al guardar. Cada bloqueo deja la liquidación bloqueada
(no admite cierre ni pago) con el motivo en la traza.

## 5. Comportamiento frente al Splitter

| Valor | Cálculo |
|---|---|
| `PROPORCIONAL_SEGMENTO` | Variables y elegibilidad (incluido el grupo) de cada segmento × días / 30; un solo redondeo del total. |
| `CONDICIONAL_VIGENCIA` | Monto con los antecedentes al cierre × días de los segmentos elegibles / 30. |
| `UNA_VEZ` | Monto completo si es elegible en algún segmento. |
| `OCURRENCIA` | Una evaluación por novedad aprobada del concepto (HAB/DES), asignada al segmento de su fecha. |
| `NO_AFECTADO` | Antecedentes al cierre del período. |

No todo cambio altera el monto: un cambio de centro de costo corta segmento pero solo redistribuye la imputación contable.

**Vigencia de los grupos objetivo (cierre C3.0).** El Splitter también corta en las fechas en que cambia la versión
vigente de un grupo objetivo usado por una fórmula vigente (motivo `CONFIGURACION`). Cada segmento se evalúa con
la versión del grupo vigente en él; los conceptos `NO_AFECTADO` y por ocurrencia, con la vigente al cierre del contrato
en el período. Un segmento sin versión vigente del grupo no cumple; un grupo sin ninguna versión en el período o
desactivado bloquea. Las versiones aplicadas quedan en los parámetros de la línea (`GRUPO:<código>`). El corte por
configuración no altera montos legales: el sueldo se consolida por tramos de igual valor.

## 5 bis. Cotizaciones de la Ley 16.744 y SANNA (CT-10 v2)

| Parámetro | Exigible | Fuente |
|---|---|---|
| `MUTUAL_COTIZACION_BASICA_PCT` 0,90 % | Siempre | Ley 16.744 (aprobado en gpr) |
| `MUTUAL_COTIZACION_EXTRAORDINARIA_PCT` | Solo períodos hasta el 31-12-2019 | Ley 19.578 art. 6° transitorio (SUSESO, Compendio Seguridad Laboral) |
| `MUTUAL_SANNA_PCT` 0,03 % | Desde 2018 (desde 2020 el 0,03 % íntegro a SANNA) | Ley 21.063 art. 26; Ley 21.010; SUSESO Compendio LM SIL; Ventanilla Única Social; IST Legal N° 32 |
| `MUTUAL_COTIZACION_ADICIONAL_PCT` (por empleador) | Siempre | DS 110 / DS 67: tasa propia de cada empresa fijada por su mutualidad o el ISL |

CT-10 v1 exigía y calculaba la cotización extraordinaria también después de 2019, lo que bloqueaba los cálculos
de 2026 o, si se cargaba 0,03 %, duplicaba la tasa de SANNA. CT-10 v2 la aplica solo en su vigencia legal y deja
una nota en la traza; la vista de preparación (`GET /payroll-engine/readiness`) usa la misma regla.

Estado en gpr: SANNA 0,03 % cargado como **borrador** (lote `C30-CIERRE-2026-10-29`, con fuentes), pendiente de
verificación y aprobación del usuario. La tasa adicional de Imaginadem SpA no está cargada: debe tomarse de la
resolución de su organismo administrador; no se supone.

## 6. Pantallas (menú Nómina)

| Ruta | Pantalla |
|---|---|
| `/data-classes` | Clases de Datos (catálogo existente) |
| `/target-groups` | Grupos Objetivo: constructor de criterios, versiones, activación/desactivación, previsualización con explicación |
| `/concept-master` | Maestro de conceptos de nómina (conceptos, fórmulas, grupo, Splitter, etapa, acumuladores) |
| `/accumulators` | Acumuladores: sistema y configurables, miembros, versiones, conceptos que lo alimentan y fórmulas que lo leen |
| `/payroll-simulator` | Simulador con antecedentes ficticios (mismo motor, no lee ni escribe datos reales) |
| `/payroll-trace` | Trazabilidad de una liquidación: líneas, acumuladores persistidos y `engineTrace` |

Permisos: roles `ADMIN` y `RRHH` (mismos guardas que el resto de Nómina).

## 7. API

- `GET/POST/PATCH /target-groups`, `GET /target-groups/catalog`, `POST /target-groups/preview`,
  `POST /target-groups/:id/versions`, `PATCH /target-groups/versions/:id`, `POST /target-groups/versions/:id/activate|deactivate`.
- `GET/POST/PATCH /accumulators`, `GET /accumulators/dependencies`, `POST /accumulators/:id/versions`,
  `POST /accumulators/:id/associate`, `PATCH /accumulators/versions/:id`, `POST /accumulators/versions/:id/activate`.
- `POST /payroll-engine/simulate-fictitious`.
- `GET /payroll-results/:id` incluye `accumulators`.

## 8. Prueba funcional (desde la interfaz, base temporal `gpr_param_ensayo`)

Configurado solo desde las pantallas: grupo `GO_CT_PRUEBA` (`CTR.REGIMEN = Código del Trabajo` Y
`CTR.SUELDO_BASE > 0`; previsualización 3/3 contratos), concepto `BONO_10` (`SUELDO_BASE * 0.10`, variable
insertada desde la paleta, PROPORCIONAL_SEGMENTO, PRE), asociación a `HABERES_IMPONIBLES` (versión 2; la 1
queda cerrada al 31-12-2025), `DESC_VOLUNTARIO` (monto fijo 25.000, UNA_VEZ, POST).

**Caso 1** (simulador, 2026-10, indefinido, Habitat, Fonasa, sin gratificación):

| Resultado | Esperado | Obtenido |
|---|---|---|
| Sueldo | 1.200.000 | 1.200.000 |
| BONO_10 | 120.000 | 120.000 |
| HABERES_IMPONIBLES | 1.320.000 | 1.320.000 |
| Descuento voluntario | 25.000 | 25.000 |
| Descuentos legales | AFP 132.000 + comisión 16.764 + salud 92.400 + AFC 7.920 + impuesto 3.875 | 252.959 |
| Líquido | 1.320.000 − 252.959 − 25.000 | 1.042.041 |

**Caso 2** (Splitter): sueldo 1.200.000 → 1.500.000 desde el 16-10, más el grupo `GO_SUELDO_HASTA_13`
(`CTR.SUELDO_BASE <= 1.300.000`) y el concepto `ASIG_TRAMO` (fijo 50.000, proporcional por segmento):
2 segmentos de 15 días; sueldo 600.000 + 750.000; BONO_10 = 120.000×15/30 + 150.000×15/30 = 135.000;
ASIG_TRAMO solo en el primer segmento = 25.000 (el grupo deja de cumplirse); descuento voluntario una vez = 25.000;
imponible 1.510.000 con topes e impuesto una sola vez; líquido 1.190.022.

**Liquidación real en la copia** (proceso 2026-10, 3 contratos): BONO_10 y DESC_VOLUNTARIO aplicados a los
3 contratos del grupo; `PayrollResultAccumulator` persistido; dos ejecuciones seguidas dan montos idénticos y
dejan una sola liquidación vigente.

## 9. Regresión

- Pruebas unitarias: 237/237.
- Diferencial motor 4002db0 (C2.4) vs C3.0, mismos antecedentes, 400 casos (200 con Splitter): 0 diferencias.
- Liquidaciones históricas en la copia migrada: mismo número, mismo líquido total y misma huella md5.
- Banco de regresiones (48 suites, bases restauradas y migradas): 925/925. Expectativas ajustadas por cambios
  intencionales (originales conservados como `*.pre_param.mjs`): ruta CT de 15 a 17 pasos y versión C3.0 (c1, c3, c4, motor)
  y catálogo de funciones de 21 a 22 (`VALOR_DATO`, func).
- Base `gpr`: migración aplicada (73/73), esquema sin diferencias, las 6 liquidaciones históricas con la misma huella;
  respaldo previo `gpr_pre_param_engine_20261029_220448_pg18.backup` con SHA-256 verificado. Las configuraciones de prueba
  (BONO_10, DESC_VOLUNTARIO, ASIG_TRAMO y sus grupos) existen solo en la base temporal `gpr_param_ensayo`.

## 10. Límites conocidos

- Las fórmulas POST no leen `LIQUIDO`, `TOTAL_DESCUENTOS` ni `COSTO_TOTAL_EMPLEADOR` (se conocen al final, en CT-09).
- La explicación guardada en `engineTrace` conserva los identificadores de referencia; las pantallas los muestran con código y nombre.
- La vista «Lo alimentan» es una estimación por marcas; en el cálculo rigen las marcas de cada línea.
- Solo la ruta Código del Trabajo tiene motor legal; los demás regímenes se simulan con `CONCEPT_SIMULATION`.
