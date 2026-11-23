# GPR — Implementación APS Ley 19.378 (APS-01), fases F1 a F5

| Campo | Valor |
|---|---|
| Fecha | 22-11-2026 |
| Mandato | Prompt Maestro «Implementación integral APS Ley 19.378, fases F1 a F5», con autorización expresa del usuario para ejecutar en una sola pasada |
| Especificación de origen | `docs/carrera_aps/APS-IND_especificacion_integral_2026-11-20.md` (v2.0) |
| Repositorio | `C:\Users\admin\Desktop\GPR_FASE12`, rama `fase13-base` |
| Commit inicial | `712a358` (CONTAB-02) |
| Migración nueva | `20270101090000_aps01_contencion_carrera` (aditiva) |
| Estado global | **IMPLEMENTADO PARCIALMENTE.** Contención (F1), ficha, carrera, matrices y determinación del sueldo base (F2–F3) implementadas y probadas. La integración con la liquidación, LRE, PREVIRED y CONTAB-02 (F4) queda **BLOQUEADA POR VALIDACIÓN JURÍDICA** (PVJ-13). **GPR no está habilitado para liquidar APS.** |

> **Regla rectora aplicada.** Ningún resultado económico APS (puntaje, nivel, sueldo base, asignación) se digita. Cada uno lo produce el motor desde antecedentes validados y parámetros aprobados, lo aprueba una persona distinta (por RUN) y lo controla una tercera. La base de datos rechaza cualquier otra vía de escritura (triggers), no solo la pantalla.

---

## A. Estado inicial (verificado antes de modificar)

| Elemento | Valor |
|---|---|
| Rama y HEAD | `fase13-base` en `712a358` |
| Migraciones aplicadas en `gpr` | 125 (última `20261231090000_contab02_reglas_catalogo`) |
| Base | PostgreSQL 18, base `gpr` |
| Contratos por régimen | 4 Código del Trabajo; **0 Ley 19.378**; 0 en los demás regímenes |
| Tablas APS | 6 categorías A–F y 3+3 factores sembrados; 0 perfiles, 0 niveles, 0 escalas, 0 capacitaciones, 0 bienios APS, 0 instituciones educacionales |
| Perfil de contratación APS (MREG) | `PREPARADO` (formalización bloqueada), naturalezas de empleador municipal y corporación; empleadores oficiales sin naturaleza jurídica registrada |
| API oficial | Detenida (sin proceso `node` en ejecución) |
| Archivos sin commit preexistentes | `docs/carrera_aps/` (especificación v2.0, PDF, maqueta), IMP-PROF-01 (`scripts/importar-profesiones-especialidades.mjs`, `test/imp-profesiones.functional.mjs`), `apps/api/q-tmp.cjs`, `docs/evaluacion_arquitectura_2026-11-*`, `docs/catalogos`, `docs/Contratos GPR`, `docs/Licencias médicas`, `ESTADO_GPR.md`, `LEEME.txt`, scripts `.bat/.ps1`, `AMBIENTE_DEMO/*.txt`, `tsconfig.build.tsbuildinfo`. **No se modificaron ni se incluyeron en commits.** |

### Respaldos y huellas

| Respaldo | SHA-256 | Verificación |
|---|---|---|
| `C:\Respaldos_GPR\gpr_pre_aps_f1f5_20261122_1921.dump` (gpr en 125, antes de cualquier cambio) | `761c8c125062a377fb45c19d0ea7fe3236db9838b9c7b28f67d3e8d982ff0a5d` | `sha256sum -c` OK; 368 tablas con datos; restaurado en la copia aislada `gpr_tmp_aps` con **conteos idénticos por tabla** (huella de conteos `644e884a…` en ambas) |
| Respaldo inmediatamente previo al despliegue | ver §G | ver §G |

---

## B. Contención F1 — las 12 medidas (texto literal de la especificación §35)

