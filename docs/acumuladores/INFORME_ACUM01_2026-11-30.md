# GPR — ACUM-01: acumuladores legales primarios y acumuladores locales de nómina

Informe consolidado de implementación · 30-11-2026 · rama `fase13-base`, commit de referencia `a78f7d1`.
Ambiente: **desarrollo** (código + copias aisladas `gpr_tmp_*`). La base oficial `gpr` y la API oficial (`apps/api/dist`)
**no se modificaron**: el despliegue queda pendiente de autorización expresa.

---

## 1. Resumen ejecutivo

Se consolidaron los tres requerimientos en una sola intervención:

| Requerimiento | Resultado |
|---|---|
| Administración y edición de la composición | Mantenedor rehecho: composición por versiones con fecha efectiva, incorporar/quitar haberes desde el Maestro de Conceptos, inclusión/exclusión, signo, factor, validación previa, circuito con segregación, copia, simulación, dependencias, historial y auditoría inmutable. **Todos los acumuladores que suman conceptos son editables** (LEGAL, CONFIGURABLE y LOCAL). |
| Cuatro acumuladores legales primarios | Implementados `HAB_IMP_TRIB`, `HAB_IMP_NO_TRIB`, `HAB_NO_IMP_TRIB`, `HAB_NO_IMP_NO_TRIB` (cuadrantes de la «Definición técnica de haberes»). Cada línea de haber cae en **exactamente un** cuadrante; **11 cuadraturas** automáticas por liquidación, sin diferencias. |
| Acumuladores locales | Clase `LOCAL` por empresa con prefijo reservado `LOC_`, régimen y grupo objetivo opcionales, finalidad, etapa PRE/POST/FINAL, circuito Borrador › En validación › Aprobada (otra persona) › Activa, uso desde fórmulas como `ACUM_LOC_…`, incluso en la etapa **PRE** (haberes imponibles como el aguinaldo). |

**Caso de aceptación (motor real, copia):** sueldo 800.000 + responsabilidad 120.000 + antigüedad 80.000 =
**1.000.000** en `LOC_BASE_AGUI_…`; fórmula `ACUM_LOC_BASE_AGUI_… * 0.15` → **AGUINALDO 150.000** en la liquidación,
clasificado por sus propios atributos en `HAB_IMP_TRIB`.

**Pruebas:**
- **Unitarias:** 958/958 (946 previas + 12 nuevas).
- **Funcional/API/E2E de ACUM-01:** 76/76 sobre el API real.
- **Regresión del motor de nómina:** 21/21, con resultados **idénticos** antes y después.
- **Historia:** las 168 cifras de acumuladores, 19 liquidaciones y 222 líneas preexistentes quedaron intactas (huella SHA-256 igual).
- **Reversión:** probada; el esquema vuelve al original.

## 2. Diagnóstico inicial (Fase 1)

| Hallazgo | Detalle |
|---|---|
| Estructura existente (C3.0, `b59d4d8`) | `PayrollAccumulator` / `Version` / `Member` / `PayrollResultAccumulator`; 14 acumuladores en `gpr`: 11 **SISTEMA** (proyecciones de bases y totales) y 3 **CONFIGURABLE** comunes (`HABERES_IMPONIBLES`, `HABERES_NO_IMPONIBLES`, `DESCUENTOS_VOLUNTARIOS`). 168 valores persistidos en 12 liquidaciones. |
| Sin empresa | Código único global; un acumulador afectaba a todas las empresas. |
| Sin circuito | Borrador › Activa directo, sin aprobación ni segregación; sin auditoría propia; sin protección de versiones en la base; `isActive=false` ocultaba la historia (recálculos). |
| Lectura solo en POST | `ACUM_` se rechazaba en PRE, y POST bloquea haberes imponibles/tributables ⇒ **un aguinaldo imponible no podía calcularse sobre un acumulador** (el caso de aceptación era inviable). |
| Ciclos | Solo entre acumuladores (y concepto↔acumulador al validar fórmulas POST); no se detectaban ciclos indirectos por «Depende de» o por fórmulas de otros conceptos. |
| Clasificación legal | Ya existía en la UI de «Definición técnica de haberes» como cuatro categorías (imponible × tributable), sin acumuladores ni cuadraturas. |
| Datos | En `gpr` hay noviembre 2026 **cerrado** para LE-001: ninguna vigencia ≤ noviembre puede activarse (protección vigente, respetada). |
| Requerimientos previos | Los textos de los dos requerimientos anteriores no estaban en el repositorio ni en sesiones previas; su instrucción integral confirmó la definición de los cuatro cuadrantes. |

