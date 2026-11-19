# CONTAB-02 — Parametrización contable de Nómina, reglas Debe/Haber y preasientos económicos

**Fecha:** 2026-11-18. **Estado: DESPLEGADO en la base oficial `gpr`** (125 migraciones; API oficial reiniciada, PID 20920).

**Punto de partida verificado.** `gpr` en 124 migraciones con CONTAB-01 (`fb53f47` y `d3b26ce`): 0 cuentas, 0 reglas, 0 preasientos, sin permisos asignados. No se reconstruyó ningún módulo y no se tocó el motor remuneracional.

## 1. Cifras

| | Cantidad |
|---|---|
| Cuentas en tránsito creadas (catálogo inicial) | **24** |
| Conceptos de Nómina | 58 |
| Conceptos configurados (reglas completas, cobertura 100 %) | **44** |
| Reglas de contabilización creadas | **44** (una por concepto; los 9 aportes del empleador con contrapartida) |
| Conceptos pendientes | **1**: `HAB_F09_REEMBOLSO_GASTOS` (ver §4) |
| Conceptos no contabilizables | **13**: los 12 anteriores más `LICENCIA_MEDICA_APORTE_EMPLEADOR` (ver §4) |
| Cuentas financieras creadas | **0** (no se inventa el plan financiero) |
| Roles contables nuevos | 3 (`ACCOUNTING_ADMIN`, `ACCOUNTING_REVIEWER`, `ACCOUNTING_VALIDATOR`), sin usuarios |
| Incompatibilidades de roles nuevas | 6 |

## 2. Catálogo inicial de cuentas en tránsito

Son cuentas técnicas internas de GPR, no cuentas del libro mayor. Hay una cuenta por naturaleza contable compartida, no una por concepto. Todas rigen del 01-01-2026 al 31-12-9999 y están activas.

| Código | Denominación | Tipo · naturaleza | Clasificación económica | Imputación | Conceptos |
|---|---|---|---|---|---|
| TR-REM-SUELDOS | Sueldos y salarios | Gasto · deudora | Remuneración | Centro de costo | SUELDO_BASE, SEMANA_CORRIDA, LICENCIA_MEDICA_AJUSTE |
| TR-REM-HHEE | Horas extraordinarias | Gasto | Remuneración | CC | HORAS_EXTRAORDINARIAS, 1010 |
| TR-REM-BONOS | Bonificaciones, comisiones y aguinaldos | Gasto | Remuneración | CC | HAB_F02, F03, F04, F06, F07, F08 |
| TR-REM-GRATIF | Gratificaciones | Gasto | Remuneración | CC | GRATIFICACION |
| TR-REM-ASIG | Asignaciones imponibles | Gasto | Remuneración | CC | HAB_F01, HAB_F05 |
| TR-REM-ASIG-NOIMP | Asignaciones no imponibles | Gasto | Remuneración | CC | COLACION, MOVILIZACION |
| TR-REM-LICENCIAS | Licencias médicas de cargo del empleador | Gasto | Remuneración | CC | LICENCIA_MEDICA_CARENCIA, LICENCIA_MEDICA_COMPLEMENTO_TOPE |
| TR-REM-INDEMN | Indemnizaciones | Gasto | Indemnización | CC | (sin concepto de nómina aún) |
| TR-REM-AJUSTES | Ajustes y regularizaciones | Gasto | Ajuste | CC | HAB_F10_DIFERENCIA_RETRO |
| TR-GTO-APORTES | Aportes y cotizaciones del empleador | Gasto | Aporte patronal | CC | Debe de los 9 aportes del empleador |
| TR-PAS-AFP | AFP por pagar | Pasivo · acreedora | Obligación previsional | Empleador | AFP, AFP_COMISION |
| TR-PAS-SALUD | Salud por pagar | Pasivo | Obl. previsional | Empleador | SALUD, SALUD_ADICIONAL |
| TR-PAS-AFC | AFC por pagar | Pasivo | Obl. previsional | Empleador | AFC (trabajador) y Haber de AFC_EMPLEADOR |
| TR-PAS-APORTES | SIS y aportes previsionales del empleador por pagar | Pasivo | Obl. previsional | Empleador | Haber de SIS_EMPLEADOR y APORTE_21735_CCI, CEV y CRP |
| TR-PAS-MUTUAL | Mutualidad por pagar (Ley 16.744) | Pasivo | Obl. previsional | Empleador | Haber de MUTUAL_BASICA, ADICIONAL, EXTRAORDINARIA y SANNA |
| TR-PAS-IUT | Impuesto Único por pagar | Pasivo | Obl. tributaria | Empleador | IMPUESTO_UNICO |
| TR-PAS-APV | APV y ahorro voluntario por pagar | Pasivo | Obl. previsional | Empleador | APV_A, APV_B, AHORRO_VOLUNTARIO |
| TR-PAS-RJ | Retenciones judiciales por pagar | Pasivo | Retención judicial | Trabajador | RJ_PENSION_ALIMENTOS, RJ_EMBARGO, RJ_OTRA |
| TR-PAS-TERCEROS | Préstamos y descuentos de terceros por pagar | Pasivo | Obl. con terceros | Empleador | SIN_2200 |
| TR-ACT-ANTICIPOS | Anticipos de remuneraciones | Activo · deudora | Anticipo | Trabajador | (sin concepto de nómina aún) |
| TR-PAS-LIQUIDO | Remuneraciones líquidas por pagar (rol de sistema) | Pasivo | Líquido por pagar | Trabajador | Una línea por liquidación |
| TR-COMP-ASIGFAM | Asignación familiar por compensar | Activo | Compensación | Empleador | ASIGNACION_FAMILIAR (+ retroactiva) |
| TR-COMP-SUBSIDIOS | Subsidios por incapacidad anticipados por recuperar | Activo | Compensación | Trabajador | LICENCIA_MEDICA_SUBSIDIO_ANTICIPADO |
| TR-ACT-COBRO-TRAB | Remuneraciones pagadas en exceso por recuperar (rol de sistema) | Activo | Compensación | Trabajador | Corrección con líquido negativo y cobro registrado |

