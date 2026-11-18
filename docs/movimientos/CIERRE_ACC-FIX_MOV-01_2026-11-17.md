# Cierre de ACC-FIX y MOV-01 — permisos, prórrogas, Monitor, accesos y anexos

Fecha: 2026-11-17 · Rama `fase13-base` · Sin migraciones (`gpr` sigue en 117).

**Ambiente oficial:**
- La API oficial se redesplegó con `9cb9e9b` el 2026-11-18, con autorización expresa del usuario (ver §10).
- El frontend oficial (Vite en 5173) sirve el árbol de trabajo, así que los cambios de interfaz ya se ven ahí (ver §7).

**Pruebas:** se hicieron en copias aisladas (`gpr_tmp_*`), creadas desde un respaldo de `gpr` y eliminadas al terminar.

## 1. Resumen por estado

| Estado | Elementos |
|---|---|
| **Implementado y probado** | PERM-HRS (permisos, alcance, auditoría y protección de AFA); PRORROGA-FE (Fecha Efectiva e impacto de prórrogas, escenarios A–E); alcance del Monitor con la vigencia anterior; regla de acceso de Registro Bancario; mensaje 403 en español; los 11 accesos con login real (contraseña + TOTP); integración de anexos de centro de costo y posición (una vez capturados sus valores). |
| **Implementado, no probado funcionalmente** | Botón «Terminar» en la pantalla Antecedentes complementarios. Usa `window.prompt`; la operación está probada por API, pero el clic no se probó en el navegador. |
| **Pendiente** | Captura de valores imputables en el registro de anexos y publicación de la configuración de versiones de motivo (§5). Elemento de cargo propio en la Clase de Datos (hoy el cargo llega por la posición). |
| **Requiere autorización** | 1) Desplegar en la API oficial PERM-HRS, PRORROGA-FE y el alcance del Monitor. 2) Liberar la retención oficial de Irma Orellana: exige reabrir la ventana de octubre o recalcularlo (§4). 3) Si se quiere separar el término de antecedentes del alta con un permiso propio, crear ese permiso (cambio de matriz). |
| **Bloqueado por una dependencia** | Anexos de centro de costo, cargo y posición **de punta a punta desde la interfaz**: el registro de anexos no escribe `AgreementEventValue` (ver §5). |

## 2. Permisos de `hr-supplemental-records` (PERM-HRS)

### Diagnóstico

| # | Hallazgo | Evidencia |
|---|---|---|
| 1 | La ruta no estaba en `AREA_BY_CONTROLLER` (`roles.guard.ts`). Consultar aceptaba `people.view`, `payroll.view` o `utilities.view`; dar de alta, terminar o anular exigía `utilities.manage`, que hoy solo tiene SYSTEM_ADMIN. HR_OPERATOR, con `people.manage`, no podía operar. | Lectura del guardia y de los roles oficiales. |
| 2 | **No había alcance por empleador** en consulta, alta, término ni anulación. | Código del servicio. |
| 3 | **Se podía eludir una aprobación:** la ruta permitía registrar a mano `AFA.PAGO_*` («asignación familiar oficial aprobada»), cuyo origen es el módulo Asignación Familiar con su circuito de aprobación. | `payroll-data-sources.service.ts` produce `AFA.PAGO_*` desde los pagos aprobados. |
| 4 | Las cargas familiares (`AFA.CARGAS`, `AFA.TRAMO`) se registraban sin el permiso granular de Grupo Familiar (dato sensible, Ley 21.719). | Matriz: `people.family.*`. |
| 5 | El alta y la anulación no quedaban en la bitácora de mantenedores; el término sí. | Código del servicio. |

### Corrección

- **Guardia:** `hr-supplemental-records` pasa al área Personas. Consultar exige `people.view`; dar de alta, terminar o anular exige `people.manage`. Se reutiliza la matriz existente.
- **Alcance:** se aplica el mismo criterio que la ficha (`assertPersonVisible` para el colaborador; empresa del contrato o empleador colectivo con `scope.assert`).
  - En la consulta se filtran los contratos de otras empresas.
  - Terminar o anular un registro ajeno responde 403.
- **Elementos con módulo propio:** `AFA.PAGO_*` se rechaza siempre (400), incluso para ADMIN, y no aparece en el catálogo.
- **Cargas familiares (`AFA.*`):** exigen `people.family.manage` para registrar y `people.family.view` para consultar.
- **Auditoría:** el alta registra `ALTA` (elemento, Fecha Efectiva, documento y notas como motivo); la anulación registra `ANULACION` con motivo. El término ya registraba `TERMINO`. Cada operación mantiene su evento de integración con su Fecha Efectiva.