## 3. Viabilidad técnica, funcional y legal

- **Técnica:** viable reutilizando el mismo motor (sin segundo motor de fórmulas): mismo evaluador decimal, mismo
  `dependencyOrder`, mismo CORE-SPLITTER (las líneas que suma un acumulador ya vienen segmentadas) y las mismas etapas PRE/POST.
  La lectura PRE se limitó a composiciones de **conceptos explícitos** ya calculados (no hay líneas futuras), con orden por dependencias.
- **Funcional:** viable con el circuito estándar de GPR (versión con fecha efectiva, aprobación por otra persona, auditoría).
- **Legal:** un acumulador no cambia imponibilidad, tributabilidad, clasificación contable ni atributos legales del
  concepto (verificado). Los acumuladores **SISTEMA** (bases topadas AFP/salud/AFC, base tributable, líquido, totales)
  **siguen siendo de solo lectura**: no suman conceptos y editarlos alteraría bases legales obligatorias (contingencia
  aislada, §18). Los **LEGALES** son editables, con la regla de exclusividad: cada haber en exactamente un cuadrante,
  coherente con sus atributos (para moverlo de cuadrante se reclasifica el haber, su fuente legal).
- **Acumuladores históricos (§10 del requerimiento):** el motor **no** construye acumulados de períodos anteriores
  para fórmulas; ver propuesta en §18 (no se intervino el motor histórico).

## 4. Arquitectura resultante

```
Nómina regular / corrección (PayrollProcess)
  CORE-ANTECEDENTES › CORE-SPLITTER › CT-01 › CORE-FORMULAS (PRE) › … › CT-08 › CT-10 › CORE-FORMULAS-POST › CT-09 › CORE-ACUMULADORES
                                        │                                                   │                         │
            lee ACUM_LOC_* de etapa PRE ┘            lee ACUM_* de etapa PRE/POST ──────────┘    valor final de todos ┘
            (conceptos explícitos ya calculados;      (legales IT/INT/NIT, configurables,          + cuadraturas legales
             orden topológico concepto→acumulador)     locales, bases POST del sistema)             + persistencia con versión
```

| Clase | Ámbito | Composición | Etapa | Edición |
|---|---|---|---|---|
| LEGAL (4) | Común | `CUADRANTE` + conceptos explícitos coherentes | IT/INT/NIT: POST · NINT: FINAL | Versiones con aprobación; exclusividad obligatoria; alcance global |
| SISTEMA (11) | Común | Proyección de un valor del motor (`source`) | POST o FINAL | Solo lectura |
| CONFIGURABLE (3) | Común | Concepto, marca, tipo, cuadrante, acumulador | POST | Versiones (activación directa, compatibilidad C3.0); alcance global |
| LOCAL | Empresa (`LOC_`) | Concepto, marca, tipo, cuadrante, acumulador | PRE, POST o FINAL | Versiones con aprobación por otra persona |

- **Grafo único** (`accumulator-graph.ts`): nodos concepto/acumulador; aristas «incluye», «acumulador miembro»,
  «fórmula lee ACUM_», «Depende de / CONCEPTO_». Lo usan la validación del mantenedor, la de fórmulas, las dependencias y el impacto.
- **Alcance:** el motor carga comunes + locales de la empresa y régimen del proceso; una fórmula solo lee locales de su empresa.

## 5. Inventario de acumuladores

| Código | Clase | Antes | Después |
|---|---|---|---|
| BASE_PREVISIONAL, BASE_AFP, BASE_SALUD, BASE_AFC, BASE_TRIBUTABLE | SISTEMA | ✔ | ✔ sin cambios (etapa POST documentada) |
| TOTAL_HABERES, DESCUENTOS_LEGALES, TOTAL_DESCUENTOS, LIQUIDO, APORTES_PATRONALES, COSTO_TOTAL_EMPLEADOR | SISTEMA | ✔ | ✔ sin cambios (etapa FINAL documentada) |
| HABERES_IMPONIBLES, HABERES_NO_IMPONIBLES, DESCUENTOS_VOLUNTARIOS | CONFIGURABLE | ✔ | ✔ sin cambios (derivados: cuadran con IT+INT y NIT+NINT) |
| HAB_IMP_TRIB, HAB_IMP_NO_TRIB, HAB_NO_IMP_TRIB, HAB_NO_IMP_NO_TRIB | LEGAL | — | **nuevos** (siembra v1 desde 2000-01-01) |
| LOC_* | LOCAL | — | los crea cada empresa |

