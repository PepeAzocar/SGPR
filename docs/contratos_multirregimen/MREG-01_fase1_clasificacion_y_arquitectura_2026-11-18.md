# MREG-01 — Contratos laborales multirrégimen, fase 1

**Alcance:** clasificación, arquitectura y preparación de la contratación por estatuto.

Fecha: 2026-11-18 · Rama `fase13-base` · **Sin desplegar** · Migración `20261224090000_mreg01_contratos_multirregimen` **aplicada solo en copias aisladas** (`gpr` sigue en 117).

> La preparación estructural de un régimen **no es** su habilitación legal ni remuneracional.
> - Docente, APS y Asistentes quedan **PREPARADOS**: muestran su clasificación y su estructura, pero **no se formalizan** ni se calculan en Nómina.
> - Código del Trabajo sigue **OPERATIVO** sin cambios en sus reglas.

## 1. Estado anterior de Contratos

Ya existía una parte importante de la base multirrégimen. Se reutilizó sin reconstruir nada.

| Componente existente | Qué hacía |
|---|---|
| `Contract.laborRegimeId` | El régimen pertenece a la **relación**, no a la persona. |
| `StaffCategory` | Estamento por régimen. Restringe contratos simultáneos: solo en estamentos distintos. |
| `ContractType` | Modalidad por régimen: CT INDEFINIDO, PLAZO_FIJO, OBRA; Docente TITULAR, CONTRATA, INDEFINIDO, PLAZO_FIJO; APS TITULAR, CONTRATA, SUPLENTE. |
| `TeacherContractProfile` | Perfil docente: horas de aula, RBD y tramo, con versiones. |
| `ApsContractProfile` | Perfil APS: categoría A–F, nivel, establecimiento y asignaciones. |
| `regime-rules.ts` | Reglas previas de jornada y gratificación por régimen (ver §11). |
| Motor de Nómina | `IMPLEMENTED_ENGINE_REGIMES = {CODIGO_TRABAJO}`. Los demás regímenes resultan `NO_CALCULADO_REGIMEN_NO_IMPLEMENTADO`. |
| Clase de Datos | Ya transmite `CTR.REGIMEN`, `CTR.EMPLEADOR`, `CTR.ESTAMENTO`, `CTR.POSICION`, `CTR.CENTRO_COSTO` y `CTR.AREA` por contrato. |
| Formalización | Matriz contractual por régimen y tipo. Hoy solo existe `CTR_INDEFINIDO_CODIGO_TRABAJO`. |

**Brechas encontradas:**
- El formulario era único: cualquier régimen se elegía en una lista plana, sin clasificación previa.
- Ninguna regla impedía formalizar un régimen sin requisitos definidos. Solo lo frenaba, de hecho, la falta de matrices.
- No había compatibilidad empleador–régimen.
- **Seguridad:**
  - el alta de contratos no verificaba que el empleador estuviera en el alcance del operador;
  - `GET /contracts/:id` (y, por él, la modificación, la eliminación y la emisión de documentos) no aplicaba el alcance.
- **Identificación:** un operador con alcance por empresa **no podía encontrar** a una persona aún no contratada, porque el buscador solo mostraba personas con contrato en sus empresas. Esto impedía el primer contrato de una persona nueva.

## 2. Arquitectura implementada

- **Un único módulo de Contratos**, con un **perfil de contratación por régimen** (`ContractRegimeProfile`) y estado `OPERATIVO | PREPARADO | INACTIVO`.
- **El estado no se cambia desde la interfaz.** Pasar un régimen a OPERATIVO exige una migración revisada, el mismo criterio ya usado para `engineRegime`.

Tablas nuevas (migración aditiva, sin modificar datos existentes):