**Efecto en la matriz:**
- Los perfiles que solo tienen `payroll.view`, sin `people.view`, dejan de consultar estos antecedentes. Hoy son los de correcciones de nómina: sin `people.view`, ven 403.
- SYSTEM_ADMIN conserva el acceso porque tiene `people.manage`. Se agrega HR_OPERATOR.
- No se crearon permisos ni se asignaron roles.

**Operación sensible adicional:** con las autorizaciones existentes basta. Si se exige que terminar un antecedente sea una función distinta de registrarlo, hay que crear un permiso nuevo; eso cambia la matriz y requiere autorización.

## 3. Fecha Efectiva de prórrogas (PRORROGA-FE)

### Defecto demostrado

| Pieza | Comportamiento anterior | Demostración |
|---|---|---|
| `contracts.update` | Registraba el evento con Fecha Efectiva = **inicio original del contrato** en toda modificación. | Con la compilación oficial, una prórroga futura queda con `effectiveFrom` 01-10-2026 (inicio). |
| Monitor (`changedRanges`) | `CTR.FECHA_TERMINO` se guarda como un tramo de todo el contrato. Al prorrogar cambia su **valor** en todos los días, octubre incluido. | Con la compilación oficial, una prórroga 30-06-2027 → 31-12-2027 queda **RETENIDA** por la ventana de octubre (5 fallas con el build oficial; 0 con el corregido). |
| Monitor (`affectedProcesses`) | Medía el alcance con la vigencia **nueva** del contrato. Los días que el contrato **pierde** no alcanzaban el proceso de su período. | Un término anticipado al 20-10 no alcanzaba octubre. Antes lo encubría el rango amplio del término. |

### Corrección

- **`contract-change-span.ts` (nuevo):** calcula la Fecha Efectiva de la modificación según lo que realmente cambió.
  - **Término:** desde el día siguiente al menor de los dos términos hasta el mayor.
  - **Inicio:** entre el inicio anterior y el nuevo.
  - **Otros atributos:** desde el inicio. Solo se aceptan si ninguna nómina alcanza el contrato; si alguna lo alcanza, ya se rechazaban.
- **Datos del evento:** guarda inicio anterior y nuevo, término anterior y nuevo, y solo los campos efectivamente modificados. La fecha de registro es la del evento.
- **`impact.ts`, `boundaryImpact`:** el impacto de `CTR.FECHA_TERMINO` y `CTR.FECHA_INICIO` es el intervalo entre el valor anterior y el nuevo.
  - Solo se aplica en contratos que existen antes y después del cambio.
  - `9999-12-31` se trata como indefinido.
- **`impact.ts`, `widenWithIntegrated`:** el alcance usa la unión de la vigencia ya integrada (anterior) y la nueva.
- **Historial:** la Clase de Datos conserva todo el historial bitemporal (los registros anteriores quedan superados, no se borran). Solo se acota el período que se considera afectado.

### Escenarios (copia aislada, procesador real)

| Escenario | Resultado |
|---|---|
| A. Fijar término futuro (indefinido → 30-06-2027) y prorrogar (→ 31-12-2027) | Fecha Efectiva 01-07-2027. **Integrado**, sin retención por octubre. La Clase de Datos refleja el nuevo término; 2 versiones anteriores quedan superadas. |
| B. Término anticipado dentro de octubre (indefinido → 20-10-2026) | Fecha Efectiva 21-10-2026. **Retenido** por la ventana de octubre: es un impacto real, porque cambian días contractuales de octubre. |
| C. Rectificación retroactiva del inicio | En un contrato alcanzado por nóminas: 409 (sin cambios retroactivos en el origen). En un contrato no alcanzado (01-02-2028 → 15-01-2028): impacto 15-01..31-01-2028, integrado. |
| D. Modificación del término sin otros cambios (31-12-2027 → 30-09-2027) | Impacto 01-10..31-12-2027, integrado. El evento registra solo `endDate`; el sueldo de octubre no cambia. |
| E. Cambio con efecto remuneracional | Cambio directo de renta en un contrato alcanzado: 409. Evento de renta con Fecha Efectiva 10-10-2026: **retenido** (impacto real en octubre). |

## 4. Monitor de Integración: retenciones de octubre

**Estado oficial (solo lectura):**
- Octubre de LE-001 está **CALCULADO** con la ventana de integración cerrada el 24-10.
- Noviembre está **CERRADO**.
- Hay 1 evento **HELD** y 8 **OBSERVED**.