No se duplicaron acumuladores: los cuadrantes son la partición legal; los configurables existentes quedan como derivados.

## 6. Fases ejecutadas

| Fase | Contenido |
|---|---|
| 1 Diagnóstico | Código, datos de `gpr` (solo lectura), línea base: 946/946 unitarias y regresión de nómina 21/21; respaldo `C:\Respaldos_GPR\gpr_pre_acumlocales_20261130_1133.dump` (+ `.sha256`). |
| 2 Legales | Selector `CUADRANTE`, 4 acumuladores sembrados, `legalReconciliation` (11 controles) en CORE-ACUMULADORES y en el detalle persistido. |
| 3 Locales | Ficha (empresa, régimen, grupo, finalidad, `LOC_`), crear/copiar/editar ficha, versiones con etapa. |
| 4 Mantenedor | Pantalla `/accumulators` nueva: filtros, «Crear acumulador», composición con selector del maestro, validar, circuito, simulación e impacto, versiones, dependencias, historial. |
| 5 Motor y fórmulas | Lectura PRE de locales PRE en CORE-FORMULAS con orden por dependencias; alcance por empresa en POST y FINAL; validación de fórmulas (empresa, régimen, grupo, etapa, ciclos); catálogo de variables por etapa y empresa; «Empresa de la versión» en el Maestro de conceptos; panel de acumuladores en Definición técnica de haberes. |
| 6 Controles | Triggers (versiones, miembros, acumulador, auditoría), CHECK de clase/prefijo/etapa, índices únicos por ámbito, permiso `payroll.accumulators.approve` (control explícito, sin atajo ADMIN), segregación por persona, nóminas cerradas, dependencias vigentes. |
| 7 Pruebas | Unitarias, funcionales/API/E2E, regresión, integridad histórica, reversión, verificación visual. |
| 8 Documentación | Este informe (con manual) y `REVERTIR_ACUM01.sql`. |

## 7. Archivos creados y modificados

**Nuevos:**
- `apps/api/prisma/migrations/20270103090000_acum01_legales_locales/migration.sql`
- `apps/api/src/accumulators/accumulator-graph.ts`
- `apps/api/src/payroll-engine/acum01.spec.ts`
- `apps/api/test/acum01.functional.mjs`
- `docs/acumuladores/` (este informe, `REVERTIR_ACUM01.sql`, `evidencias/`)

**Modificados (16, +1.219/−210):**
- `prisma/schema.prisma`
- `accumulators.service.ts` (reescrito) y `accumulators.controller.ts`
- `payroll-engine/accumulators.ts`, `configurable-formulas.ts` y `payroll-engine.controller.ts`
- `payroll-formulas/formula-validation.ts`, `payroll-formulas.service.ts` y `dto/evaluate-formula.dto.ts`
- `common/guards/roles.guard.ts` (área payroll) y `common/security/approval-permissions.ts`
- `sindical-base-imponible.spec.ts` (1 aserción adaptada: el mensaje de PRE cambió a propósito)
- Web: `AccumulatorsPage.tsx`, `ConceptCreationPage.tsx`, `ConceptMasterPage.tsx` y `PayrollFormulasPage.tsx`

**Compilación de prueba:** `apps/api/dist_acum/` (sin commit; la `dist` oficial no se tocó).

## 8. Migración de base de datos

`20270103090000_acum01_legales_locales` (aditiva, en una transacción `BEGIN…COMMIT`):

1. `PayrollAccumulator`: columnas `purpose`, `legalEntityId`, `laborRegimeId`, `targetGroupId` y `copiedFromId`, con sus FK `RESTRICT`.
   - Unicidad: el índice global de código se reemplaza por uno único **parcial** para los comunes y otro por `(empresa, código)` para los locales.
   - CHECK: clase, «LOCAL ⇔ empresa» y «LOCAL ⇔ prefijo `LOC_`».
2. `PayrollAccumulatorVersion`: columnas `stage` (PRE/POST/FINAL, por defecto POST), envío, aprobación, rechazo e inactivación.
   - Las versiones SISTEMA de totales quedan documentadas como FINAL. No cambia su cálculo.
