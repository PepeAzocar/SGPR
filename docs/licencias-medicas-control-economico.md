# Licencias Médicas — Control Económico y Reembolsos (LM-8)

Ruta: **Gestión de Personas → Licencias Médicas → Control Económico y Reembolsos** (`/medical-leaves/economic-control`).
La opción anterior «Licencias Médicas» pasa a ser un submenú con **Registro de licencias** (`/medical-leaves`, sin cambios) y este mantenedor.

## 1. Qué responde

Para cada licencia y en forma consolidada:

| Medida | Origen (sin recalcular) |
|---|---|
| Proyectado por recuperar | Valorización vigente del motor de licencias (`MedicalLeaveValuation`, reglas LM-VALOR), solo con derecho a reembolso (legal por continuidad o convenio de anticipo) |
| Reconocido | Movimientos `RECONOCIMIENTO` + `AJUSTE` − `RECHAZO` del componente principal |
| Recuperado | Movimientos `RECUPERACION` / `REGULARIZACION` (asignaciones de pagos y reversos) |
| Saldo proyectado pendiente | Proyectado − recuperado, mientras la entidad no se pronuncia (**no es deuda reconocida**) |
| Saldo reconocido pendiente | Reconocido vigente − recuperado, por componente |
| Diferencia de proyección | Proyectado por recuperar − reconocido |
| Devolución pendiente | Recuperado sobre lo reconocido vigente (p. ej. rechazo posterior al pago) |
| Aporte empresarial | Proyectado (condicionado a obligación), devengado y pagado (Nómina definitiva o comprobante), clasificado por el catálogo sin duplicar |

Todo se deriva en el servidor en centavos enteros (pesos chilenos); no se guardan totales.

## 2. Modelo de datos (migración `20261113090000_lm8_economic_control`)

Aditiva sobre LM-3/LM-5B:

- `MedicalLeaveEconomicEntry`: `component` (PRINCIPAL, COTIZACIONES, REAJUSTES, INTERESES, OTRO), `informedAmount` (monto informado por la entidad), `contributionTypeCode` (tipo del catálogo). La relación muchos-a-muchos pago ↔ licencia son las asignaciones (`RECUPERACION` con `reimbursementId`): un pago reparte en varias licencias y una licencia recibe varios pagos.
- `InstitutionalReimbursement` (cabecera del pago): fecha de contabilización, banco, cuenta, número de operación, medio de pago, documento o nómina de respaldo y cierre de la conciliación (`closedAt/closedBy/closeNote`). Índice único parcial por empresa + banco + operación (las anuladas no cuentan). Los datos bancarios son inmutables (trigger).
- `InstitutionalReimbursementDifference`: MAYOR_PAGO, MENOR_PAGO, SIN_IDENTIFICAR, DEVOLUCION, REDONDEO, OTRO; estados EN_REVISION → JUSTIFICADA / RECHAZADA / ANULADA. No se eliminan; una diferencia resuelta no se modifica.
- `MedicalLeaveContributionType` + `MedicalLeaveContributionTypeVersion`: catálogo versionado (fundamento, estamentos, condiciones, fórmula, naturaleza, dimensión, conceptos de Nómina, recuperabilidad con fundamento, tratamiento en Nómina, vigencia, validación). Versiones inmutables; solo se cierra su vigencia.
- `MedicalLeaveRecoveryTerm`: plazo de cobro por régimen de procedimiento (fecha de emisión) y entidad pagadora.
- Estados económicos nuevos: `DIFERENCIA_EN_REVISION`, `DEVOLUCION_PENDIENTE`, `CERRADA`.
- Permisos: `medical_leaves.economic.view | register | modify | reconcile | approve | reverse | catalog`, asignados a los perfiles existentes (finanzas: consulta, registro, modificación, conciliación y reversión; auditor: consulta; administrador del sistema: todos; **aprobación solo administrador**).