| # | Medida (literal resumido de §35) | Implementación | Archivos | Prueba | Resultado |
|---|---|---|---|---|---|
| F1-01 | **Bloquear la escritura de puntajes**: quitar `durationPoints`, `evaluationFactor`, `technicalFactor`, `calculatedPoints`, `recognizedPoints`, `recognitionDate` y `recognitionResolution` de los DTO y rechazar campos desconocidos | DTO sin esos campos; `StrictBodyGuard` rechaza con 400 cualquier propiedad no declarada (la validación global las descartaba en silencio); trigger `aps_training_points_guard` y `aps_training_year_guard`: solo el motor escribe puntajes, factores, estado, reconocimiento y libro anual | `aps/dto/*training*.dto.ts`, `common/validators/strict-body.pipe.ts`, migración §1–2 | aps01: «POST con calculatedPoints/recognizedPoints rechazado», «la base rechaza escribir puntajes», «el libro anual no se digita», «el control anual rechaza un tope digitado» | IMPLEMENTADO Y PROBADO |
| F1-02 | **Restringir los roles amplios**: reemplazar `@Roles('ADMIN','RRHH')` en APS y Bienios por permisos `aps.*` explícitos; agregar validación y aprobación a `APPROVAL_PERMISSIONS` | Controladores APS con `@Permissions('aps.view'/'aps.manage')`; 14 permisos `aps.*` + `people.experience.certify/approve`; 5 roles con 11 incompatibilidades; aprobaciones en `APPROVAL_PERMISSIONS` (el ADMIN legado no las obtiene). **Ningún usuario quedó asignado.** | `aps/*.controller.ts`, `bienniums/bienniums.controller.ts`, `common/security/approval-permissions.ts`, migración §11 | aps01: «RRHH legado sin rol APS ya no opera», «ADMIN legado no aprueba matrices ni experiencia» | IMPLEMENTADO Y PROBADO |
| F1-03 | **Segregación por RUN** en `certify`/`approve` de Bienios y en todo paso de decisión APS | `BienniumsService.assertSegregation` (registra ≠ certifica ≠ aprueba; nadie sobre su propia experiencia) con `IdentityService`; en Carrera APS cada paso exige RUN registrado y compara personas | `bienniums/bienniums.service.ts`, `aps-career/aps-career.service.ts` | aps01: «quien registró no certifica», «quien certificó no aprueba», «la propia funcionaria no certifica/aprueba», «cuenta sin RUN no aprueba» | IMPLEMENTADO Y PROBADO |
| F1-04 | **Eliminar los borrados físicos** → anulación lógica con motivo | Rutas `POST …/void` con motivo (≥10 caracteres); rutas `DELETE` antiguas responden 400; columnas `voidedAt/voidedBy/voidReason`; FK de capacitación sin cascada; trigger `aps_no_delete` en 6 tablas | `aps/aps-employee-training-years.*`, `aps/aps-bienniums.*`, migración §1 | aps01: «sin borrado físico (ruta DELETE)», «la base impide el borrado físico» | IMPLEMENTADO Y PROBADO |
| F1-05 | **Proteger el historial**: triggers anti-UPDATE/DELETE en decisiones y versiones; bitácora con cadena de hash | `aps_decision_guard` (lo aprobado es inmutable; nada se elimina), `aps_matrix_header_guard`, `ApsCareerAudit` con cadena SHA-256 y append-only | migración §5–9 | aps01: «bitácora: N asientos con cadena íntegra», «la bitácora no se modifica», «la base impide alterar una categoría aprobada / el monto determinado» | IMPLEMENTADO Y PROBADO |
| F1-06 | **Versionar políticas y parámetros**: `BienniumPolicy` versionada; factores y tramos en `LegalParameter` | `BienniumPolicyVersion` (trigger, append-only, versión 1 sembrada); 15 parámetros legales APS en **BORRADOR** (art. 51, 52, 53, 54 DS 1.889 y art. 25 Ley 19.378) más definiciones sin valor para las decisiones pendientes y el SBMN | migración §3 y §12, `legal-parameters/catalog.ts` | aps01: «cada cambio de la política crea una versión», «historia append-only» | IMPLEMENTADO Y PROBADO |
| F1-07 | **Impedir digitar el sueldo base APS**: «Remuneración base pactada» fuera del perfil APS; la API rechaza `baseSalary` y montos para `LEY_19378` | Contratos: alta APS solo con sueldo 0, PATCH del sueldo rechazado; triggers `aps_contract_guard` y `aps_dated_salary_guard` (anexos y eventos con fecha tampoco lo cambian); campo REMUNERACION_BASE inactivo en el perfil APS; formulario web sin el campo para APS | `contracts/contracts.service.ts`, migración §8, §10, §14, `web/ContractsPage.tsx` | aps01: casos 01/08 (API, trigger, evento con fecha); mreg05/06 adaptadas | IMPLEMENTADO Y PROBADO |
| F1-08 | **Proteger la Matriz 1** (`ApsCareerLevel`): fuera del mantenedor genérico; solo lectura hasta su flujo | Nunca estuvo en el mantenedor genérico (verificado); ahora cada celda exige su encabezado versionado y solo se escribe en BORRADOR de la misma entidad (trigger) | migración §5 | aps01: «una celda enviada no se modifica» | IMPLEMENTADO Y PROBADO |
| F1-09 | **Proteger la Matriz 2** (`ApsBaseSalaryScale`) | Igual que F1-08, con monto > 0 y referencia de 44 horas | migración §5 | aps01 (mismo trigger) | IMPLEMENTADO Y PROBADO |
| F1-10 | **Ningún pago APS sin un resultado autorizado** | `APS_19378` sigue fuera de `IMPLEMENTED_ENGINE_REGIMES` y `POR_DEFINIR` en libros; regla pura `apsPaymentBlockReason` (sin determinación CONTROLADA o sin motor → excluido); la ficha informa el bloqueo | `aps-career/aps-rules.ts`, `payroll/regime-resolver.ts` (sin cambios) | unitarias F1-10; aps01 caso 24 | IMPLEMENTADO PARCIALMENTE (la verificación en el procesador de nómina se agregará con el motor APS, hoy inexistente) |
| F1-11 | **Controles de integración**: `eventClass` (ADMINISTRATIVO / AUTORIZADO_PAGO) y `correlationId` | Columnas con CHECK; los ADMINISTRATIVOS nacen PENDING y se resuelven `NOT_APPLICABLE` en la misma transacción; el sueldo base controlado viaja como `AUTORIZADO_PAGO` correlacionado con la determinación | `integration/integration-outbox.service.ts`, migración §4 | aps01 caso 23 | IMPLEMENTADO Y PROBADO |
| F1-12 | **Independencia entre cálculo y aprobación**: el perfil APS deja de recibir el nivel desde el DTO; solo una decisión aprobada crea una versión del perfil | El perfil APS solo recibe el establecimiento; categoría y nivel salen de las decisiones aprobadas; montos de la determinación controlada; trigger `aps_contract_profile_guard` | `aps/aps-contract-profiles.*`, `aps-career/aps-career.service.ts` | aps01 casos 09 | IMPLEMENTADO Y PROBADO |