3. `PayrollAccumulatorMember`: CHECK del selector ampliado con `CUADRANTE`.
4. Tabla `PayrollAccumulatorAudit`, con un trigger que rechaza UPDATE y DELETE.
5. Triggers:
   - **Composición:** solo es editable en BORRADOR.
   - **Versión no borrador:** la vigencia desde, el redondeo y la etapa no cambian, y la vigencia solo se acorta.
   - **Versión INACTIVE o REJECTED:** su estado es definitivo.
   - **Versión usada en una liquidación:** no se elimina.
   - **Acumulador:** no hay eliminación física; código, clase y empresa son inmutables; LEGAL y SISTEMA están protegidos en su fuente y régimen.
6. Siembra: los 4 LEGALES, con su auditoría, más el permiso `payroll.accumulators.approve` y el rol `PAYROLL_ACCUMULATOR_APPROVER` (con `payroll.view`). **El rol no se asignó a nadie.**

Ensayo:
- Aplicada en las copias `gpr_tmp_acum`, `gpr_tmp_acumreg` y `gpr_tmp_acumfin`, 128/128 migraciones.
- `gpr` sigue en 127.
- La primera versión, sin transacción, quedó a medias en una copia; se corrigió con `BEGIN/COMMIT` y la copia se regeneró.

## 9. Servicios y endpoints (`/api/accumulators`)

| Método y ruta | Uso | Permiso |
|---|---|---|
| `GET /` · `GET /:id` · `GET /:id/history` · `GET /dependencies` | Listado (comunes + locales del alcance), ficha, historial/uso, dependencias | ADMIN/RRHH o `payroll.view`; alcance por empresa |
| `POST /` | Crear (LOCAL por defecto; CONFIGURABLE exige `payroll.scope.global`) | ADMIN/RRHH o `payroll.manage` |
| `PATCH /:id` | Ficha (nombre, descripción, finalidad; régimen/grupo solo si nunca rigió; descartar si nunca rigió) | idem |
| `POST /:id/copy` | Copiar a un LOCAL nuevo con borrador v1 | idem |
| `POST /:id/validate` | Validar una composición sin guardar (errores y advertencias) | idem |
| `POST /:id/versions` · `PATCH /versions/:id` | Nueva versión / editar borrador | idem |
| `POST /versions/:id/submit` | Enviar a validación | idem |
| `POST /versions/:id/approve` · `/reject` | Aprobar / rechazar (con motivo) | **`payroll.accumulators.approve`** explícito + segregación por persona |
| `POST /versions/:id/activate` | Activar (LOCAL y LEGAL solo aprobadas); la anterior rige hasta el día previo | ADMIN/RRHH o `payroll.manage` |
| `POST /:id/inactivate` | Inactivar con fecha efectiva (bloquea con dependencias vigentes o nómina cerrada) | idem |
| `POST /versions/:id/simulate` | Simulación sintética o sobre una liquidación (solo lectura) + impacto | idem |
| `POST /:id/associate` | Asociar un concepto (desde el Maestro de conceptos) | idem |

Además, `GET /payroll-engine/algorithms` entrega por acumulador su etapa, empresa, `availableInPre` y `availableInPost`, filtrado por alcance.
`POST /payroll-formulas/validate|evaluate` aceptan `legalEntityId`, `laborRegimeId` y `targetGroupId`.

## 10. Evidencias gráficas (`docs/acumuladores/evidencias/`)

| Archivo | Muestra |
|---|---|
| `01_listado_acumuladores.jpg` | Listado con clases (Legal 4 · Sistema 11 · Común 3 · Local) y dependencias |
| `02_composicion_local.jpg` | Composición del local del aguinaldo (etapa PRE, miembros, factor) |
| `03_simulacion_aguinaldo.jpg` | Simulación: **$1.000.000** y aguinaldo **$150.000**, incorporados, dependencias, diferencias |
| `04_versiones_historicas.jpg` | v1 histórica (2026-12-01 a 2026-12-31) y v2 activa, con trazabilidad preparó/envió/aprobó/activó |
| `05_historial_auditoria.jpg` | Auditoría inmutable (CREAR, VERSION, EDITAR_BORRADOR, ENVIAR…) |
| `06_crear_acumulador_formulario.jpg` · `07_acumulador_creado.jpg` | Creación desde la interfaz (`LOC_BONO_PRODUCTIVIDAD`) |
| `08_maestro_conceptos_validacion.jpg` | Agregar haberes desde el Maestro de Conceptos y validación previa |
| `09_segregacion_aprobacion.jpg` | El preparador no puede aprobar (permiso explícito) |
| `10_legales_cuadrantes.jpg` | Los cuatro legales y los haberes que alimentan cada cuadrante |
| `11_definicion_tecnica_haber.jpg` | Panel de acumuladores en Definición técnica de haberes |