| Retención | Causa verificada | Clasificación | Decisión |
|---|---|---|---|
| Reintegración manual del 04-11 de **Irma Orellana** (contrato 8749, inicio 15-10-2026) | Faltan en la Clase de Datos `CTR.INICIO_RELACION`, `CTR.CONTINUIDAD` y los tramos de bienios (`BIE.*`) desde el 15-10-2026. Esos datos alcanzan octubre. | **Impacto real** sobre un período calculado con la ventana cerrada (no es una representación demasiado amplia). | Sigue retenida. No se libera ni se reabre octubre: integrarla exige reabrir la ventana o recalcular octubre (**requiere autorización**). |
| 8 eventos OBSERVED | Cuenta bancaria principal traslapada (`BAN.CUENTA_PAGO`). | **Inconsistencia** de origen. | No se liberan; se regularizan en el origen. |
| Prórrogas futuras (como en MOV-01) | Representación demasiado amplia de `CTR.FECHA_TERMINO`. | **Defecto**, corregido. | Con la corrección se integran (escenario A). |

**Dependencia en la cola:**
- Un movimiento posterior del **mismo** colaborador espera tras una retención. El plan del colaborador se calcula sobre su estado completo en el origen, que ya contiene el cambio retenido, así que no se puede integrar uno sin el otro de forma segura. Es una dependencia legítima y se mantiene.
- Los movimientos de **otros** colaboradores no quedan bloqueados (comprobado).
- Se mantienen la idempotencia, la secuencia y la trazabilidad (`IntegrationRun`).

## 5. Anexos contractuales: centro de costo, cargo y posición

| Pieza | Estado verificado |
|---|---|
| Lectura (Clase de Datos / Monitor) | `contractTimeline` lee `AgreementEventValue` con destinos `CONTRACT_COST_CENTER` y `CONTRACT_POSITION`, y deriva `CTR.AREA` del departamento de la posición. **Funciona.** |
| Configuración de versiones de motivo | `EventReasonConfigService` y sus reglas existen, pero **no están publicados**: no hay controlador, módulo ni pantalla. |
| Captura en el registro de anexos | `POST /contracts/:id/annexes` **no escribe** `AgreementEventValue`; ningún código del sistema lo hace. El `costCenterId` del anexo es metadato y no imputa al contrato (comprobado: la Clase de Datos sigue con el centro de costo del contrato). |
| Cargo | No existe un elemento de cargo en la Clase de Datos. El cargo es atributo de la posición, así que un cambio de cargo se registra como cambio de posición. |

**Prueba de la mitad que sí existe** (copia aislada):
- Se configuraron versiones de los motivos existentes TRASLADO (centro de costo) y PROMOCION (posición) con el servicio existente y sus validaciones.
- Se registraron los anexos por la API existente.
- Los valores imputables se insertaron directamente (no existe la vía de captura) y se reintegró al colaborador.

Resultados:
- **Centro de costo:** el anterior rige hasta el 31-01-2027 y el nuevo desde la Fecha Efectiva 01-02-2027.
- **Posición:** la anterior rige hasta el 28-02-2027 y la nueva desde el 01-03-2027; el área sigue al nuevo departamento.
- **Trazabilidad:** `AgreementEventValue` / `ContractAnnex`.
- **Historial Laboral:** muestra los anexos.

**Pendiente (desarrollo):**
- publicar la configuración de versiones de motivo;
- capturar los valores imputables en el alta y edición de anexos, con validación por versión vigente a la Fecha Efectiva.

Sin eso, el cambio de centro de costo o de posición por anexo no se puede registrar desde la interfaz. Hoy estos cambios solo pueden hacerse con una modificación directa del contrato, que se rechaza si alguna nómina lo alcanza.

## 6. Accesos rápidos: prueba real con login legítimo

**Montaje de la prueba:**
- **Datos:** copia `gpr_tmp_ui`, con la API corregida y la web.
- **Usuarios de prueba:** creados en la copia con contraseña.
- **Ingreso:** **por la pantalla de login real**, enrolando el segundo factor TOTP por el flujo existente (clave mostrada → código de 6 dígitos → códigos de recuperación). No se usaron sesiones fabricadas.
- **Persona:** José Antonio Azócar (contrato 777 y honorarios).