### Correcciones adicionales del Prompt Maestro (§4)

- **A. Nivel**: el nivel resulta de la matriz activa y los antecedentes reconocidos; `expectedLevel` distinto se rechaza («no se fija libremente»); sin matriz activa solo procede el INGRESO al nivel 15 (arts. 27–28 DS) con su acto; un nivel peor no se aplica automáticamente (REVISION formal, PVJ-11).
- **B. Sueldo base**: ver F1-07 y §C.
- **C. Capacitación**: ver F1-01.
- **D. Seguridad transversal**: autoaprobación, beneficiario, IDOR (acceso por id fuera del alcance: 403), rutas antiguas, ADMIN sin atajo, borrado físico, retroactividad (perfil y decisiones solo hacia adelante; períodos alcanzados → `PENDIENTE_ANEXO`).
- **E. Cambio de régimen**: un contrato no se convierte a ni desde la Ley 19.378 cambiando el campo (API 409 y trigger), en ambos sentidos.

---

## C. Implementación funcional (F2–F3)

**Módulo nuevo** `apps/api/src/aps-career/` (servicio, controlador, reglas puras y pruebas), rutas bajo `/api/aps-career`.

| Componente | Qué hace | Estado |
|---|---|---|
| Ficha contractual APS | `GET /aps-career/contracts/:id`: categoría, bienios, capacitación, puntaje, nivel calculado/aprobado, sueldo base 44 h y aplicable, asignación de atención primaria, estado, decisiones e historial; nada editable | IMPLEMENTADO Y PROBADO |
| Categoría A–F | Sugerencia (título académico ↔ profesión APS) → propuesta (operador) → validación técnica → aprobación con acto (SHA-256); una sola propuesta abierta; vigencias sin traslape | IMPLEMENTADO Y PROBADO (habilitación de la Superintendencia: verificación manual, sin integración) |
| Nivel 15–1 | Evaluación (experiencia + capacitación vigente, sin excedentes) → propuesta (Responsable de Carrera) → aprobación (autoridad) | IMPLEMENTADO Y PROBADO |
| Matriz 1 (puntajes) | Encabezado versionado + 90 celdas; V-01…V-05, V-05b, V-10, V-12, V-13; flujo BORRADOR → PENDIENTE_VALIDACION → VALIDADA → APROBADA (2 niveles, personas distintas, ninguna beneficiaria) → ACTIVA (control + acto); la anterior se cierra el día previo | IMPLEMENTADO Y PROBADO |
| Matriz 2 (sueldos) | Igual, con V-06…V-09, V-15, acuerdo del Concejo obligatorio (art. 39), regla de jornada y redondeo declarados, simulación de impacto | IMPLEMENTADO Y PROBADO |
| Capacitación | Validación técnica de la actividad y del antecedente individual (Responsable Técnico) → motor (art. 45, 51–53) → reconocimiento (Responsable de Carrera) → libro anual FIFO (art. 54; excedentes de la DT) | IMPLEMENTADO Y PROBADO; **puntajes reales BLOQUEADOS** hasta aprobar parámetros y PVJ-04/05/06 |
| Experiencia y bienios | Fuente única: módulo transversal de Bienios (períodos superpuestos se cuentan una vez); `ApsBiennium` deprecado sin borrado (D-15) | IMPLEMENTADO Y PROBADO |
| Aprobaciones y auditoría | Segregación por RUN en cada paso; bitácora encadenada | IMPLEMENTADO Y PROBADO |
| Postgrados | Sin efecto automático en carrera (registro existente `ApsPostgraduate`); asignación de postgrado no implementada | NO IMPLEMENTADO (PVJ-12) |
| Dotación (MREG-06) en la categoría | La propuesta no verifica aún el cupo por categoría | PENDIENTE POR DEPENDENCIA TÉCNICA |
| Formalización de contratos APS en `gpr` | Sigue `PREPARADO` (instrumento y establecimiento «por definir», empleadores sin naturaleza jurídica) | BLOQUEADO POR VALIDACIÓN JURÍDICA / INSTITUCIONAL |