## 11. Pruebas unitarias

- `npx vitest run`: **958/958**. Línea base: 946/946.
- Nuevas, en `acum01.spec.ts` (12):
  - un cuadrante exacto por haber, y ninguno para descuentos, aportes e informativos;
  - valores por cuadrante y 11 cuadraturas sin diferencias;
  - una diferencia se informa y nunca se supone;
  - el cuarto cuadrante no está disponible en POST;
  - marcas de los conceptos legales;
  - caso de aceptación;
  - inclusión, exclusión, signo y factor, y un concepto en varios locales sin afectar a los legales;
  - duplicación involuntaria;
  - grafo sin ciclo, con ciclo directo y con ciclo indirecto;
  - referencias de fórmulas.
- Adaptada (1): `sindical-base-imponible.spec.ts`. El mensaje cambió porque en PRE ahora se admiten los locales PRE; las bases legales siguen rechazadas en PRE.

## 12. Pruebas de integración

Cubiertas en la suite funcional sobre la base real copiada: triggers de la base (composición activa, vigencia, eliminación, auditoría), restricciones de clase y prefijo, índices por ámbito, protección de nóminas cerradas (activación con vigencia en noviembre cerrado → rechazada).

## 13. Pruebas API y E2E — `test/acum01.functional.mjs` (**76/76**)

API real (`dist_acum`) contra una copia fresca:
- usuarios con contraseña y TOTP;
- proceso de diciembre de 2026;
- contratación de 800.000;
- conceptos y fórmulas por el API;
- cálculo real de nómina.

Cubre los 13 puntos del requerimiento:

| # | Verificación | Resultado |
|---|---|---|
| 1 | Creación (local con `LOC_`; sin empresa rechazado; prefijo reservado; común exige alcance global) + **creación desde la interfaz** (evidencia 06–07) | OK |
| 2–4 | Edición de borrador, inclusión/exclusión, factores (× 0,5) y signos (− colación), validaciones PRE | OK |
| 5 | Fórmula PRE `ACUM_LOC_… * 0.15` validada, aprobada y activa; motor: **AGUINALDO = 150.000** | OK |
| 6 | Ciclo directo y ciclo indirecto (vía otro acumulador) rechazados antes de activar | OK |
| 7 | El mismo concepto en dos locales (`LOC_BONO_VAC` = 470.000) | OK |
| 8 | Cuadrantes IT 1.150.000 / NINT 50.000; Σ = total de haberes; 11 cuadraturas OK; marcas y cuentas del concepto sin cambios | OK |
| 9 | Triggers; v2 desde 2027-01-01 cierra v1 al 31-12-2026; recálculo de diciembre sigue con v1 | OK |
| 10 | Otra empresa no ve ni consulta el local; fórmula de otra empresa rechazada; mismo código permitido en otra empresa; catálogo de variables filtrado | OK |
| 11 | ADMIN sin permiso no aprueba; quien preparó y envió no aprueba; otra persona rechaza con motivo | OK |
| 12 | No se inactiva con la fórmula vigente que lo lee; sin dependencias se inactiva con fecha | OK |
| 13 | Regresión (§14) y huella histórica intacta | OK |

## 14. Regresión del motor de nómina

`test/nomina-ct.functional.mjs --ciclo` (recálculo de octubre, contratación, cierre, movimiento retroactivo, corrección por diferencias):

| | Antes (dist oficial, sin migración) | Después (dist_acum, con migración) |
|---|---|---|
| Resultado | 21 OK / 0 FALLA | 21 OK / 0 FALLA |
| Octubre previo (huella de 37 líneas) | `octoberBefore` | **idéntica** |
| Octubre recalculado (49 líneas) | `octoberAfter` | **idéntica** |
| Con contratación (63 líneas) | totales | **idénticos** (solo cambia el id aleatorio de la persona creada) |
| Corrección por diferencias | 43.179 | **43.179** |

Archivos: `regresion_antes.*`, `regresion_despues.*`.

## 15. Comparación antes y después