| Tabla | Contenido |
|---|---|
| `ContractRegimeProfile` | Una fila por régimen. Contiene el código (CT, ED, APS, AE), la descripción, el estado y el mensaje de bloqueo. |
| `ContractRegimeField` | Campos del formulario por régimen. Para cada uno registra el grupo funcional, si es **COMÚN** o **ESPECÍFICO**, su exigencia (`OBLIGATORIO`, `CONDICIONAL`, `OPCIONAL`, `POR_DEFINIR`), la estructura donde se almacena y el catálogo de sus opciones. |
| `ContractRegimeInstrument` | Instrumentos de formalización por régimen: contrato, anexo, resolución, nombramiento u otro. Estado `HABILITADO` o `POR_DEFINIR`. |
| `LegalEntityLaborRegime` | Compatibilidad empleador–régimen. **Sin filas, el empleador conserva el comportamiento anterior.** |

**Regla de clasificación** (`contracts/regime-classification.ts`, función pura con pruebas):
- Honorarios se rechaza siempre como contrato laboral, porque se administra en su módulo.
- Se rechaza un régimen inactivo o sin perfil.
- Se rechaza un empleador sin el régimen habilitado.
- Se rechaza un estamento o una modalidad de otro régimen.
- Un régimen PREPARADO devuelve el mensaje de bloqueo.
- Solo un régimen OPERATIVO sin impedimentos es formalizable.

**Puntos de control en el backend** (no dependen de la interfaz):
- `POST /contracts`:
  - empleador dentro del alcance;
  - `assertFormalizable`, incluso para un ADMIN.
- `PATCH /contracts/:id`: cambiar el régimen o el empleador exige el alcance y la clasificación.
- `GET /contracts/:id`: se aplica el alcance. Esto cubre también la modificación, la eliminación y los documentos.

**API nueva** (`/contract-regimes`, área `people`):

| Ruta | Permiso | Uso |
|---|---|---|
| `GET /contract-regimes` | people.view | Perfiles, campos, instrumentos, estamentos y modalidades del régimen, matrices activas y cálculo de nómina habilitado. |
| `GET /contract-regimes/employers` | people.view | Solo los empleadores del alcance, con sus regímenes. |
| `GET /contract-regimes/employers/:id` | people.view | Compatibilidad de un empleador. |
| `PUT /contract-regimes/employers/:id` | ADMIN o people.manage | Cambia la compatibilidad. Exige motivo y queda en `mantenedor_auditoria` con el valor anterior y el nuevo. No admite Honorarios. |
| `POST /contract-regimes/hiring-check` | people.manage | Verifica la clasificación: impedimentos, mensaje de régimen preparado y trayectoria contractual de la persona (solo empresas del alcance). |

## 3. Selector de régimen (interfaz)

`Contratos → Nueva contratación` (botón visible solo con permiso de mantención):

1. **Clasificación.** Empleador (solo los asignados) y régimen en cuatro tarjetas con descripción y estado. Un régimen no habilitado para el empleador aparece desactivado y explica el motivo. Remite Honorarios a su módulo.
2. **Identificación.** Búsqueda por RUN o nombre, incluidas las personas aún no contratadas, o enlace para incorporar la persona en Colaboradores. Muestra la trayectoria contractual de la misma identidad, con el régimen de cada contrato.
3. **Datos contractuales:**
   - **Código del Trabajo:** abre el **formulario vigente**. Empleador, régimen y persona quedan fijados por la clasificación, con la opción «Cambiar clasificación».
   - **Regímenes preparados:** se presenta su estructura por grupos: campo, si es común o específico, su exigencia y las opciones que hoy ofrecen los catálogos existentes.
4. **Revisión y formalización.** En los regímenes preparados, el resumen indica «Cálculo de nómina: no habilitado» y el botón **«Formalizar contrato (no disponible)»** queda desactivado con el mensaje: «Régimen preparado para configuración contractual…».

Nueva página **Gestión de Personas → Regímenes contractuales** (`/contract-regimes`):
- estado de cada régimen, estamentos, modalidades, matrices y cálculo de nómina;
- estructura de cada régimen;
- **matriz de campos** en cuatro columnas;
- compatibilidad empleador–régimen, editable solo por quien tiene permiso.