---

## D. Remuneraciones (F4)

| Elemento | Fórmula / regla | Estado |
|---|---|---|
| Sueldo Base APS (haber 1) | Celda (categoría aprobada, nivel aprobado) de la escala ACTIVA a la fecha; 44 h; jornada parcial: `monto × horas/44` con redondeo declarado **solo si** `APS_JORNADA_PROPORCIONAL_44` está aprobado; ≥ SBMN proporcional (art. 24); no inferior al anterior sin revisión (PVJ-11) | IMPLEMENTADO Y PROBADO; jornada parcial **BLOQUEADA** en `gpr` (PVJ-21) |
| Asignación de Atención Primaria (haber 2) | `APS_ASIG_ATENCION_PRIMARIA_PCT` (100%, art. 25) × haber 1; dependiente, no editable; `apsRemunerationLines` aplica el mismo factor de devengo a ambos | Cálculo IMPLEMENTADO Y PROBADO; parámetro en BORRADOR |
| Integración Clase de Datos | Determinación CONTROLADA → `Contract.baseSalary` + evento `AUTORIZADO_PAGO` → CTR.SUELDO_BASE; perfil → CTR.NIVEL / CTR.CATEGORIA_FUNCIONARIA | IMPLEMENTADO Y PROBADO (copia) |
| Conceptos de nómina APS, liquidación APS | No se crearon conceptos reales ni procedimiento APS del motor | **BLOQUEADO POR VALIDACIÓN JURÍDICA** (PVJ-13) |
| CONTAB-02 (Debe/Haber, preasientos) | Sin reglas para conceptos APS (dependen de los conceptos) | **BLOQUEADO POR VALIDACIÓN JURÍDICA** (PVJ-13) |
| LRE / PREVIRED | Sin mapeo APS | **BLOQUEADO POR VALIDACIÓN JURÍDICA** (PVJ-13) |
| Correcciones / retroactivos | Si el contrato está alcanzado por nóminas iniciadas o cerradas, la determinación queda `PENDIENTE_ANEXO` y no reescribe nada | IMPLEMENTADO PARCIALMENTE (no probado: no hay nóminas APS) |
| Licencias e incidencias | Sin tratamiento asimétrico; incidencias sin regla → PENDIENTE (PVJ-22) | IMPLEMENTADO PARCIALMENTE (regla pura probada; sin motor APS) |