**Por qué existen las tres cuentas de compensación:**
- **Asignación familiar:** la financia el Fondo Único de Prestaciones Familiares (DFL 150) y se compensa en la declaración de cotizaciones. No es gasto del empleador.
- **Subsidio anticipado:** es recuperable de la entidad pagadora.
- **Cobro al trabajador:** cuando una corrección reduce lo ya pagado y existe el cobro registrado (`PayrollReceivable`), el saldo no es una menor obligación sino un activo.

## 3. Reglas de imputación implementadas

**Campos nuevos de cada regla** (sección «Contabilización» del Maestro de conceptos):
- **lado de imputación contable**: DEBE, HABER o SEGÚN OPERACIÓN;
- cuenta en tránsito;
- contrapartida, que solo se admite en aportes del empleador;
- tipo de operación económica;
- regla de importe: TOTAL o PORCENTAJE (líneas múltiples);
- prioridad y condiciones (régimen, empleador, tipo de proceso y signo del monto);
- vigencia y estado.

Las reglas se versionan: «Nueva versión» cierra la anterior el día previo, y no se editan ni se borran.

**Movimientos económicos.** Se eliminó la lógica de CONTAB-01 que creaba un movimiento espejo por cada concepto. Ahora:
- **Haber del trabajador:** un solo movimiento al Debe de su cuenta (gasto, o activo si es compensación).
- **Descuento del trabajador** (legal, voluntario o judicial): un solo movimiento al Haber de su obligación.
- **Aporte del empleador:** Debe al gasto patronal y Haber a la obligación previsional. Son dos cuentas distintas y justificadas, ya sea con contrapartida o con dos reglas.
- **Líquido:** una línea por liquidación al Haber de líquidos por pagar. Si es negativo y hay cobro registrado, va al Debe de pagado en exceso por recuperar.
- **Montos negativos:** invierten los lados (correcciones por diferencia, ajuste por licencia).
- **Correcciones del asistente y regularizaciones** (modo DIFERENCIA): se contabilizan tal cual. Solo una corrección en modo COMPLETO resta la liquidación que reemplaza, para no duplicar el regular.
- **Selección de reglas:** entre las que cumplen sus condiciones se aplica el nivel de menor prioridad. Varias reglas del mismo nivel reparten el monto por porcentaje, y cada lado debe sumar exactamente 100 %.

**Validación contable.** Un preasiento solo se revisa y se valida si cumple todo lo siguiente; si no, informa por qué en una lista de motivos con su código:
- Debe igual a Haber (`SIN_CUADRATURA`).
- Haberes menos descuentos de cada liquidación igual a su líquido (`LIQUIDO_NO_CONCILIADO`).
- Cada concepto contabilizado exactamente una vez (`COBERTURA_INCOMPLETA`), sin conceptos sin regla (`SIN_REGLA`) y sin un concepto no contabilizable con monto.
- Clasificación económica coherente (`CLASIFICACION_ECONOMICA`): una obligación previsional no puede ir a una cuenta de terceros, ni un aporte a la cuenta de un descuento.
- Centro de costo presente y del mismo empleador (`SIN_CENTRO_COSTO`, `CENTRO_COSTO_OTRO_EMPLEADOR`).
- Cuenta financiera en todas las líneas (`SIN_CUENTA_FINANCIERA`). Su ausencia no impide calcular ni liquidar remuneraciones; sí impide la contabilización.

