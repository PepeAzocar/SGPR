# Secuenciador configurable de Nómina (SEQ-001)

Pantalla: **Utilidades → Def. Proc. Cálculo** (`/payroll-formulas`), página **«Define Cálculo Nómina»**, pestaña **«Secuencia de ejecución»**.

## 1. Qué cambia

Antes, el orden lo calculaba `AlgorithmRegistry.plan()` (`apps/api/src/payroll-engine/algorithm.ts`): dependencias declaradas en el código y, en los empates, orden alfabético. No había un campo de orden ni forma de insertar pasos.

Ahora el ejecutor (`PayrollEngineService.calculate`, `payroll-engine.service.ts`) ejecuta el **plan de secuencia ACTIVO vigente al cierre del período**, ordenado por **posición numérica**. Si no hubiera plan activo, usa el orden anterior.

Los cinco atributos quedan separados:

| Atributo | Dónde vive |
|---|---|
| Identificador | `PayrollSequenceStep.code` (`CT-02`, `CORE-FORMULAS`, `CFG-BONO-ESPECIAL`) |
| Posición de ejecución | `PayrollSequenceStep.sequence` (1000, 1100, 1450…) |
| Dependencias | Las del algoritmo (código) o, en un paso configurable, el ancla de su zona más las declaradas (`dependsOn`) |
| Aplicabilidad | Sin cambios: versiones PROC-001 por contrato (`CalculationProcedureVersion`) |
| Versión y vigencia | `PayrollSequencePlan` (versión, BORRADOR/ACTIVO/DESCARTADO, vigencia desde/hasta) |

La migración `20261114090000_payroll_sequence_plan` siembra el plan **v1 ACTIVO desde 1900-01-01** con el orden exacto del motor C3.0, numerado de 100 en 100. No cambia ningún resultado.

## 2. Tipos de paso

- **LEGAL y CORE** (algoritmos TypeScript: CT-01…CT-10, CORE-ANTECEDENTES, CORE-SPLITTER, CORE-FORMULAS, CORE-FORMULAS-POST, CORE-ACUMULADORES). No se crean, eliminan ni editan desde la interfaz; **conservan su orden relativo validado** y solo se pueden renumerar. El usuario **no puede crear algoritmos legales**: el motor no tiene esa capacidad.
- **CONFIGURABLE (`CFG-*`)**: pasos que el motor interpreta con el evaluador de fórmulas existente (no hay un segundo motor). Evalúan las fórmulas de conceptos no legales ligadas a su código (campo «Paso de ejecución» de la versión de fórmula en el Maestro de conceptos). Solo se aceptan en las zonas que el evaluador sabe ejecutar:
  - **PRE**: después de CT-01 y antes de CT-02. Antes de la gratificación y de las bases legales; aquí van los haberes imponibles y tributables. Etapas funcionales: HABERES, HABERES_NO_IMPONIBLES, AJUSTES_PREVIOS.
  - **POST**: después de CT-08 y CT-10 y antes de CT-09. Después de impuesto y aportes, antes de totales; aquí van descuentos de terceros o voluntarios, aportes y haberes no imponibles, con acumuladores. Etapas: DESCUENTOS_TERCEROS, DESCUENTOS_VOLUNTARIOS, APORTES_EMPLEADOR, HABERES_NO_IMPONIBLES, OTROS.

## 3. Validaciones (`apps/api/src/payroll-engine/sequence.ts`, `validateSequence`)

- Posiciones enteras, positivas y únicas; identificadores únicos con formato `CFG-*`.
- Ningún algoritmo legal o de núcleo falta, sobra ni cambia de orden relativo.
- Dependencias inexistentes, autodependencias y **ciclos**.
- **La posición nunca contradice una dependencia**: todo lo que un paso necesita va antes.
- **Posición incompatible**: un paso configurable fuera de su zona interpretable.
- **Fórmulas** (al consultar o activar):
  - El paso al que están ligadas existe.
  - Su etapa coincide con la zona del paso.
  - Los conceptos que leen (`CONCEPTO_X` o «Depende de») se calculan en una posición anterior, sea una fórmula de otro paso o un algoritmo legal. Ejemplo: GRATIFICACION la produce CT-02, así que no se puede leer antes.
- En ejecución, una fórmula vigente ligada a un paso que no existe en el plan del período **bloquea** la liquidación: nunca se omite en silencio.

## 4. Versionamiento, vigencia y auditoría

- Un plan nuevo es un **borrador** que copia otro plan. Solo un borrador admite insertar, mover o quitar pasos configurables.
- **Activar** (solo ADMIN) exige que el plan sea válido con las fórmulas y que la vigencia no alcance períodos de Nómina cerrados. El plan anterior queda vigente hasta el día previo, de modo que los recálculos históricos usan el plan de su período. Dos planes activos no se superponen (restricción `EXCLUDE`).
- Por triggers, los planes activos o descartados y sus pasos no se modifican, y ningún plan se elimina. La bitácora `PayrollSequenceEvent` registra creación, inserción, movimiento, retiro, activación, cierre de vigencia y descarte, con usuario y fecha.
- La traza del motor registra `sequencePlan` (id y versión) y el orden realmente ejecutado.