---

## E. Pruebas

Todas las pruebas se ejecutaron **realmente** en esta pasada, sobre copias aisladas `gpr_tmp_*` restauradas del respaldo (nunca sobre `gpr`), con sesiones legítimas (contraseña + TOTP) y datos ficticios con prefijo.

| Suite | Alcance | Resultado |
|---|---|---|
| Unitarias API (Vitest) | 88 archivos, incluye `aps-career/aps-rules.spec.ts` (29 casos: art. 45/51–53, T-EXC-01..07 y 15, V-01..V-09, 20 pasos, haberes, F1-10) | **941 / 941** |
| `test/aps01.functional.mjs` (copia restaurada + migración) | 124 casos: F1-01..F1-12, casos 01–17, 19–24, 31, concurrencia, integridad | **124 / 124** |
| `test/aps01.functional.mjs` con la **dist oficial** sobre copia de `gpr` **después del despliegue** | Ídem | **124 / 124** |
| `nomina-ct.functional` (paridad Código del Trabajo, `--ciclo`) | build anterior sobre copia sin migrar **vs** build APS-01 sobre copia migrada | 21/21 y 21/21; **sin diferencias de cálculo** (solo identificadores sintéticos aleatorios) |
| `mreg01.functional` (regímenes, Docente, Honorarios, AE) | build APS-01 | **70 / 70** |
| `mreg05.functional` (Docente, APS, Asistentes 19.464/21.109) | build APS-01 | **65 / 65** |
| `mreg06.functional` (dotación y formalización) | build APS-01 | **31 / 31** |
| `contab02.functional` (contabilidad) | build APS-01 / build anterior sin migrar | **98 / 99 en ambas**: la única falla es **preexistente** (espera la versión 2 del preasiento y la base actual produce la 3; el cuadre de $116.850 es correcto). No la introduce APS-01 |
| Reversión `REVERTIR_APS01.sql` | copia migrada → revertida vs copia sin migrar | esquema idéntico y conteos por tabla idénticos |
| Web | `tsc -b` y `vite build` (carpeta aparte) | sin errores |

**Ajustes a suites existentes (justificados):** `mreg01` (caso 16 acepta el nuevo rechazo 409 de la conversión CT → APS), `mreg05` y `mreg06` (el contrato APS de prueba nace con sueldo 0 y el perfil APS con nivel o montos digitados ahora se rechaza). Reflejan reglas nuevas obligatorias; no se relajó ninguna verificación de otros regímenes.

**Casos de la lista del Prompt (§8) por estado:**