| Aspecto | Antes | Después |
|---|---|---|
| Clases | SISTEMA, CONFIGURABLE | LEGAL, SISTEMA, CONFIGURABLE, LOCAL |
| Ámbito | Global | Común o por empresa (+ régimen y grupo) |
| Lectura en fórmulas | Solo POST | PRE (locales PRE), POST, FINAL no legible |
| Ciclos | Entre acumuladores | Grafo concepto ↔ acumulador ↔ fórmula, directo e indirecto |
| Duplicidad | Una línea una vez | + mismo concepto directo y por acumulador miembro (error) |
| Circuito | Borrador › Activa | Borrador › En validación › Aprobada (otra persona) › Activa / Rechazada; inactivar con fecha |
| Auditoría | creó/activó | Tabla inmutable con cada acción |
| Protección | Servicio | Servicio + triggers + CHECK + índices |
| Cuadraturas legales | — | 11 controles por liquidación |
| Pantalla | Lista y editor simple | Mantenedor integral (5 pestañas) |

## 16. Integridad de la información histórica

- `gpr`: solo lectura (consultas y `pg_dump`). Sin migraciones, sin escritura y sin reinicio de la API.
- En la copia, tras todo el ciclo E2E, la huella SHA-256 de `PayrollResultAccumulator` (168), `PayrollResult` (19) y `PayrollResultDetail` (222) preexistentes es **igual** a la previa.
- Las nóminas nuevas guardan `accumulatorVersionId` de la versión aplicada (trazabilidad); los triggers impiden modificar o eliminar versiones usadas.

## 17. Decisiones técnicas adoptadas

1. Los **cuatro cuadrantes** son los de la «Definición técnica de haberes». Imponible = afecto a cotización previsional (marca `pensionable`); tributable = afecto a impuesto único.
2. **Sintaxis:** `ACUM_<código>`. Para un local es `ACUM_LOC_<NOMBRE>`: se conserva el prefijo existente del lenguaje (no hay segundo motor).
3. **Prefijo reservado `LOC_`**, impuesto por CHECK. Código único por empresa para locales y global para comunes.
4. **Etapa PRE**: solo conceptos explícitos y locales PRE. Solo `SUELDO_BASE` entre los legales: es el único disponible antes de PRE. Las fórmulas que leen el acumulador se ordenan después de sus conceptos.
5. **Etapa FINAL**: `HAB_NO_IMP_NO_TRIB` y los totales, porque pueden recibir haberes de POST. Ninguna fórmula los lee.
6. **Legales editables** (por su indicación de hoy), con exclusividad y coherencia obligatorias. Su edición exige alcance global y aprobación de otra persona.
7. **SISTEMA de solo lectura**: no suman conceptos y su edición alteraría bases legales (contingencia aislada).
8. **Aprobación** con permiso explícito `payroll.accumulators.approve` en `APPROVAL_PERMISSIONS`: el ADMIN legado no lo tiene. Mantenimiento: ADMIN/RRHH o `payroll.manage`/`payroll.view`, área payroll.
9. **CONFIGURABLE común**: conserva la activación directa (compatibilidad C3.0 y `associateConcept`), pero exige alcance global.
10. **Fórmula que lee un local**: debe tener su misma empresa (y su régimen o grupo, si el local los restringe). Una fórmula general bloquearía las nóminas de otras empresas al no encontrar la variable.
11. **No hay eliminación física**: un acumulador que nunca rigió se descarta (inactivo); uno que rigió se inactiva con fecha.
12. **Simulación**: no escribe nóminas; registra la acción en la auditoría del acumulador.

## 18. Riesgos y asuntos pendientes