| # | Acceso | Administrador (ADMIN, alcance LE-001) | HR_OPERATOR | Solo consulta (`people.view`) | Estado |
|---|---|---|---|---|---|
| 1 | Domicilio | Abre; persona y RUN; 1 registro; retorno | Igual | Abre, sin botones de mantención | **Operativo** |
| 2 | Teléfonos | Abre; 1 registro; retorno | Igual | Abre, solo consulta | **Operativo** |
| 3 | Grupo Familiar | Abre; 1 integrante | Abre; 1 integrante | Oculto (exige `people.family.view`) | **Operativo / restringido** por permiso |
| 4 | Historial Laboral | Abre; 5 movimientos | Igual | Abre | **Operativo** |
| 5 | Contratos | Abre; contrato 777 | Igual | Abre | **Operativo** |
| 6 | Capacitación | Abre; sin registros (vacío informativo) | Igual | Abre | **Operativo** (solo APS; **no implementado** el módulo general) |
| 7 | Desvinculación | Abre; sin expedientes | Oculto (exige `finiquito.view`) | Oculto | **Operativo / restringido** |
| 8 | Registro Bancario | Abre; 4 cuentas | Abre; 4 cuentas | **Antes:** visible y 403 «Forbidden resource». **Ahora:** oculto | **Operativo / restringido** (defecto corregido) |
| 9 | Retenciones Judiciales | Abre; sin órdenes | Oculto (exige `judicial.view`) | Oculto | **Operativo / restringido** |
| 10 | Licencias Médicas | Abre; 1 licencia | Oculto (exige `medical_leaves.view`) | Oculto | **Operativo / restringido** |
| 11 | Honorarios | Abre; contrato N° 1 | Oculto (exige permiso de Honorarios) | Oculto; la relación no revela honorarios | **Operativo / restringido** |

**Resultados transversales:**
- **Error 404 de «Información asociada»:** **resuelto**. En las tres sesiones la sección no mostró alertas, y ninguna solicitud respondió ≥ 400 (salvo el 403 bancario, ya corregido).
- **Consola:** sin errores.
- **Retorno a la ficha:** funciona en todos los accesos.

## 7. Cambios de interfaz ya visibles en el frontend oficial

Vite sirve el árbol de trabajo, así que estos cambios ya se ven en la instalación oficial. Son solo de interfaz y no amplían permisos:

1. El acceso Registro Bancario se ofrece solo con `people.bank.view` o `people.bank.manage`, igual que su API.
2. El mensaje 403 genérico se muestra en español.
3. Botón «Terminar» en Antecedentes complementarios. Desde el despliegue del 2026-11-18 exige `people.manage`.

## 8. Pruebas

| Prueba | Resultado |
|---|---|
| Unitarias API (incluye `prorroga-impact.spec.ts`, 17 casos) | **876/876** |
| Unitarias web | **51/51** |
| Tipos (API build y web) | Sin errores |
| `test/cierre-mov.functional.mjs` (nueva: sesiones con contraseña + TOTP, PERM-HRS, A–E, dependencia, retención, anexos, integridad) | **61/61** |
| Misma prueba, escenario A, con la compilación **oficial** | 5 fallas: demuestra el defecto |
| `test/movimientos.functional.mjs` (MOV-01, expectativas actualizadas a los defectos corregidos) | **88/88** |
| `test/ficha-accesos-rutas.functional.mjs` | **37/37** |
| `test/ficha-accesos.functional.mjs` | **56/56** |
| Navegación real en el navegador (3 perfiles, login con TOTP) | Ver §6 |
| Integridad oficial | `gpr` en 117 migraciones; sin usuarios de prueba; mismas retenciones (1 HELD, 8 OBSERVED); resultados de nóminas cerradas sin cambios; `dist` oficial y proceso de la API sin cambios. |

## 9. Commits

- `336a118`: ACC-FIX (estaba desplegado y sin confirmar).
- `9cb9e9b`: cierre (PERM-HRS, PRORROGA-FE, Monitor, interfaz y pruebas). Desplegado el 2026-11-18.

## 10. Despliegue en la API oficial (2026-11-18)

Autorizado expresamente por el usuario.

1. Se respaldó el `dist` anterior (ACC-FIX, 17-11 20:57) fuera del proyecto, para poder volver atrás.
2. `nest build` sobre el commit `9cb9e9b`: sin errores.
3. Se detuvo la API anterior y se inició la nueva con el mismo comando (`node --enable-source-maps .\dist\main`, desde `apps/api`).
4. Sin migraciones: `gpr` sigue en 117.

**Verificación posterior:**
- Las rutas `/api/hr-supplemental-records`, `/api/employees/:id/context`, `/api/contracts` e `/api/integration/events` existen y exigen sesión (401 sin credenciales).
- `gpr`: 117 migraciones; sin usuarios de prueba; 1 retenido y 8 observados, como antes; huella de los resultados de nóminas cerradas idéntica a la previa.

**Efecto en perfiles:** quien tenga solo `payroll.view` o `utilities.manage` deja de consultar o mantener los Antecedentes complementarios. Se necesita `people.view` para consultar y `people.manage` para mantener; las cargas familiares exigen además `people.family.*`.