- Ejecutados y aprobados: 01–17, 19–24, 26 (sin preasientos APS, verificado por ausencia), 31, 32 (CT), 33 (Docente en mreg01/05), 34 (Asistentes en mreg05), 35 (Honorarios en mreg01).
- **No ejecutados (bloqueados):** 18 (cupo de dotación por categoría: no implementado), 25–28 (CONTAB-02, preasientos, LRE y PREVIRED APS: PVJ-13), 29–30 (correcciones y períodos cerrados APS: no existe nómina APS que corregir; la regla `PENDIENTE_ANEXO` no se pudo ejercitar).
- **Incidencias encontradas y corregidas durante las pruebas:** triggers con columnas de otra tabla (PL/pgSQL), guardia de integración (eventos ADMINISTRATIVOS), CHECK de aprobaciones en dos niveles, lectura fuera de la transacción tras la validación técnica, bloqueo consultivo `void`, validación global que descartaba en silencio los campos extra, y traslape de vigencias del perfil APS detectado por el Monitor de Integración.

---

## F. Consultas jurídicas pendientes (texto de la especificación §33 y §29)

| PVJ | Problema jurídico | Norma | Criterio / fuente | Alternativas | Impacto funcional | Impacto remuneracional | Recomendación | Validación institucional | Estado final |
|---|---|---|---|---|---|---|---|---|---|
| **PVJ-13** | Clasificación previsional y tributaria de cada concepto APS (haber 1, haber 2, art. 45) | Ley 19.378 arts. 23 y 25; DL 3.500; LIR | Ambos son remuneración (art. 23); su tratamiento imponible/tributable no está verificado en fuente oficial | Imponible y tributable ambos / distinción por concepto según dictamen | Sin conceptos reales ni reglas CONTAB-02 | Sin liquidación APS | Pedir pronunciamiento (SP/SII/DT o asesoría jurídica de la entidad) y crear los conceptos con esa fuente | Sí | **ABIERTA — bloqueo seguro de F4** |
| **PVJ-21** | ¿El sueldo base de escala local es proporcional a la jornada sobre 44 h? | Ley 19.378 art. 24 (solo dice del SBMN) | Sin texto expreso para la escala local | `PROPORCIONAL_44` (recomendada) / `TABLA_POR_JORNADA` (montos aprobados por jornada) | Jornada parcial bloqueada salvo parámetro aprobado | Funcionarios a jornada parcial sin determinación | Resolver por la asesoría jurídica; aprobar `APS_JORNADA_PROPORCIONAL_44` o usar tabla por jornada | Sí (D-17) | **ABIERTA — bloqueo seguro de la jornada parcial** |
| **PVJ-22** | Incidencias que afectan solo al sueldo base y su efecto en la asignación | Ley 19.378 art. 25 | Sin regla validada | Tratamiento simétrico (mismo factor) / asimétrico por incidencia | El motor APS no existe aún; la regla pura deja PENDIENTE | Riesgo de asignación incorrecta | Mantener simetría como única regla hasta dictamen | Sí | **ABIERTA** |
| **PVJ-23** | Autoridad que aprueba la Matriz 1 (decreto alcaldicio, directorio, Concejo) y la escala (Concejo, art. 39) | Ley 19.378 art. 39; DS 1.889 art. 26 | La escala exige Concejo (implementado); la Matriz 1 queda con acto genérico registrado | Decreto / reglamento / Concejo | El acto se registra con tipo, número, fecha y SHA-256; no se presume su validez | — | Definir D-16 antes de activar la Matriz 1 en `gpr` | Sí | **ABIERTA** |
| **PVJ-24** | Método para verificar el 80% (art. 41) y 45/35% (art. 42) | Ley 19.378 arts. 41–42; DS arts. 30 y 38 | Sin método oficial | Máximo de bienios sin capacitación / capacitación sin experiencia / combinados | V-08 y V-09 implementados con el método «cada componente por separado», bloqueantes | Una escala que no cumpla no se activa | Confirmar el método; si es combinado, se agrega una validación | Sí | **ABIERTA — validación provisional bloqueante** |

