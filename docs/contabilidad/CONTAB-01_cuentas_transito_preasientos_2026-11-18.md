# CONTAB-01 — Plan de Cuentas en Tránsito, asociación de conceptos y preasientos de Nómina

**Fecha:** 2026-11-18.

**Estado:**
- Implementado y probado en la copia aislada `gpr_tmp_contab`, restaurada desde el respaldo actual y ya eliminada.
- **Aplicado en la base oficial `gpr` el 2026-11-18, con autorización del usuario** (ver §7).

## 1. Revisión previa del modelo

| Hallazgo | Consecuencia en el diseño |
|---|---|
| `PayrollConcept` es **global**, sin empleador. | El plan en tránsito y la asociación de conceptos son globales. La separación por empleador está en el plan financiero, el mapeo y los preasientos. |
| El concepto ya tenía `debitAccount`, `creditAccount` y `clearingAccount` como **texto libre**. Solo 1 de 58 los usa (`REM_HAB` / `11400500`). | No se modifican ni se migran: se conservan íntegros. La asociación nueva va en tablas aparte. |
| **No existe** un plan de cuentas financiero en GPR. | Se crea un registro **mínimo** de cuentas financieras por empleador, que nace **vacío**. No se inventan cuentas ni se construye un módulo contable. |
| Las cotizaciones de cargo del empleador son líneas `DEDUCTION` con `employerCost = true`. | Se tratan como **aporte del empleador**: Debe gasto y Haber pasivo, con la contrapartida obligatoria. |
| Las correcciones del asistente se calculan en modo `DIFFERENCE`: las líneas **ya son la diferencia** (p. ej., la corrección N°1 es APV +$71.250 con líquido −$71.250). | El preasiento de una corrección toma las líneas tal cual. Solo restaría la liquidación reemplazada si una corrección viniera en modo `FULL`. |
| Dentro de un proceso regular, los recálculos encadenan secuencias, y la vigente es `isCurrent`. | El preasiento usa las liquidaciones vigentes del proceso (`isCurrent`, no anuladas). |
| Hay líneas informativas (`informative`) y modelos de la biblioteca (`MOD_F*`). | Son «No contabilizables»: no generan asiento. |

## 2. Modificaciones

### Fase 1 — Mantenedor de cuentas en tránsito

**Ubicación:** Nómina → «Plan de cuentas en tránsito», pestaña «Cuentas en tránsito».

**Campos:**
- código único;
- denominación y descripción;
- naturaleza (Deudora o Acreedora);
- tipo (Gasto, Pasivo, Activo o Puente);
- imputación (por centro de costo, consolidada por empleador o por trabajador);
- rol opcional «Remuneraciones líquidas por pagar», que es la contrapartida por defecto;
- vigencia desde y hasta;
- estado.

**Operaciones:** crear, consultar, buscar (código, denominación o descripción), filtrar por estado y vigencia, modificar, desactivar e historial.

**Validaciones:**
- formato del código y unicidad;
- denominación activa sin duplicar;
- una sola cuenta activa con el rol de líquidos por pagar;
- vigencia coherente;
- no se desactiva ni se acorta una cuenta que tenga asociaciones o mapeos activos (el mensaje indica los conceptos afectados).

**Sin efecto retroactivo:**
- El código no cambia nunca.
- Naturaleza, tipo e imputación no cambian si la cuenta tiene asociaciones, mapeos o líneas de preasiento.
- No hay eliminación física: lo impiden el servicio y la base.

### Fase 2 — Conceptos de Nómina

**Maestro de conceptos de nómina**, nueva sección «Contabilización». Es independiente de «Guardar concepto», que no cambia.
- Selector **Cuenta en tránsito** alimentado desde el mantenedor, con el lado indicado (Debe o Haber).
- Selector **Contrapartida**, opcional. Por defecto es la cuenta de líquidos por pagar; es obligatoria en los aportes del empleador.
- Vigencia de la asociación y lista de sus versiones, con «Cerrar vigencia».

**Pestaña «Conceptos de nómina»:** estado contable de cada concepto. Al cargar sin asociaciones quedaron:
- **46 «Pendiente de configuración contable»**;
- 12 «No contabilizable»: 10 modelos de la biblioteca y 2 informativos de licencias.