**Compatibilidad con la API oficial actual:** el Vite oficial sirve este árbol de trabajo, pero la API oficial aún no tiene estas funciones. Si falta la ruta, «Nueva contratación» abre directamente el formulario anterior, con la misma lista de regímenes. Lo probé con la compilación oficial vigente: alta CT completa, sin errores.

## 4. Configuraciones creadas (semilla de la migración)

| Perfil | Régimen | Estado | Campos | Instrumentos |
|---|---|---|---|---|
| CT | CODIGO_TRABAJO | OPERATIVO | 18 (15 comunes + 3 específicos vigentes) | Contrato y anexo: HABILITADOS |
| ED | LEY_19070 | PREPARADO | 22 (15 comunes + 7 específicos) | 5, POR_DEFINIR |
| APS | LEY_19378 | PREPARADO | 19 (15 comunes + 4 específicos) | 5, POR_DEFINIR |
| AE | LEY_19464 | PREPARADO | 20 (15 comunes + 5 específicos) | 5, POR_DEFINIR |

**Regímenes no ofrecidos** porque no tienen perfil: `ESTATUTO_ADMINISTRATIVO`, `ESTATUTO_MUNICIPAL`, `LEY_21109` y `OTRO`. Honorarios nunca se ofrece. La Ley 21.109 figura como **normativa aplicable** dentro de Asistentes, como pide la fase.

## 5. Matriz de campos — CT · Docente · APS · Asistentes

Exigencia: **Ob** obligatorio · **Co** condicional · **Op** opcional · **PD** por definir (fase 2) · **—** no aplica.

| Campo | Grupo | Tipo | CT | Docente | APS | Asistentes |
|---|---|---|---|---|---|---|
| Empleador | Clasificación | Común | Ob | Ob | Ob | Ob |
| Régimen laboral | Clasificación | Común | Ob | Ob | Ob | Ob |
| Colaborador (RUN o nombre) | Identificación | Común | Ob | Ob | Ob | Ob |
| Categoría o estamento | Condiciones | Común | Ob | PD | PD | PD |
| Calidad o modalidad de vinculación | Condiciones | Común | Ob | PD | PD | PD |
| Cargo y posición | Organización | Común | Ob | PD | PD | PD |
| Establecimiento o unidad organizacional | Organización | Común | Op | PD | PD | PD |
| Centro de costo | Organización | Común | Ob | PD | PD | PD |
| Jornada contractual | Condiciones | Común | Ob | PD | PD | PD |
| Fecha de inicio | Vigencia | Común | Ob | PD | PD | PD |
| Fecha de término | Vigencia | Común | Co (según tipo) | PD | PD | PD |
| Evento y motivo | Vigencia | Común | Op | PD | PD | PD |
| Fecha Efectiva del movimiento | Vigencia | Común | Ob | PD | PD | PD |
| Instrumento de formalización | Formalización | Común | Ob | PD | PD | PD |
| Remuneración base | Remuneración | Común | Ob | PD | PD | PD |
| Limitación de jornada (art. 22) | Condiciones | Específico | Op | — | — | — |
| Modalidad de gratificación | Remuneración | Específico | Op | — | — | — |
| Cobertura (titular o reemplazo) | Organización | Específico | Ob | — | — | — |
| Establecimiento educacional (RBD) | Establecimiento | Específico | — | PD | — | PD |
| Función docente | Función | Específico | — | PD | — | — |
| Horas de docencia de aula | Jornada | Específico | — | PD | — | — |
| Dotación docente | Dotación | Específico | — | PD | — | — |
| Antecedentes profesionales | Profesional | Específico | — | PD | — | — |
| Tramo de desarrollo profesional | Profesional | Específico | — | PD | — | — |
| Componentes remuneracionales del régimen | Remuneración | Específico | — | PD | — | — |
| Establecimiento de salud | Establecimiento | Específico | — | — | PD | — |
| Categoría funcionaria (A a F) | Categoría | Específico | — | — | PD | — |
| Nivel | Categoría | Específico | — | — | PD | — |
| Antecedentes remuneracionales APS | Remuneración | Específico | — | — | PD | — |
| Normativa aplicable (19.464 / CT / 21.109) | Normativa | Específico | — | — | — | PD |
| Categoría funcional | Función | Específico | — | — | — | PD |
| Función desarrollada | Función | Específico | — | — | — | PD |
| Antecedentes remuneracionales AE | Remuneración | Específico | — | — | — | PD |