| Tema | Estado | Impacto / acción |
|---|---|---|
| **Despliegue en `gpr`** | No realizado | Requiere su autorización: respaldo, migración 128, compilación y reinicio de la API oficial y de la web |
| Rol `PAYROLL_ACCUMULATOR_APPROVER` | Sin asignar | Sin asignación nadie puede aprobar locales ni legales (decisión humana; asignarlo a una persona distinta de quien prepara) |
| **Acumuladores de períodos anteriores** | No implementado (motor histórico no intervenido) | Propuesta: clase de horizonte `HISTORICO` (mes anterior, 3/6/12 meses, año calendario, rango) leída de `PayrollResultAccumulator` de liquidaciones `CLOSED` del mismo colaborador y empresa, sumando regular + correcciones por período (la vigente `isCurrent`), retroactivos imputados al período de la corrección, sin leer procesos abiertos; requiere versión de la regla temporal, recálculo de correcciones con la versión del período y nueva etapa `PRE_HISTORICO`. Impacto: lectura adicional por colaborador; nuevas validaciones; sin cambio de resultados vigentes. Requiere su aprobación antes de intervenir el motor histórico. |
| Edición de SISTEMA | Aislado | Se mantiene solo lectura (bases legales). Si se requiere otra base, se crea un LOCAL |
| Dato maestro observado | Sin cambio | En `gpr`, `LICENCIA_MEDICA_APORTE_EMPLEADOR` figura como haber del trabajador (cae en NINT) y `LICENCIA_MEDICA_COMPLEMENTO_TOPE` como no imponible tributable: conviene revisar su definición |
| `HABERES_NO_IMPONIBLES` (común, C3.0) | Sin cambio | Legible en POST aunque POST puede agregar haberes no imponibles (comportamiento previo); para controles completos use `HAB_NO_IMP_NO_TRIB` (FINAL) |
| Grupo objetivo de un local | Restricción de coherencia | Una fórmula que lo lea debe usar el mismo grupo (no hay evaluación propia del grupo en el acumulador) |
| Convenio colectivo | Vía grupo objetivo | GPR no tiene entidad propia de convenio: se usa un grupo objetivo sobre Clases de Datos |
| Lista de empresas en el formulario | Menor | Muestra todas las empresas; el backend rechaza las fuera del alcance |
| `apps/api/tsconfig.build.tsbuildinfo` | Revertido | Era un archivo de caché de compilación con un cambio previo sin commit; lo restauré al estado del repositorio por error (se regenera al compilar) |

## 19. Procedimiento de reversión

1. Antes de desplegar en `gpr`: respaldo `pg_dump -Fc` verificado (SHA-256).
2. Detener la API.
3. Revertir la base:
   ```
   psql -h localhost -U postgres -d gpr -v ON_ERROR_STOP=1 -f docs/acumuladores/REVERTIR_ACUM01.sql
   ```
   - El script elimina locales y legales, columnas, auditoría, triggers y el permiso; restaura los CHECK y el índice único global; borra el registro de la migración.
   - **Probado**: el esquema queda igual al original, salvo el formato equivalente de dos CHECK.
   - Los valores ya calculados de acumuladores LOCAL o LEGAL quedan como historia.
4. Revertir el código: `git restore` / `git revert` de los archivos del §7, y volver a la `dist` anterior.
5. Alternativa total: `pg_restore` del respaldo previo al despliegue.

## 20. Manual de usuario — Nómina › Acumuladores

**Clases.**
- **Legal:** la clasificación legal de haberes. Cada haber queda en un solo cuadrante.
- **Sistema:** bases y totales del motor; solo lectura.
- **Común:** configurable para todas las empresas.
- **Local:** propio de una empresa; su código comienza con `LOC_`.

**Crear un acumulador local.**
1. Presione **Crear acumulador**.
2. Escriba el código. El prefijo `LOC_` se agrega solo.
3. Complete nombre, empresa, finalidad y categoría; opcionalmente, régimen y grupo objetivo.
4. Presione **Crear**.

**Definir la composición** (pestaña Composición).
1. Indique **Vigente desde**, **Etapa** y **Redondeo**:
   - **PRE** si una fórmula de haber imponible o tributable lo va a leer (por ejemplo, el aguinaldo). Solo admite conceptos explícitos.
   - **POST** para descuentos, aportes o haberes no imponibles.
   - **FINAL** para control y reportes.
2. En **Agregar haberes desde el Maestro de Conceptos**, busque, marque los haberes y presione **Agregar**. **Agregar regla** permite usar marca, tipo, cuadrante u otro acumulador.
3. En cada fila elija Incluir o Excluir, el signo (+ suma, − resta) y el factor. **Quitar** saca un miembro.
4. Presione **Validar**. Se muestran los errores (ciclos, duplicidades, conceptos no disponibles en la etapa) y las advertencias.
5. Presione **Guardar borrador** y luego **Enviar a validación**.

**Aprobar y activar** (pestaña Versiones).
- Otra persona con el rol de aprobador presiona **Aprobar** (o **Rechazar**, con motivo).
- Luego se presiona **Activar**. La versión anterior rige hasta el día previo.
- Las vigencias en períodos con nómina cerrada se rechazan.