**Reglas de la asociación:**
- Varios conceptos pueden compartir una misma cuenta.
- Un concepto pendiente **se sigue calculando**; solo su línea de preasiento queda «pendiente de mapeo».
- Las asociaciones se **versionan**. Una nueva cierra la anterior el día previo; no se editan ni se borran.
- No se cierra ni se reemplaza una asociación que use un preasiento ya validado.
- Coherencia Debe/Haber:
  - un haber no puede usar cuenta de pasivo;
  - un descuento no puede usar cuenta de gasto;
  - en un aporte, la cuenta del concepto es el gasto y la contrapartida es el pasivo.

**Sin cambios en los conceptos:** ninguna fórmula, cálculo, parámetro legal ni liquidación cambia. Las huellas de `PayrollConcept`, `PayrollFormula`, `PayrollResult`, `PayrollResultDetail`, `PayrollProcess`, `PayrollRun`, `LegalParameter` y `PayrollConceptLaborRegime` son idénticas antes y después de toda la prueba.

### Fase 3 — Asociación con el plan financiero

**Ubicación:** pestaña «Cuenta financiera por empleador».

**Cuentas financieras:** registro mínimo por empleador, con código, denominación, vigencia y estado. No se borran, y su código y empleador no cambian.

**Mapeo** (cuenta en tránsito → cuenta financiera):
- datos: **empleador**, **cuenta en tránsito**, **cuenta financiera**, dimensiones opcionales (**centro de costo**, **régimen**), **vigencia**, **estado** e **historial**;
- precedencia al resolver: centro de costo + régimen, luego centro de costo, luego régimen y por último general;
- el centro de costo solo aplica a cuentas imputadas por centro de costo.

**Independencia por empleador:** una misma cuenta en tránsito se vincula a cuentas financieras distintas según el empleador. En la prueba, `TR-GASTO-REM` va a 5101 en LE-001 y a otra 5101 en DEMO-GPR.

**Estados visibles:** «Vinculada», «Solo por dimensión» y «Pendiente de asociación».

**Validaciones:**
- la cuenta financiera y el centro de costo deben ser del mismo empleador;
- vigencias sin traslapo;
- el mapeo no se modifica: se cierra y se versiona.

### Fase 4 — Preasientos

**Ubicación:** pestaña «Preasientos». Los preasientos se preparan desde procesos calculados, aprobados o cerrados.

**Reglas por línea de liquidación.** Cada línea genera **dos** líneas contables:

| Tipo de línea | Debe | Haber |
|---|---|---|
| Haber imponible o no imponible | cuenta del concepto | contrapartida (líquidos por pagar) |
| Descuento legal, voluntario o retención judicial | líquidos por pagar | cuenta del concepto |
| Aporte del empleador | gasto | pasivo |

Un monto negativo invierte los lados.

**Agrupación:** por naturaleza, cuenta, cuenta financiera, centro de costo o trabajador (según la imputación) y pendiente.

**Dimensiones:** empleador, régimen, período, centro de costo y tipo (regular o corrección N°).

**Controles:**
- **Cuadratura:** Debe = Haber.
- **Cuadratura del líquido:** el saldo de líquidos por pagar debe igualar la suma de los líquidos de las liquidaciones.
- **Pendientes:** se identifican las líneas sin cuenta en tránsito, sin contrapartida o sin cuenta financiera.

**Versiones:**
- Volver a generar sin cambios **no** crea otra versión (idempotente).
- Si cambian los resultados o la configuración, se crea una nueva versión y la anterior queda «REEMPLAZADO»; no se borra.

**«Validar (listo para contabilizar)»:**
- exige cuadratura, que no haya pendientes y que el preasiento siga reflejando los resultados actuales;
- requiere el permiso de control `accounting.journal.validate`, que ningún rol legado obtiene implícitamente;
- segregación de funciones: quien genera no valida;
- **no** contabiliza: no existe contabilización definitiva.

### Fase 5 — Integridad y seguridad

1. **Respaldo verificable:** `C:\Respaldos_GPR\gpr_pre_contab01_20261118_2144.dump`.
   - SHA-256 `7374e459bc6c60b42ba7b4f46e278fbd8dc3c15187a6002201ed439cf6bb4003`; `sha256sum -c` OK.
   - Índice legible (362 TABLE DATA) y restaurado en la copia.