**Flujo y segregación:**
- BORRADOR (lo prepara `PAYROLL_OPERATOR`) → REVISADO (`ACCOUNTING_REVIEWER`, distinto de quien preparó) → VALIDADO, listo para contabilizar (`ACCOUNTING_VALIDATOR`, distinto de quien preparó y de quien revisó).
- Un preasiento validado **no se reemplaza**. Si los resultados o la configuración cambian, se prepara su **reversa**, que es una copia con los lados invertidos y pasa por la misma revisión y validación. Validada la reversa, el original queda REVERSADO y se puede preparar la nueva versión.
- El ADMIN legado no revisa ni valida (son permisos de control).
- No existe contabilización financiera definitiva.

**Trazabilidad de cada línea:** fecha y período, empleador, proceso (regular o corrección N°), centro de costo, cuenta en tránsito, cuenta financiera, Debe, Haber, conceptos de origen, liquidaciones de origen (`resultIds`), operación, estado e historial.

## 4. Conceptos pendientes y no contabilizables

**Pendiente: `HAB_F09_REEMBOLSO_GASTOS`.** No es remuneración: reembolsa un gasto documentado. Su cuenta depende de la naturaleza del gasto reembolsado (viáticos, herramientas, traslados), y la fija la política del empleador. **Decisión humana:** imputarlo a una cuenta de gasto por naturaleza o a una cuenta transitoria de gastos por rendir. La pantalla muestra esta nota. Si aparece en una liquidación, el preasiento cuadra pero informa `SIN_REGLA` y no se aprueba.

**No contabilizables (13), revisados:**
- 10 modelos de la biblioteca (`MOD_F01`…`MOD_F10`), que no son productivos.
- `LICENCIA_MEDICA_DIAS` y `LICENCIA_MEDICA_SUBSIDIO_REFERENCIAL`, informativos.
- **Nuevo:** `LICENCIA_MEDICA_APORTE_EMPLEADOR`. El motor lo emite como `informative: true` («ya incluido» en carencia y complemento), así que contabilizarlo lo duplicaría.

**Régimen y empleador.** Las 44 reglas son generales porque las cuentas son independientes del régimen. Para un tratamiento distinto por régimen o empleador se agrega una regla con condición y mayor prioridad, sin tocar la general; la prueba lo verifica.

## 5. Preasientos de ejemplo

### Proceso regular cerrado

LE-001, período 2026-11, 2 liquidaciones. Calculado con la configuración desplegada en `gpr`, solo lectura.

| Lado | Cuenta en tránsito | Importe |
|---|---|---|
| Debe | TR-REM-SUELDOS | $8.300.000 |
| Debe | TR-GTO-APORTES | $497.979 |
| Haber | TR-PAS-LIQUIDO | $6.585.469 |
| Haber | TR-PAS-AFP | $751.218 |
| Haber | TR-PAS-SALUD | $459.661 |
| Haber | TR-PAS-IUT | $372.102 |
| Haber | TR-PAS-AFC | $249.000 |
| Haber | TR-PAS-APORTES | $229.830 |
| Haber | TR-PAS-TERCEROS | $81.750 |
| Haber | TR-PAS-MUTUAL | $68.949 |
| **Total** | | **Debe $8.797.979 = Haber $8.797.979** |

- El líquido por pagar ($6.585.469) es igual a la suma de los líquidos.
- CONTAB-01 mostraba $10.512.510 porque duplicaba en espejo los $1.714.531 de descuentos del trabajador. Ahora la cuadratura resulta de la economía del asiento.

### Corrección N°1

APV A, por diferencia: Haber TR-PAS-APV $71.250 / Debe TR-PAS-LIQUIDO $71.250. Contabiliza solo la diferencia y no duplica el regular.

### Corrección con negativos (solo en la copia, sintética)