## 5. Cómo insertar un procedimiento entre CT-01L y CT-02

1. Abrir *Define Cálculo Nómina → Secuencia de ejecución* y seleccionar el plan activo.
2. Pulsar **«Nueva versión (copia del plan seleccionado)»** e indicar el motivo. Queda un borrador.
3. En **«Insertar procedimiento configurable»**:
   - Identificador `CFG-BONO-ESPECIAL`, nombre y descripción.
   - Zona **PRE** y etapa **HABERES**.
   - **Ubicar después de: 1400 · CT-01L**. El sistema calcula la posición 1450, entre 1400 y 1500; también se puede escribir la posición exacta.
   - Pulsar **Insertar**.
4. Pulsar **«Simular orden de ejecución»** y comprobar CT-01L → CFG-BONO-ESPECIAL → CT-02, con el plan marcado como ejecutable.
5. En *Maestro de conceptos*, en la versión de fórmula del concepto: etapa **PRE**, **Paso de ejecución = CFG-BONO-ESPECIAL**. Luego aprobar y activar la fórmula.
6. Volver al borrador. La tabla muestra la fórmula ligada al paso y el plan como «Válido». Indicar «Vigente desde» (un período abierto) y pulsar **Activar** (ADMIN).
7. Calcular el proceso. En *Trazabilidad del cálculo*, el paso aparece entre CT-01L y CT-02.

Mover un paso: botón **Mover** con una posición o «después de CÓDIGO». Quitar: **Quitar** (solo configurables y solo en un borrador).

## 5b. Administración completa sin programación (SEQ-002)

Todo se hace en *Define Cálculo Nómina → Secuencia de ejecución*, siempre sobre un **borrador** (botón «Nueva versión»):

| Acción | Cómo |
|---|---|
| Crear un procedimiento | «Insertar procedimiento configurable» (identificador `CFG-…`, nombre, zona, etapa funcional, «Ubicar después de» o posición, dependencias) |
| Editar | Botón **Editar** del paso: nombre, descripción, zona, etapa funcional y dependencias (los algoritmos legales no se editan) |
| Ordenar | **Mover** (posición o «después de CÓDIGO»); la posición nunca puede contradecir una dependencia |
| Desactivar / activar | **Desactivar** conserva el paso en la versión pero no lo ejecuta: sus fórmulas no se calculan y la traza lo informa («no calculado: paso desactivado»). Se rechaza si otro paso depende de él o si una fórmula activa lee un concepto que solo calcula ese paso (nunca se lee un cero supuesto). **Activar** lo reincorpora |
| Fórmulas del paso | La tabla «Fórmulas de los pasos configurables» muestra cada versión (estado, vigencia, expresión, dependencias) con **Editar fórmula**, que abre el Maestro de conceptos en ese concepto. Allí se cambian expresión, condiciones, parámetros (`PARAM`: *Def. Proc. Cálculo → Parámetros*), dependencias y vigencia, y se elige el «Paso de ejecución» |
| Simular el orden | **Simular orden de ejecución** |
| Simular y comparar resultados | Elegir un **proceso regular** y pulsar **Comparar resultados**: calcula el proceso dos veces **sin grabar liquidaciones** —con el plan vigente y con el borrador, incluidas sus fórmulas aún no activas— y muestra por colaborador el estado, el líquido antes/después y los conceptos que cambian. Queda registrado en la bitácora (SIMULACION) |
| Activar la versión | «Vigente desde» (período abierto) + **Activar** (ADMIN). Después se activan las fórmulas nuevas ligadas a sus pasos: una fórmula ligada a un paso solo se activa si el paso existe y está activo en el plan vigente desde su fecha |

Validaciones automáticas al guardar, consultar y activar: dependencias inexistentes, ciclos (entre pasos y entre conceptos), contradicción posición/dependencia, posición fuera de zona, referencias a conceptos inexistentes o que se calculan después o en un paso desactivado, fórmulas activas sin paso (las versiones aún no activas ligadas a pasos de otro plan solo se advierten). En el cálculo: un concepto no elegible vale cero legítimo para quien lo lee; un error de cálculo (p. ej., división por cero) bloquea la liquidación con el motivo, nunca supone un monto.

## 6. API (`/api/payroll-sequence`)

| Ruta | Rol |
|---|---|
| `GET catalog`, `GET plans`, `GET plans/:id` (con validación), `GET plans/:id/simulate`, `GET effective?on=AAAA-MM-DD` | ADMIN, RRHH |
| `POST plans`, `POST plans/:id/steps`, `PATCH plans/:id/steps/:code`, `DELETE plans/:id/steps/:code` | ADMIN, RRHH |
| `POST plans/:id/activate`, `POST plans/:id/discard` | ADMIN |

## 7. Límites declarados

- Solo hay zonas interpretables para el régimen Código del Trabajo (el único con motor legal).
- Entre CT-02 y CT-08 no se pueden insertar pasos configurables: ahí ya se calcularon las bases y aún no el impuesto, y el evaluador no tiene semántica definida para esa zona.
- El descuento sindical sigue en CT-07S (SG-01); el concepto 2200 no se implementó.