No se consultaron hoy fuentes externas: los textos legales usados (arts. 24, 25, 39, 41, 42 de la Ley 19.378; arts. 26, 45, 51–54 del DS 1.889) son los leídos en LeyChile el 20-11-2026 y registrados en la especificación v2.0. Los parámetros cargados quedan en BORRADOR y **sin verificación normativa** hasta que una persona los contraste y apruebe.

---

## G. Despliegue

**Despliegue PARCIAL** (lo seguro), el 22-11-2026, con la autorización del mandato:

| Paso | Resultado |
|---|---|
| `gpr` sin cambios desde el respaldo inicial | huella de conteos idéntica (`644e884a…`) |
| Respaldo inmediato previo | `C:\Respaldos_GPR\gpr_pre_aps01_despliegue_20261122_2014.dump`, SHA-256 `008b534df608545dcc515827483ade82257f4063b8bc6b618ec3c50d19a82dd3`, `sha256sum -c` OK, 368 tablas con datos |
| API anterior | `C:\Respaldos_GPR\dist_712a358_20261122` |
| `prisma migrate deploy` en `gpr` | 126 migraciones (última `20270101090000_aps01_contencion_carrera`) |
| Verificación posterior (solo lectura) | 16 permisos nuevos; 5 roles APS con **0 usuarios asignados**; 15 parámetros APS en **BORRADOR**; política de bienios versión 1; **0 contratos Ley 19.378**; perfil APS sigue `PREPARADO` |
| API oficial | `nest build` en `apps\api\dist`; prueba de humo contra `gpr` (salud 200, rutas APS sin sesión 401, sin errores) y detenida. **Estaba detenida antes y no se dejó iniciada.** |
| Web | Sin cambios de despliegue (se ejecuta con Vite desde el código; la ficha APS nueva rige al iniciarla) |
| Push remoto | **No** realizado |

**Commits:** `bc06ddc` (migración y esquema), `99eed73` (API: F1 y carrera APS), `b2be8f1` (pruebas), `09d6a21` (web), y el commit de este informe.

**Qué quedó deshabilitado a propósito en `gpr`:** liquidación APS (PVJ-13), jornada parcial (PVJ-21), puntajes de capacitación (parámetros en BORRADOR, PVJ-04/05/06), matrices (no hay ninguna cargada: los montos y rangos son decisiones de la entidad D-01…D-03 con su acto), formalización de contratos APS (`PREPARADO`).

**Para empezar a operar (decisiones humanas, en este orden):**

1. Asignar los 5 roles APS a personas distintas, con RUN registrado (Seguridad → Roles); el sistema rechaza combinaciones incompatibles.
2. Verificar normativamente y aprobar los 15 parámetros APS en BORRADOR (Parámetros legales), y cargar el SBMN por categoría con su fuente.
3. Resolver PVJ-05/06 (conversión de notas y combinación de factores) y registrar los parámetros de la entidad.
4. Preparar, validar, aprobar (dos niveles) y activar la Matriz de carrera y la Escala de sueldos con su acto (y acuerdo del Concejo).
5. Completar la formalización APS (instrumento, establecimiento, naturaleza jurídica del empleador) para pasar el perfil a OPERATIVO.
6. Resolver PVJ-13 y crear los conceptos de nómina APS con sus reglas CONTAB-02 antes de cualquier pago.

**Reversión:** detener la API; `psql -d gpr -v ON_ERROR_STOP=1 -1 -f C:\Respaldos_GPR\REVERTIR_APS01.sql` (se detiene si ya existen datos APS-01; en ese caso `pg_restore --clean --if-exists --no-owner -d gpr gpr_pre_aps01_despliegue_20261122_2014.dump`); reemplazar `apps\api\dist` por `dist_712a358_20261122`; `git revert` de los cuatro commits. Probada en copia: esquema y conteos idénticos al estado anterior.

---

## H. Matriz final