En CT, las exigencias reproducen el flujo vigente; no se agregó ninguna exigencia nueva.

**Opciones disponibles hoy**, tomadas de los catálogos existentes y mostradas solo como consulta en los regímenes preparados:

| Régimen | Opciones |
|---|---|
| Docente | Funciones docente, directiva y técnico-pedagógica. Modalidades Titular, Contrata, Indefinido y Plazo fijo. |
| APS | Categorías A–F (`ApsEmployeeCategory`). Modalidades Titular, Contrata y Suplente. |
| Asistentes | Sin estamentos ni modalidades. Normativa aplicable: Ley 19.464, Código del Trabajo o Ley 21.109. |

## 6. Compatibilidad con Código del Trabajo

- La misma carga de `POST /contracts` sigue funcionando sin cambios (prueba 1).
- Las validaciones, la matriz, la cobertura y la posición, la superposición por estamento, las nóminas alcanzadas, los anexos, las prórrogas y su Fecha Efectiva, la gestión documental y la integración se conservan.
- Los contratos existentes quedaron idénticos (huella md5 por fila).
- El único cambio visible en CT es que el alta empieza en el selector y que el botón pasa a llamarse «Nueva contratación».

## 7. Historial Laboral y Fecha Efectiva

- **Alta:**
  - Fecha Efectiva = fecha de inicio;
  - el evento de integración lleva `classification` (empleador, régimen, estamento, modalidad).
- **Historial Laboral:** la entrada de contratación muestra **Régimen laboral** y **Categoría o estamento** como datos de la relación.
- Las prórrogas y los cambios de término conservan la regla PRORROGA-FE (día siguiente al término anterior). Probado de nuevo aquí.
- **Conservado:** el historial bitemporal, la distinción entre fechas contractuales y Fecha Efectiva, y la imposibilidad de modificar retroactivamente un contrato alcanzado por nóminas.

## 8. Integración preparada con Nómina

- **Circuito sin cambios:** Gestión de Personas → Clase de Movimiento (outbox) → Monitor de Integración → Clase de Datos → Nómina.
- **Cada contrato transmite:** persona, contrato, `CTR.EMPLEADOR`, `CTR.REGIMEN`, `CTR.ESTAMENTO`, jornada, posición (y de ella el cargo), centro de costo y vigencias.
- **Separación por régimen:** la población de un proceso de nómina se filtra por empleador y régimen. El motor resuelve la familia por `engineRegime` y solo calcula `CODIGO_TRABAJO`.
- **Regímenes nuevos:** no tienen contratos, no se crean y aparecen como «no implementado» en el motor (pruebas 16 y 17).
- No se modificaron fórmulas, conceptos ni nóminas cerradas.

## 9. Validaciones aplicadas

| Validación | Dónde |
|---|---|
| Empleador dentro del alcance (selector, verificación, alta, cambio, consulta por URL) | API |
| Régimen formalizable (perfil OPERATIVO) en alta y cambio de régimen o empleador | API |
| Honorarios excluido de Contratos laborales | API e interfaz |
| Compatibilidad empleador–régimen (si está configurada) | API e interfaz |
| Estamento y modalidad del mismo régimen | API (ya existía) y verificación |
| Contratos simultáneos solo en estamentos distintos | API (ya existía) |
| Contratos propios (segregación por identidad o RUN) en alta y modificación | API (ya existía, probado) |
| Cambio de compatibilidad: motivo obligatorio y auditoría | API |
| Búsqueda de personas no contratadas solo bajo pedido explícito (`unassigned=true`) y nunca de colaboradores de otras empresas | API |