Siembra (pendiente de validación del usuario, `validated = false`):
- APE-01 … APE-05 (versión 1, desde 1900-01-01). APE-02 (dimensión BRECHA) y APE-03 (dimensión TOPE) referencian el mismo concepto `LICENCIA_MEDICA_COMPLEMENTO_TOPE`.
- Plazo `mlrt-c3906-2026`: licencias emitidas desde el 02-05-2026, pago dentro de los diez primeros días del mes siguiente al reconocimiento (Circular SUSESO N.º 3.906; Dictamen O-01-S-02937-2026). Licencias anteriores: procedimiento previo, plazo **no parametrizado**.

## 3. Reglas

- **Componentes:** cotizaciones, reajustes e intereses solo se recuperan contra lo reconocido del mismo componente; las reglas LM-3..LM-7 operan sobre el principal.
- **Sobre lo reconocido:** un pago superior al saldo no se aplica (409). Se asigna el saldo y, si se informa el monto de la entidad, la diferencia queda registrada **en revisión**; la licencia pasa a «diferencia en revisión».
- **Cierre de la conciliación:** recibido = asignado + diferencias **justificadas**; ninguna diferencia en revisión. Cerrada, no admite asignaciones, reversos ni anulación (trigger); se reabre solo con permiso de aprobación y motivo.
- **Concurrencia:** cabecera y licencias se bloquean (`FOR UPDATE`, en orden) antes de leer el saldo: dos conciliaciones simultáneas no aplican dos veces el mismo saldo.
- **Duplicados:** banco + número de operación únicos por empresa; igual fecha y monto solo advierte.
- **Otra empresa:** una asignación o diferencia con una licencia de otra empresa se bloquea.
- **Sin derecho a reembolso:** no admite recuperaciones; el subsidio es referencial.
- **Rechazo posterior al pago:** devolución pendiente hasta registrar la restitución (`REGULARIZACION` negativa con motivo).
- **Aportes sin duplicar:** cada importe (línea de Nómina o comprobante) se clasifica una vez. El complemento de Nómina se reparte entre APE-03 (tope) y APE-02 (brecha) en la proporción de la brecha cubierta (LM-7); la suma es exactamente el pago. Un importe que calza con varios tipos sin dimensión se imputa al primero y se informa.
- **Períodos de Nómina cerrados:** un aporte respaldado por una liquidación definitiva solo se revierte con autorización expresa (`approval`) y permiso de aprobación; la liquidación no cambia (triggers B3). Una versión o desactivación del catálogo con vigencia dentro de períodos cerrados exige `retroactiveAuthorization` y permiso de aprobación.
- **Vinculaciones históricas:** estamento, unidad, centro de costo y posición se leen de las Clases de Datos (`DataClassReader.contractValues`) a la fecha de inicio de la licencia; si faltan, del contrato (se indica el origen).
- **Estados:** el estado económico es independiente del administrativo; cada cambio queda en `MedicalLeaveAudit` (`FINANCIAL_STATUS`, de → a, motivo).

## 4. API

| Método y ruta | Permiso |
|---|---|
| `GET /medical-leave-economics/dashboard` (filtros: empresa, período, entidad, estamento, unidad, centro de costo, trabajador, estado) | economic.view |
| `GET /medical-leave-economics/projections` (todas las versiones) | economic.view |
| `GET /medical-leave-economics/leaves/:id` (detalle; documentos y auditoría según permisos) | economic.view |
| `POST /medical-leave-economics/leaves/:id/close` · `/reopen` | economic.approve |
| `GET /medical-leave-economics/reports?groupBy=leave\|payer\|period\|costCenter\|staffCategory\|area\|legalEntity\|employee&format=json\|xlsx\|csv` | economic.view |
| `GET/POST /medical-leave-economics/catalog`, `POST …/catalog/:code/versions`, `POST …/catalog/:code/deactivate` | view / catalog |
| `GET/POST /medical-leave-economics/terms` | view / approve |
| `POST /institutional-reimbursements` (cabecera con datos bancarios) · `/:id/documents` | economic.register |
| `POST /institutional-reimbursements/:id/allocations` (con `component`, `informedAmount`) · `/:id/close` | economic.reconcile |
| `POST /institutional-reimbursements/:id/differences` | economic.modify |
| `POST /institutional-reimbursements/:id/differences/:d/resolve` · `/:id/reopen` | economic.approve |
| `POST /institutional-reimbursements/:id/allocations/:e/reverse` · `/:id/annul` | economic.reverse |
| `POST /medical-leaves/:id/economic-entries/:e/reverse` (con `approval` para períodos cerrados) | medical_leaves.finance |