2. **Migración aditiva, idempotente y reversible.** En la copia, ejecutarla dos veces no da errores. La reversión está en `docs/contabilidad/CONTAB-01_revertir.sql` y en `C:\Respaldos_GPR\REVERTIR_CONTAB01.sql`, y fue probada: 124 → 123 → 124 migraciones.
3. **Pruebas solo en la copia aislada `gpr_tmp_contab`.** Se recreó desde el respaldo para cada corrida y ya está eliminada.
4. **Datos históricos:** ninguna tabla existente se altera; la migración solo crea.
5. **Permisos nuevos, no asignados a ningún rol:**
   - `accounting.view`;
   - `accounting.transit.manage`;
   - `accounting.mapping.manage`;
   - `accounting.journal.prepare`;
   - `accounting.journal.validate`, que es de control.
   La consulta también se admite con `payroll.view` o `payroll.manage`.
   **Alcance por empleador:** cuentas financieras, mapeos y preasientos se rigen por `UserLegalEntityScope`, y un usuario de otro empleador recibe 403.
6. **Vigencias y versionamiento:** se aplican en asociaciones y mapeos. Los traslapos los bloquean el servicio y la base mediante los disparadores `contab_*`.
7. **Idempotencia:** en la migración y en la generación de preasientos (huella SHA-256 y bloqueo por proceso).
8. **Auditoría:** cada alta, modificación, desactivación, cierre de versión, generación y validación queda en la bitácora común `mantenedor_auditoria`, con autor y motivo. Se consulta con «Historial».
9. **Nóminas cerradas:** solo se leen. Las huellas de resultados y procesos son idénticas.
10. **Ningún recálculo:** el módulo no llama al motor de nómina.

**Defensa en la base** (los disparadores `contab_*`):
- impiden eliminaciones;
- impiden cambios retroactivos en asociaciones y mapeos;
- vuelven inmutables las líneas y el contenido de un preasiento;
- solo permiten las transiciones BORRADOR → VALIDADO y BORRADOR/VALIDADO → REEMPLAZADO;
- impiden validar sin cuadratura o con líneas sin cuenta financiera.

## 3. Migración

`apps/api/prisma/migrations/20261230090000_contab01_cuentas_transito/migration.sql`

**Tablas:**
- `TransitAccount`;
- `FinancialAccount`;
- `TransitAccountMapping`;
- `PayrollConceptAccountRule`;
- `PayrollJournalDraft`;
- `PayrollJournalDraftLine`.

**Además:**
- 6 funciones y disparadores `contab_*`;
- 5 permisos.

**Modelos Prisma:** se declaran sin relaciones, a propósito, para no alterar los modelos existentes. Las claves foráneas viven en la base.

## 4. Archivos

**API**
- Nuevos:
  - `src/payroll-accounting/journal-builder.ts`: construcción pura del preasiento;
  - `src/payroll-accounting/journal-builder.spec.ts`;
  - `src/payroll-accounting/payroll-accounting.service.ts`;
  - `src/payroll-accounting/payroll-accounting.module.ts`;
  - `test/contab01.functional.mjs`.
- Modificados:
  - `prisma/schema.prisma`: 6 modelos al final;
  - `src/app.module.ts`: registro del módulo;
  - `src/common/security/approval-permissions.ts`: `accounting.journal.validate` como permiso de control.

**Web**
- Nuevos: `src/pages/PayrollAccountingPage.tsx` y `src/components/ConceptAccountingSection.tsx`.
- Modificados:
  - `src/pages/ConceptMasterPage.tsx`: solo se inserta la sección «Contabilización»;
  - `src/App.tsx`: ruta `/payroll-accounting`;
  - `src/navigation/menu.ts`: opción del menú.

**Docs**
- este informe;
- `CONTAB-01_revertir.sql`;
- `evidencia/CONTAB-01_prueba_funcional_2026-11-18.txt`.

## 5. Pruebas y resultados

| Prueba | Resultado |
|---|---|
| Unitarias del constructor de preasientos | 10/10 (clasificación, cuadratura, dos líneas por concepto, agrupación, imputación, pendientes, aporte sin contrapartida, sin cuenta financiera, corrección por diferencia, determinismo) |
| Suite completa de la API | **903/903** |
| Pruebas de la web | **53/53** (incluye el menú) |
| Tipos | `tsc` de la API y de la web sin errores |
| Migración en la copia | aplicación, re-ejecución idempotente, reversión y re-aplicación OK |
| Funcional `contab01.functional.mjs` en la copia | **99/99**, con sesiones legítimas de contraseña + TOTP. Corrida final sobre copia nueva con el código definitivo. |
| Interfaz (Vite sobre la copia, usuario de prueba ADMIN) | cuentas, conceptos, mapeo por empleador, preasiento y sección del maestro verificados |