## 10. Resultados de pruebas

| Suite | Resultado |
|---|---|
| Unitarias API (incluye `regime-classification.spec.ts`, 7 casos) | **883/883** |
| Unitarias web (incluye `hiringClassification.test.ts`) | **53/53** |
| Tipos API y web | Sin errores |
| **`test/mreg01.functional.mjs`** (nueva, copia limpia con migración, sesiones con contraseña + TOTP) | **70/70** |
| Regresión `movimientos` (MOV-01) | 88/88 |
| Regresión `ficha-accesos` | 56/56 |
| Regresión `ficha-accesos-rutas` | 37/37 |
| Regresión `cierre-mov` (PERM-HRS, prórrogas, Monitor, anexos) | 61/61 |

Las cinco suites funcionales corrieron cada una sobre su propia copia nueva, con la migración aplicada.

Cobertura de los 20 puntos exigidos en `mreg01.functional.mjs`:
- **1–3:** alta CT por el flujo vigente y tras el selector; consulta de contratos CT.
- **4–6:** selección de Docente, APS y Asistentes.
- **7:** campos específicos.
- **8:** categorías y modalidades incompatibles.
- **9:** empleador (alcance, compatibilidad con motivo y auditoría, Honorarios excluido).
- **10:** identidad única, búsqueda de persona no contratada y su alcance.
- **11:** contratos sucesivos.
- **12:** simultáneos (rechazo en el mismo estamento; aceptación en otro, creado con el mantenedor existente).
- **13:** Fecha Efectiva del alta.
- **14:** trazabilidad en el evento y en el Historial Laboral.
- **15:** integración CT en la Clase de Datos.
- **16:** bloqueo de la formalización (incluso ADMIN por API, Honorarios y cambio de régimen).
- **17:** sin cálculo.
- **18:** anexo y prórroga.
- **19:** seguridad (consulta, otra empresa por URL, contratos propios).
- **20:** regresión completa (tabla anterior).
- **Integridad:** nóminas cerradas y contratos existentes sin cambios.

**Interfaz real** (copia aislada, ingreso por la pantalla de login con contraseña y TOTP enrolado en el flujo normal):
- **Operador RRHH:**
  - Clasificación → Docente → búsqueda por RUN de una persona sin contrato → estructura preparada → Revisión, con «Formalizar» desactivado;
  - Clasificación → CT → formulario vigente con la clasificación fijada → contrato **UI-MREG-001 creado** → se abre el documento desde la matriz;
  - en Regímenes contractuales, la compatibilidad «CT + Docente» se guardó con motivo, y APS y Asistentes aparecieron desactivados en el selector;
- **Perfil de consulta:** sin «Nueva contratación» ni «Modificar»; ve la estructura.
- **API sin MREG (la oficial vigente):** se usa el formulario anterior y el contrato **UI-OLD-001 se creó** sin errores.

**Integridad oficial:**
- `gpr`: 117 migraciones, sin las tablas nuevas, sin usuarios de prueba;
- 1 retenido y 8 observados, como antes;
- huella de los resultados cerrados idéntica;
- API oficial sin reiniciar (PID 31220, `dist` de las 08:26).

## 11. Migraciones

- `20261224090000_mreg01_contratos_multirregimen`: aditiva (4 tablas y semilla).
- Aplicada **solo** en copias. **No aplicada en `gpr`.**
- Respaldo previo de `gpr`: `gpr_pre_mreg01.dump`, en el directorio temporal de la sesión.

**Reglas preexistentes que no son de esta fase** (en `regime-rules.ts`, ya vigentes):
- Docente: 44 h por empleador; tipo de contrato según la naturaleza del empleador; gratificación solo en el sector particular subvencionado.
- APS: 44 h; parcial de las categorías C–F de al menos 22 h; sin gratificación.

Se mantienen sin cambios y deben **validarse en la fase 2** junto con los requisitos que se entreguen.