## 5. Manual operativo breve

**Registrar una transferencia recibida.** Pestaña *Registro de reembolsos* → «Registrar ingreso»: empresa receptora, tipo y nombre de la entidad pagadora, fecha de recepción y de contabilización, monto, referencia de la entidad, banco, cuenta, número de operación, medio de pago y nómina de respaldo → *Registrar*. Si existe otro ingreso de la misma entidad con igual fecha y monto, se muestra una advertencia (no se bloquea). Seleccione el ingreso e incorpore el comprobante (sin comprobante no se asigna).

**Asociarla a varias licencias.** En el ingreso seleccionado → «Distribuir el saldo por conciliar»: busque por número de licencia, trabajador o RUT; agregue una fila por licencia (y por componente: principal, cotizaciones, reajustes, intereses), con el monto informado por la entidad y el monto asignado → *Asignar*. La línea superior muestra siempre **Monto recibido = asignado + sin asignar**. Una distribución inválida no registra nada (todo o nada).

**Registrar recuperaciones parciales.** Cada pago parcial es un ingreso propio asignado a la misma licencia; el estado pasa a «Recuperación parcial» y luego a «Recuperación completa». La cuenta corriente de la licencia muestra cada pago con el saldo posterior.

**Consultar saldos pendientes.** Pestaña *Panel económico*: filtre y pulse un indicador (p. ej. «Saldo reconocido pendiente») para ver las licencias que lo originan. *Detalle por licencia* muestra proyecciones, resoluciones, reembolsos, componentes, diferencias, aportes, saldo vigente, vencimiento, documentos y trazabilidad.

**Tipificar aportes empresariales.** Los aportes pagados por Nómina se clasifican solos por concepto (APE-01 carencia; APE-02/APE-03 complemento, repartido sin duplicar). Para un aporte con comprobante, registre el movimiento `COSTO_EMPLEADOR` con su naturaleza y, si corresponde, el tipo del catálogo. En *Catálogo de aportes*: «Nuevo tipo de aporte», «Nueva versión» (la anterior se conserva y rige hasta el día previo) o «Desactivar» (cierra la vigencia).

**Corregir una conciliación.** Diferencias: regístrelas con justificación (en revisión) y que un aprobador las justifique o rechace. Asignación equivocada: *Revertir* (queda el original y su reverso). Conciliación cerrada: un aprobador la *Reabre* con motivo, se corrige y se vuelve a cerrar. Pago a anular: primero revierta sus asignaciones. Correcciones sobre aportes de períodos de Nómina cerrados: solo con autorización expresa.

**Consultar y exportar indicadores.** Pestaña *Reportes y exportación*: filtre, elija la agrupación (licencia, entidad pagadora, período, centro de costo, estamento, unidad, empresa o trabajador) y exporte a **Excel** (hojas Reporte, Detalle por licencia y Parámetros) o **CSV**. La pantalla indica si total = Σ grupos = Σ licencias. «Historial de proyecciones» lista todas las versiones del cálculo.

## 6. Pendientes del usuario

- Validar el catálogo APE-01…05 (fundamentos, recuperabilidad, tratamiento) y el plazo de la Circular 3.906; no se encontró en fuentes oficiales la «Circular SUSESO N.º 3919 de agosto de 2026» citada en el requerimiento.
- Parametrizar plazos para licencias emitidas antes del 02-05-2026 y por entidad o convenio.
- Días autorizados: el modelo solo registra la licencia completa autorizada; las reducciones parciales no tienen días autorizados propios.
- Aplicar la migración en `gpr` con respaldo previo (no se aplicó a la base real).