| Lado | Cuenta | Importe | Origen |
|---|---|---|---|
| Haber | TR-REM-AJUSTES | $20.000 | Rectificación negativa de sueldo (regla condicionada de corrección) |
| Debe | TR-PAS-AFP | $2.000 | Diferencia negativa de AFP (efecto invertido) |
| Haber | TR-PAS-APV | $81.250 | APV A + APV B |
| Haber | TR-PAS-RJ | $15.000 | Retención judicial adicional |
| Haber / Debe | TR-GTO-APORTES / TR-PAS-AFC | $600 | Aporte AFC del empleador negativo |
| Debe | TR-ACT-COBRO-TRAB | $43.000 | Líquido negativo con cobro registrado |
| Debe | TR-PAS-LIQUIDO | $71.250 | Líquido negativo sin cobro |
| **Total** | | **Debe $116.850 = Haber $116.850** | |

## 6. Pruebas

| Prueba | Resultado |
|---|---|
| Unitarias del motor (`journal-builder.spec.ts`) | **19/19** |
| Suite API completa | **912/912** |
| Suite web | **53/53** |
| Tipos (API y web) y lint | sin errores |
| Funcional `test/contab02.functional.mjs` en copia aislada | **99/99** |
| Regresión de Nómina `nomina-ct.functional.mjs` en copia con CONTAB-02 | **4/4** (recálculo regular de octubre, 3 colaboradores, 49 líneas) |
| Migración en copia | aplicación, re-ejecución idempotente (sin cambios), reversión 125 → 124 y re-aplicación 125 |
| Interfaz (Vite sobre la copia) | mantenedor con clasificación económica; estado contable 44/1/13; sección del maestro con todos los campos; preasientos con motivos de bloqueo, revisión, validación y reversa |

**Cobertura de la prueba funcional:**
- **Sesiones:** contraseña + TOTP, con los roles reales.
- **Cuentas:** creación y modificación; duplicados de código, denominación y rol de líquidos; clasificación incompatible; inmutabilidad en la base.
- **Reglas:** Debe, Haber y Según operación; contrapartidas indebidas; clasificación incorrecta; doble contabilización; prioridad y condición; líneas múltiples 60/40 con exceso rechazado; versión que cierra la anterior.
- **Plan financiero por empleador:** independiente entre empleadores (cuentas de PRUEBA, solo en la copia).
- **Preasientos:** cuadratura, conciliación del líquido, una vez por concepto, aportes separados, centro de costo, trazabilidad, idempotencia.
- **Flujo:** segregación (preparar, revisar y validar; el ADMIN no aprueba), inmutabilidad, reversa y nueva versión, bloqueo de cierre retroactivo.
- **Correcciones:** APV A/B, AFP negativa, rectificación de haber, RJ, líquido negativo con cobro, concepto sin regla.
- **Alcance:** por empleador.
- **Datos protegidos:** 10 tablas con la misma huella.

**Errores corregidos durante las pruebas:**
- Dos filtros con `OR` duplicado dentro del mismo objeto, que Prisma pisa:
  - al acortar o desactivar una cuenta, contaba reglas de todas las cuentas (venía de CONTAB-01);
  - en la búsqueda de cuentas con texto y vigencia, se perdía el texto.

  Ambos ya están corregidos y cubiertos por la prueba.
- `test/contab01.functional.mjs` se reemplazó por `contab02`, porque sus expectativas (contrapartida espejo) quedaron obsoletas.

## 7. Migración, respaldo y reversión

- **Migración** `20261231090000_contab02_reglas_catalogo`:
  - columnas nuevas (clasificación económica; lado, operación, importe, prioridad, condiciones y reemplazo en reglas; tipo, reversa, período y revisión en preasientos; operación y liquidaciones en líneas);
  - disparadores `contab_*` actualizados;
  - permiso `accounting.journal.review`;
  - roles e incompatibilidades;
  - catálogo, reglas y su auditoría.

  Es aditiva e idempotente.
- **Respaldos** en `C:\Respaldos_GPR`:
  - `gpr_pre_contab02_20261118_2330.dump`: restaurado y probado en copia;
  - `gpr_pre_contab02_despliegue_20261118_2349.dump`: justo antes de aplicar;
  - ambos con `.sha256` verificado.
- **API anterior:** `C:\Respaldos_GPR\dist_d3b26ce_20261118`.
- **Reversión:** `docs/contabilidad/CONTAB-02_revertir.sql`, también en `C:\Respaldos_GPR\REVERTIR_CONTAB02.sql`.
  - Vuelve al estado CONTAB-01: restaura los disparadores originales y quita parametrización, roles y columnas.
  - Se detiene si ya hay preasientos revisados o reversados. En ese caso se restaura el respaldo.
  - La bitácora de auditoría es inmutable y conserva el registro.