## 12. Archivos

**API**
- `prisma/migrations/20261224090000_mreg01_contratos_multirregimen/migration.sql` (nuevo)
- `prisma/schema.prisma` (cuatro modelos nuevos y sus relaciones inversas)
- `src/contracts/regime-classification.ts` y `regime-classification.spec.ts` (nuevos)
- `src/contracts/contract-regimes.ts` (servicio y controlador nuevos)
- `src/contracts/contracts.module.ts`
- `src/contracts/contracts.service.ts`: alcance en alta, consulta y cambio; formalización; clasificación en el evento.
- `src/common/guards/roles.guard.ts` (`contract-regimes` → people)
- `src/employees/labor-history.service.ts` (régimen y estamento en el alta)
- `src/people-search/people-search.module.ts` (`unassigned` opcional)
- `test/mreg01.functional.mjs` (nuevo)

**Web**
- `src/components/contracts/HiringClassification.tsx` y `hiringClassification.test.ts` (nuevos)
- `src/pages/ContractRegimesPage.tsx` (nuevo)
- `src/pages/ContractsPage.tsx`
- `src/components/PersonSearch.tsx`
- `src/App.tsx`
- `src/navigation/menu.ts`

## 13. Pendiente por régimen

| Régimen | Pendiente para habilitar la formalización |
|---|---|
| Docente | Calidades de vinculación definitivas por tipo de empleador, función, dotación, horas de aula, antecedentes profesionales, componentes remuneracionales, instrumentos (¿contrato, nombramiento o decreto?), plantillas y matrices, y validación de las reglas preexistentes. |
| APS | Categoría funcionaria y nivel en el alta (hoy el perfil APS se crea después), establecimiento de salud, calidad (titular, contrata o suplente) con sus requisitos, instrumentos, plantillas y matrices, carrera y asignaciones (fuera de esta fase). |
| Asistentes | Criterios para aplicar la Ley 19.464, el Código del Trabajo o la Ley 21.109; estamentos y modalidades (hoy no existen); categoría y función; instrumentos; plantillas y matrices. |
| Todos los nuevos | Motor de cálculo propio (hoy «no implementado»), conceptos y fórmulas. Paso a OPERATIVO mediante migración revisada. |

## 14. Disponibilidad en la interfaz

| Régimen | Estado |
|---|---|
| Código del Trabajo | **Operativo:** clasificación, formulario vigente, formalización y nómina. |
| Docente, APS, Asistentes | **Preparados:** clasificación, identificación y estructura visibles; formalización bloqueada; sin cálculo. |
| Instalación oficial | La interfaz nueva ya se ve, porque Vite sirve el árbol de trabajo. Con la API oficial actual se usa automáticamente el formulario anterior. La página «Regímenes contractuales» informa que la función no existe en la API en ejecución, hasta desplegarla. |

## 15. Requisitos para la fase 2

1. Calidades o modalidades de vinculación por régimen y sus condiciones (empleador público o particular subvencionado, SLEP, corporación municipal).
2. Categorías o estamentos definitivos por régimen. Para Asistentes, crearlos.
3. Campos obligatorios y condicionales de cada régimen: qué pasa de POR_DEFINIR a OBLIGATORIO.
4. Instrumentos jurídicos de cada régimen y su flujo de aprobación y firma.
5. Plantillas y matrices contractuales por régimen.
6. Reglas de jornada y horas (validar las reglas preexistentes de Docente y APS).
7. Criterios de aplicación de las leyes 19.464, 21.109 y del Código del Trabajo para Asistentes.
8. Componentes remuneracionales y su integración con el motor, en una fase de Nómina separada.
9. Compatibilidad de cada empleador real con sus regímenes.

## 16. Observaciones fuera del alcance

- **Historial contractual de Contratos:** la tabla es más ancha que la pantalla (≈1.325 px en una vista de 1.024 px). Al enfocar un campo, el área principal se desplaza en horizontal. El problema ya existía y no lo modifiqué.