**Usarlo en una fórmula.**
1. En *Def. Proc. Cálculo* o en el *Maestro de conceptos*, elija la **empresa de la versión** (la del acumulador) y la etapa.
2. Escriba la fórmula, por ejemplo `ACUM_LOC_BASE_AGUINALDO_NAVIDAD * 0.15`.
3. La lista de variables muestra los acumuladores legibles en esa etapa.

**Simular** (pestaña Simulación e impacto).
1. Ingrese importes de prueba por concepto, o el Id de una liquidación.
2. Presione **Simular**.

Verá el resultado, los conceptos incorporados y excluidos, las fórmulas que lo leen con su resultado, las dependencias, las diferencias con la versión anterior y los procesos afectados. **No modifica nóminas.**

**Cambiar la composición.** Siempre con una **versión nueva**: las nóminas calculadas conservan la versión que usaron.

**Inactivar.** Use **Inactivar con fecha** e indique fecha y motivo. Se rechaza si una fórmula vigente u otro acumulador lo usa.

**Copiar.** El botón **Copiar** crea un local nuevo, con un borrador idéntico a la versión vigente.

**Historial y auditoría.** Muestra cada acción, con usuario, fecha y detalle, y en cuántas liquidaciones se usó cada versión.

**Acumuladores legales.**
- Son editables con aprobación, pero un haber no puede quedar fuera de su cuadrante ni en dos cuadrantes.
- Para mover un haber de cuadrante, cambie su categoría en **Definición técnica de haberes**. Allí, al editar un haber, el panel *Acumuladores* muestra su cuadrante y los acumuladores que lo incluyen.

## 21. Estado final del repositorio

- Rama `fase13-base`, base `a78f7d1`. **Sin commit** de ACUM-01: 16 archivos modificados y 5 rutas nuevas (§7), a la espera de su revisión.
- `apps/api/dist_acum/` es la compilación de prueba; no va al commit.
- Bases:
  - `gpr`: sin cambios (127 migraciones).
  - Copias de prueba: `gpr_tmp_acum` (con datos de demostración), `gpr_tmp_acumfin` (E2E final), `gpr_tmp_acumreg` (revertida), `gpr_tmp_acumbase` (línea base) y `gpr_tmp_acumorig` (esquema original).
- Respaldo: `C:\Respaldos_GPR\gpr_pre_acumlocales_20261130_1133.dump` (+ `.sha256`).

---

## 22. Despliegue en `gpr` (30-11-2026, 13:09–13:12, autorizado por el usuario)

| Paso | Resultado |
|---|---|
| Respaldo de la base | `C:\Respaldos_GPR\gpr_pre_acum01_despliegue_20261130_1309.dump`; SHA-256 `152e66fb…1437` en `.sha256`; 375 tablas con datos |
| Respaldo de la API anterior | `C:\Respaldos_GPR\dist_a78f7d1_20261130_1309` |
| Huella histórica previa | `PayrollResultAccumulator` 168 (`ca566f04…`), `PayrollResult` 19 (`140d29e7…`), `PayrollResultDetail` 222 (`f8987e16…`) |
| API oficial detenida | pid 4100 |
| Migración | `20270103090000_acum01_legales_locales` aplicada: `gpr` pasa de 127 a **128**. Activos: los 4 LEGALES (`HAB_NO_IMP_NO_TRIB` en etapa FINAL), el permiso `payroll.accumulators.approve` y los 4 triggers |
| API oficial | `npm run build` (commit `7a9d192`) e inicio con `node --enable-source-maps .\dist\main` en el puerto 3000 (pid 16392); `/api/health` OK; `/api/accumulators` responde (401 sin sesión) |
| Web | El servidor de desarrollo del puerto 5173 ya sirve las pantallas nuevas (`/accumulators` → 200) |
| Huella histórica posterior | **idéntica** en las tres tablas |
| Control en datos reales | 18/18 liquidaciones con haberes cuadran: Σ cuadrantes = total de haberes. Todo es IT: 92.498.230 |

**Notas posteriores al despliegue**
- Las liquidaciones históricas no se recalcularon. Los valores de los cuatro acumuladores legales quedarán guardados desde el próximo cálculo.
- Revertir: detener la API, ejecutar `REVERTIR_ACUM01.sql` en `gpr` y restaurar `dist_a78f7d1_20261130_1309`, o bien `pg_restore` del respaldo.
- Pendiente humano: asignar el rol `PAYROLL_ACCUMULATOR_APPROVER` a una persona distinta de quien prepara.