## 8. Verificación del despliegue en `gpr`

- 125 migraciones; 24 cuentas; 44 reglas; 0 cuentas financieras; 0 preasientos.
- 3 roles contables sin usuarios; 6 incompatibilidades; 68 asientos de auditoría de la parametrización.
- API oficial reiniciada (PID 20920), health 200.
  - Rutas nuevas publicadas: 401 sin sesión, también en POST de revisión, reversa y validación.
  - Rutas existentes: 401 sin sesión.
- Web oficial (Vite :5173): sirve la página y la sección nuevas.
- **Huellas idénticas antes y después:** PayrollConcept, PayrollFormula, PayrollResult, PayrollResultDetail, PayrollProcess, PayrollRun, LegalParameter, PayrollConceptLaborRegime, Contract, PayrollReceivable y PayrollPeriod. Los procesos siguen en 1 cerrado, 1 aprobado y 1 calculado, sin cambios.

## 9. Permisos

| Función | Rol | Permisos | Usuarios |
|---|---|---|---|
| Administración de cuentas y reglas | `ACCOUNTING_ADMIN` (nuevo) | view, transit.manage, mapping.manage | 0 |
| Preparación de preasientos | `PAYROLL_OPERATOR` (existente; opera y calcula la nómina) | + view, journal.prepare | 0 |
| Revisión | `ACCOUNTING_REVIEWER` (nuevo) | view, journal.review | 0 |
| Validación | `ACCOUNTING_VALIDATOR` (nuevo) | view, journal.validate | 0 |

- **Incompatibilidades:** operador × revisor, operador × validador, revisor × validador, administrador contable × validador, SYSTEM_ADMIN × validador y SYSTEM_ADMIN × revisor.
- **ADMIN legado:** puede administrar y preparar (permisos no sensibles), pero no revisa ni valida.
- **Nadie quedó asignado.** No hay aprobador identificado, por lo que la validación queda pendiente sin bloquear el resto.

## 10. Campos contables antiguos y doble contabilización

**Campos `debitAccount`, `creditAccount` y `clearingAccount`:**
- Solo `1010` los usa: haber `11400500` y simbólica `REM_HAB`.
- Ningún proceso contable los lee; solo los formularios de concepto y la duplicación.
- No generan movimientos, así que no hay duplicidad.
- Se conservan y la sección «Contabilización» los muestra como referencia histórica.
- `11400500` parece un código del plan financiero real, por lo que no se asumió equivalencia.

**Transición propuesta:** cuando exista el plan financiero, registrarlo y mapear TR-REM-HHEE. Después se pueden ocultar esos campos en «Definición técnica de haberes» y, sin dependencias, retirarlos en una migración posterior.

**Retenciones judiciales:**
- El módulo RJ registra «devengos» con cuentas de texto en `rj_contabilizacion` (0 filas). Duplicaría el mismo hecho económico que ya contiene el preasiento: el Haber de TR-PAS-RJ.
- Decisión aplicada: el preasiento de Nómina es la **única fuente** del movimiento contable de la retención. El registro del módulo RJ queda como control del submódulo.
- Si existen devengos RJ del período, el preasiento lo advierte (`RJ_DEVENGO_MODULO`) para no contabilizar ambos.

## 11. Pendientes que dependen de decisiones humanas o del plan financiero real

1. **Asignar personas** a `ACCOUNTING_ADMIN`, `PAYROLL_OPERATOR`, `ACCOUNTING_REVIEWER` y `ACCOUNTING_VALIDATOR`: personas distintas, desde Seguridad → Usuarios. Las incompatibilidades se aplican solas.
2. **Plan financiero de cada empleador:** registrar sus cuentas reales y mapear las 24 cuentas en tránsito. Mientras falte, los preasientos cuadran pero no pueden revisarse ni validarse.
3. Decidir el tratamiento de `HAB_F09_REEMBOLSO_GASTOS`.
4. Confirmar con contabilidad el catálogo y las agrupaciones propuestas, por ejemplo una sola cuenta de gasto patronal o separar la mutualidad.
5. Concepto de anticipo de remuneraciones e indemnizaciones (Finiquitos): las cuentas existen, pero aún no hay conceptos de nómina que las usen.
6. Retiro de los campos contables antiguos y ajuste del flujo de devengos del módulo RJ, según §10.
7. Integración con el módulo contable (asientos definitivos y exportación). La estructura deja el preasiento validado, inmutable y trazable.