**Cobertura de la prueba funcional:**
- creación y modificación de cuentas;
- duplicados (código, denominación y rol de líquidos);
- búsqueda y filtros;
- auditoría;
- asociación desde conceptos y agrupación de 3 conceptos en una cuenta;
- versiones y bloqueos retroactivos;
- plan financiero por empleador (mismo código en dos empleadores) y dimensión por centro de costo;
- estados vinculada y pendiente;
- alcance (403);
- preasiento sin configuración (cuadra, informa 15 pendientes y no queda listo), con mapeo parcial y completo;
- idempotencia;
- segregación de funciones;
- validación;
- inmutabilidad en la base;
- corrección por diferencia;
- conservación de Nómina (8 tablas con la misma huella).

**Evidencia de la copia.** Proceso regular LE-001, 2026-11, cerrado, con 2 liquidaciones:
- Debe **$10.512.510** = Haber **$10.512.510**.
- Líquidos por pagar: Haber $8.300.000 − Debe $1.714.531 = **$6.585.469**, igual a la suma de los líquidos.
- Corrección N°1: Debe líquidos $71.250 / Haber descuentos voluntarios $71.250; líquido −$71.250.

## 6. Pendientes de integración contable

1. ~~Autorizar la aplicación en `gpr`~~: hecho el 2026-11-18 (ver §7).
2. **Asignar los permisos** `accounting.*` a roles, desde Seguridad → Roles. `accounting.journal.validate` debe ir a una persona distinta de quien prepara.
3. **Definir el plan de cuentas en tránsito real.** La migración no crea ninguna cuenta.
4. **Asociar los 46 conceptos contabilizables** que quedarán pendientes.
5. **Registrar el plan financiero** de cada empleador y su mapeo.
6. Revisar los campos de texto anteriores `debitAccount`, `creditAccount` y `clearingAccount` (solo 1 concepto los usa: `REM_HAB` / `11400500`). No se migraron para no suponer equivalencias.
7. **Contabilización definitiva** (asientos en el sistema contable, exportación e interfaz): fuera de alcance. La estructura deja el preasiento validado, inmutable y trazable para esa integración.
8. **Imputación de retenciones judiciales.** El módulo de retenciones registra el devengo con cuentas propias (texto). Queda por decidir si ese devengo se reemplaza por el preasiento.
9. Cuando corresponda, las provisiones (vacaciones e indemnizaciones) y la distribución de costos por porcentaje entre centros de costo (`PositionCostCenterAllocation`). No se implementaron.

## 7. Despliegue en la base oficial (2026-11-18, autorizado)

- **Respaldo previo:** `C:\Respaldos_GPR$N`.
  - SHA-256 `e3f80bc0dbd220e8564a9e0f8763401630b887e842ac75d1b7ceebf5e02efb01`; `sha256sum -c` OK; índice legible (362 TABLE DATA).
- **Compilación anterior:** `C:\Respaldos_GPR\dist_a970bbc_20261118`, la API oficial con MREG-06.
- **Migración:** `prisma migrate deploy` en `gpr` (123 → **124** migraciones).
- **API:** `nest build` y reinicio de la API oficial (PID 2248 → **32512**), con el mismo comando y la misma carpeta. Health 200.
- **Web:** el Vite de desarrollo (:5173) ya sirve la página y la sección nuevas (200).
- **Verificación en `gpr`:**
  - rutas `/payroll-accounting/*` publicadas: 401 sin sesión, también en POST;
  - las rutas existentes de nómina, regímenes y catálogos siguen en 401 sin sesión;
  - 6 disparadores `contab_*` y 5 permisos;
  - **0** cuentas, **0** asociaciones, **0** cuentas financieras y **0** preasientos: no se inventó nada;
  - **0** asignaciones de permisos `accounting.*` y 0 usuarios de prueba;
  - huellas **idénticas** antes y después de `PayrollConcept`, `PayrollFormula`, `PayrollResult`, `PayrollResultDetail`, `PayrollProcess`, `PayrollRun`, `LegalParameter`, `PayrollConceptLaborRegime` y `Contract`.
- **Recuperación:**
  - base: `REVERTIR_CONTAB01.sql`, o restaurar el respaldo;
  - API: copiar `dist_a970bbc_20261118` a `apps/api/dist` y reiniciar.