| Fase | Requisito | Estado | Archivo | Prueba | Pendiente | Consecuencia |
|---|---|---|---|---|---|---|
| F1 | 12 medidas de contención | IMPLEMENTADO Y PROBADO (F1-10 parcial) | migración, `aps/*`, `bienniums/*`, `contracts/*`, `integration/*` | aps01 + unitarias | Verificación F1-10 dentro del motor APS cuando exista | Sin vía para digitar puntajes, niveles o sueldos APS |
| F1 | Cambio de régimen a/desde APS | IMPLEMENTADO Y PROBADO | `contracts.service.ts`, trigger | aps01 14, mreg01 16 | — | Exige término y nueva contratación |
| F2 | Ficha contractual APS | IMPLEMENTADO Y PROBADO | `aps-career/*`, `web/ContractsPage.tsx` | aps01 | Verificación visual en navegador | Solo lectura de resultados |
| F2 | Formalización de contratos APS | BLOQUEADO POR VALIDACIÓN JURÍDICA | perfil MREG `PREPARADO` | mreg06 | Instrumento, establecimiento, naturaleza del empleador | No se pueden crear contratos APS en `gpr` |
| F3 | Categoría, nivel, bienios | IMPLEMENTADO Y PROBADO | `aps-career/*` | aps01 02, 03, 12, 13 | Cupo de dotación por categoría | — |
| F3 | Matriz 1 y Matriz 2 | IMPLEMENTADO Y PROBADO | `aps-career/*`, migración | aps01 04–07 | Cargar matrices reales con su acto (D-01…D-03, D-16) | Sin matrices activas en `gpr`: todo sueldo queda BLOQUEADO |
| F3 | Capacitación | IMPLEMENTADO Y PROBADO | `aps-career/*`, `aps/*` | aps01 10–11, unitarias T-EXC | PVJ-04/05/06/07b; aprobar parámetros | Puntajes reales PENDIENTES |
| F4 | Sueldo base y asignación APS | IMPLEMENTADO Y PROBADO | `aps-rules.ts`, `aps-career.service.ts` | aps01 20–23, unitarias | SBMN y parámetros por aprobar; PVJ-21 | Sin determinaciones en `gpr` |
| F4 | Liquidación, CONTAB-02, LRE, PREVIRED | BLOQUEADO POR VALIDACIÓN JURÍDICA | — | — | PVJ-13 | **APS no liquidable** |
| F5 | Pruebas y regresión | ver §E | `test/aps01.functional.mjs`, `aps-rules.spec.ts` | — | Casos 18, 27–30 no ejecutables aún | — |

---

## I. Addendum 23-11-2026 — Pantallas APS

Se agregaron las pantallas que faltaban (antes solo operables por API):

- **Gestión de Personas → Carrera APS** (`/aps-career`, permiso `aps.view`): pestañas *Matriz de carrera*, *Escala de sueldos* (grilla 6×15, borrador, validaciones V-01…V-15 recalculadas, envío, validación técnica, aprobación nivel 1 y 2, simulación de impacto y activación con acto y acuerdo del Concejo) y *Validación de cursos* (Responsable Técnico).
- **Registro de Capacitación APS** rehecho: alta con nota y asistencia; anulación con motivo (sin borrado ni cierre manual); por curso: validar técnicamente, recalcular, reconocer con acto o rechazar; libro anual (generado, trasladado, computable, excedente, acumulado, versión).
- **Acto administrativo**: componente común; la huella SHA-256 se calcula en el navegador desde el documento (no se sube).
- **Control Bienal (antiguo)**: las eliminaciones pasan a anulación con motivo; aviso de que la carrera usa el módulo Control de Bienios.

**Verificación visual** (copia aislada `gpr_tmp_ui`, API de prueba en 3790, Vite en 5181, cuenta ficticia con TOTP): escala activa con sus validaciones y 90 montos; capacitación con puntaje 96, motivo PVJ-04 y rechazo; validación de cursos; sin errores de consola. La ficha APS dentro de Contratos no se revisó visualmente (la cuenta de prueba solo tenía rol APS).
