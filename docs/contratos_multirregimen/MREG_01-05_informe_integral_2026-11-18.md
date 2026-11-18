# Contratación multirrégimen — informe integral MREG-01 a MREG-05

Fecha: 2026-11-18 · Rama `fase13-base`

**Estado:** **desplegado en la API oficial**. La base `gpr` está en 122 migraciones. Los cuatro estatutos quedan implementados hasta donde lo permiten las reglas verificadas y **sin formalización ni cálculo activados**. El Código del Trabajo sigue operativo.

## 1. Matriz de estado

| Funcionalidad | Estado |
|---|---|
| Código del Trabajo: contratación por el formulario vigente, anexos, prórroga, término e integración | **Implementado y operativo** |
| Asistente único de 5 pasos (clasificación con modalidad permitida, identificación, datos, revisión y formalización) | **Implementado y operativo** |
| Compatibilidad empleador–régimen y régimen según la naturaleza jurídica del empleador | **Implementado y operativo** |
| Registros incompletos (borradores): todos los regímenes, con revisión, alcance, identidad y auditoría | **Implementado y operativo** |
| 29 fuentes normativas con texto oficial, versión, URL y estado | **Implementado y operativo** |
| Modalidades, parámetros legales y requisitos de ingreso por régimen, como configuración | **Implementado y operativo** |
| Motor de Motivos de Eventos publicado (Utilidades), con auditoría | **Implementado y operativo** |
| Anexos: captura del nuevo centro de costo, posición (y con ella cargo y área), jornada o sueldo según el motivo | **Implementado y operativo** |
| Clase de Datos: `CTR.CATEGORIA_FUNCIONARIA`, `CTR.NIVEL`, `CTR.HORAS_AULA` por Fecha Efectiva | **Implementado**; se usará cuando existan contratos de esos regímenes |
| Perfil APS con Fecha Efectiva, versionado y niveles 1–15 | **Implementado** (corrección) |
| Ley 19.464 → Código del Trabajo: jornada de la Ley 21.561 y modalidades | **Implementado y pendiente de validación**: advierte, no bloquea |
| Tope del 20% de la dotación (docentes contratados; plazo fijo APS) | **Implementado y pendiente de validación**: advertencia; GPR no tiene el dato de dotación |
| Duración del plazo fijo: «un año laboral docente» y «año calendario» (APS) | **Implementado y pendiente de validación**: advertencia por interpretación |
| Formalización de Estatuto Docente, APS, Asistentes 19.464 y Asistentes 21.109 | **Preparado y bloqueado**, en la interfaz y en la API (incluso para ADMIN) |
| Cálculo de nómina de los regímenes especiales | **Preparado y bloqueado**: el motor los marca «no implementado» y no aplica fórmulas del Código del Trabajo |
| Anexos sobre contratos de regímenes preparados | **Preparado y bloqueado** |
| Plantillas o matrices: decreto alcaldicio, contrato docente, contrato de asistentes | **Pendiente por dependencia**: texto y cláusulas validados por la institución |
| Instrumento de los docentes de SLEP | **Pendiente por dependencia**: no se encontró la norma del instrumento |
| Naturaleza jurídica de los empleadores oficiales | **Pendiente por dependencia (dato institucional)**: los 2 empleadores de `gpr` no la tienen informada, así que los estatutos piden informarla |
| Dotación docente y de APS | **Pendiente por dependencia**: no existe el dato en GPR |
| Situación de traspaso municipal → SLEP | **Pendiente por dependencia**: disposiciones transitorias de las leyes 21.040 y 21.109 por analizar con cada empleador |
| Componentes remuneracionales y motores de cálculo por estatuto | **Pendiente**: fase de Nómina propia |

## 2. Arquitectura

- **Un único módulo de Contratos.** El régimen pertenece a la relación (`Contract.laborRegimeId`), no a la persona.
- **Conceptos separados:** persona, empleador (y su naturaleza jurídica), relación, régimen, estamento o categoría, calidad o modalidad (`ContractType`), cargo (vía posición), posición, establecimiento, centro de costo, jornada, condiciones remuneracionales, instrumento, Fecha Efectiva y vigencias.
- **Configuración normativa** (tablas `ContractRegime*`, `RegimeLegalSource`):
  - cada perfil, modalidad, parámetro, requisito, campo e instrumento cita su fuente, con versión del texto, vigencia y estado (`VERIFICADO_TEXTO` o `PENDIENTE_VALIDACION`);
  - lo que no tiene fuente queda `POR_DEFINIR` y no bloquea.
- **Habilitación:** un régimen pasa de PREPARADO a OPERATIVO **solo por migración revisada**. No existe ningún estado visual que lo habilite.
- **Revisión** (`contracts/regime-review.ts`): es una regla pura que no contiene parámetros legales en el código; los lee de la configuración.

## 3. Verificación normativa (texto oficial, LeyChile, consultado el 2026-11-18)

| Norma | Versión del texto | Artículos aplicados |
|---|---|---|
| Código del Trabajo (DFL 1/2002) | 2026-07-23 | 22 (40 h; exclusión inc. 2°), 159 N° 4 y 5 |
| Ley 21.561 | publicada 2023-04-26 | 1° transitorio: 44 / 42 / 40 h |
| Estatuto Docente (DFL 1/1996) | **2026-08-12** (incluye modificaciones de 2026) | 5, 25, 26, 29, 68, 69, 78, 79, 80 |
| Ley 21.040 | 2026-07-01 | 47 |
| Ley 19.378 | 2016-01-22 | 2, 5, 13, 14, 15, 37 (y 40) |
| Ley 19.464 | 2022-12-28 | 2, 3, 4 |
| Ley 21.109 | 2026-07-01 | 1, 2, 3, 4, 5, 22, 23, 39 |

**Reglas que ya estaban en el código, revisadas:**
- Ley 21.561 (fechas de la gradualidad): **correcta**.
- Estatuto Docente: 44 h y docencia de aula de 28 h 30 min por 44 h: **correctas**.
- **APS: incorrecta.** El código exigía el mínimo de 22 h de jornada parcial a las categorías C a F; la ley (art. 15) lo fija solo para **d), e) y f)**. Corregido.

## 4. Por régimen

### MREG-02 — Estatuto Docente
- **Funciones** (art. 5): docente, docente-directiva y técnico-pedagógica.
- **Modalidades según el empleador:**
  - municipalidad, corporación o SLEP: **titular** (concurso público o art. 28 bis) o **contrata**, con causal transitoria, experimental, optativa, especial o de reemplazo de titular, y período de vigencia (arts. 25 y 29);
  - particular subvencionado o DL 3.166: **indefinido**, **plazo fijo** (un año laboral docente) o **reemplazo**, con el docente reemplazado y la causa (arts. 78 y 79). Se agregó el tipo «contrato de reemplazo».
- **Reglas:** 44 h por empleador (arts. 68 y 80); docencia de aula proporcional (arts. 69 y 80).
- **Advertencia:** tope del 20% de contratados (art. 26).
- **Instrumentos** (art. 29): **decreto alcaldicio** para la municipalidad, formalizado según la normativa y no por firma electrónica; **contrato de trabajo** para corporaciones y el sector particular.
- **Contenido obligatorio del art. 29** reflejado en los campos: función, horas, jornada, nivel o modalidad de enseñanza, y calidad y vigencia.
- **Requisitos:** concurso público (titular) y proceso de selección transparente (contrata).
- Las horas de aula llegan a la Clase de Datos.

### MREG-03 — APS (Ley 19.378)
- Se aplica a municipalidades y corporaciones (art. 2). Categorías A–F (art. 5). Niveles 1–15 (art. 37).
- **Modalidades de la ley** (art. 14): indefinido (concurso), plazo fijo (con término; advertencia del 20%) y reemplazo (impedimento, enfermedad o ausencia autorizada; sin exceder la vigencia del reemplazado).
- Se desactivaron TITULAR, CONTRATA y SUPLENTE: no son términos de esta ley y ningún contrato los usaba.
- **Jornada:** 44 h; parcial con mínimo de 22 h solo para D, E y F (art. 15).
- **Requisitos de ingreso del art. 13:** ciudadanía, reclutamiento, salud compatible, requisitos de la categoría, no estar inhabilitado y no haber cesado por calificación deficiente.
- **Perfil APS:** ahora exige Fecha Efectiva (antes registraba la fecha de registro) y se versiona (antes la segunda versión fallaba por una restricción única). La versión anterior se cierra el día previo y la integración temporal de categoría y nivel queda probada.

### MREG-04 — Asistentes de la Educación
- La normativa la determina la **naturaleza jurídica del empleador**, no la pertenencia a Educación:
  - **SLEP → Ley 21.109** (perfil propio AEP; arts. 1 y 3; Ley 21.040 art. 47);
  - **municipal, corporación, particular subvencionado y DL 3.166 → Ley 19.464**, con el Código del Trabajo (art. 4).
- **Estamentos:**
  - Ley 19.464: profesional, paradocencia y servicios auxiliares (art. 2);
  - Ley 21.109: profesional, técnica, administrativa y auxiliar (art. 5).
- **Ley 21.109:**
  - plazo fijo de hasta un año escolar, indefinido y reemplazo (art. 22);
  - contenido obligatorio del contrato: funciones, establecimientos, horario, duración y remuneración (art. 23);
  - 44 h (art. 39).
- **Requisitos:** inhabilidades e idoneidad psicológica (19.464 art. 3; 21.109 art. 4).
- La situación de traspaso queda POR_DEFINIR.

### MREG-05 — Integración
- **Circuito:** Gestión de Personas → Clase de Movimiento → Monitor → Clase de Datos → Nómina, sin cambios en la separación entre el dato de origen, el evento y el dato aceptado.
- **Eventos nuevos:** los cambios de perfil generan eventos `CONTRACT_PROFILE`.
- **Anexos:**
  - los valores capturados (anterior → nuevo) se guardan en `AgreementEventValue`;
  - imputan `CTR.CENTRO_COSTO`, `CTR.POSICION` o `CTR.AREA` desde la Fecha Efectiva, con su origen;
  - el Historial Laboral muestra el anexo;
  - si la corrección cambia el motivo o los valores, se anula el anexo y se registra otro.

## 5. Defectos corregidos

| Defecto | Corrección |
|---|---|
| Mínimo de jornada parcial APS aplicado a la categoría C | Solo D, E y F (art. 15) |
| Catálogo APS con TITULAR, CONTRATA y SUPLENTE | Indefinido, plazo fijo y reemplazo (art. 14) |
| Perfil APS con `effectiveFrom = ahora` | Fecha Efectiva explícita, dentro del contrato y fuera de nóminas iniciadas |
| Perfil APS imposible de versionar | Unicidad por (contrato, versión) |
| Anexos sin control de empresa | Alcance por empleador en consulta y operación |
| Perfiles APS y docente sin control de empresa | Alcance por empleador |
| Respuesta de alta de anexo sin sus valores | Se devuelve el anexo completo |
| Captura de centro de costo, cargo y posición en anexos inexistente | Motor de motivos publicado y conectado a Anexos |

## 6. Pruebas

| Suite | Resultado |
|---|---|
| Unitarias API (incluye `regime-review.spec.ts`, 8 escenarios por régimen) | **891/891** |
| Unitarias web | **53/53** |
| Tipos API y web | Sin errores |
| **`test/mreg05.functional.mjs`** (nueva; CT, Docente, APS, Asistentes, borradores, anexos, Clase de Datos, seguridad e integridad) | **70/70**, también sobre la copia restaurada del respaldo previo al despliegue |
| `test/mreg01.functional.mjs` (expectativas actualizadas a 5 perfiles y a las exigencias verificadas) | **70/70** |
| Regresión: movimientos · ficha · rutas · cierre | **88 · 56 · 37 · 61** |

- Todas las suites corrieron en copias aisladas, con sesiones de contraseña + TOTP.
- `cierre-mov` ahora registra la nueva posición por la API; antes se insertaba a mano porque la captura no existía.
- **Interfaz real** (copia aislada, login con TOTP):
  - **Empleador municipal:** la Ley 21.109 aparece desactivada, Docente con «Contrata».
  - **Revisión:** detectó la falta de término y causal, la docencia de aula sobre 28,5 y la falta de función. Mostró los requisitos de selección y el decreto alcaldicio.
  - **Registro:** se guardó como incompleto, «Formalizar» quedó desactivado y el registro se retomó desde la lista con sus datos.
  - **Páginas:** «Regímenes contractuales» muestra 5 perfiles, la matriz de 4+1 columnas y 29 fuentes. «Motivos de eventos» rechaza al operador sin permiso de Utilidades.
- **No probado funcionalmente en esta fase:**
  - el cálculo de nómina CT y sus correcciones (no se modificó el motor; lo cubren las pruebas unitarias existentes);
  - la página de configuración de motivos con un usuario de Utilidades (probada por API).

## 7. Migraciones y despliegue

| Migración | Contenido |
|---|---|
| `20261224090000_mreg01_contratos_multirregimen` | Base (desplegada antes en esta sesión) |
| `20261225090000_mreg01b_parametrizacion_normativa` | Fuentes, modalidades, parámetros, requisitos, borradores, modalidades CT |
| `20261226090000_mreg02_estatuto_docente` | Docente + `CTR.HORAS_AULA` |
| `20261227090000_mreg03_atencion_primaria` | APS + unicidad del perfil + `CTR.CATEGORIA_FUNCIONARIA` y `CTR.NIVEL` |
| `20261228090000_mreg04_asistentes_educacion` | 19.464 y 21.109 |

Todas son aditivas. La única excepción es la desactivación de los tres tipos APS sin uso y el cambio del índice único del perfil APS (tabla vacía en `gpr`).

**Procedimiento:**
1. Respaldo verificado (restauración con los mismos conteos) en `C:\Respaldos_GPR\`, con SHA-256.
2. Migraciones validadas en una copia restaurada desde ese respaldo, con la suite completa ejecutada sobre ella.
3. Recuperación preparada: `dist` anterior + `REVERTIR_MREG02a05.sql` (y `REVERTIR_MREG01.sql`).

**Resultado oficial:**
- 122 migraciones;
- 5 perfiles y 29 fuentes;
- 0 borradores;
- los mismos 4 contratos y la misma huella de nóminas cerradas;
- 1 retenido y 8 observados, sin cambios;
- API reiniciada (PID 300).

**Commits:**

| Commit | Contenido |
|---|---|
| `8640965` | Nota del despliegue anterior |
| `efb016e` | MREG-01 consolidación |
| `90c6275` | MREG-02 |
| `8d1b2a9` | MREG-03 |
| `b827e15` | MREG-04 |
| `5a09f5a` | MREG-05 |

## 8. Requisitos jurídicos o institucionales pendientes

1. **Naturaleza jurídica de cada empleador oficial** (Empresas). Sin ella, los estatutos no determinan su normativa.
2. **Plantillas o matrices validadas:** decreto alcaldicio docente, contrato docente (corporación y particular), contrato APS y contratos de asistentes (19.464 y 21.109, art. 23).
3. **Instrumento de designación de los docentes de SLEP.**
4. **Requisitos de título y antecedentes profesionales** por función docente y por categoría APS (arts. 6 a 9 de la Ley 19.378): por verificar artículo por artículo.
5. **Dato de dotación** (docente y APS) para convertir en validación los topes del 20%.
6. **Ley 19.464:**
   - confirmar que la jornada y las modalidades del Código del Trabajo rigen también en el sector particular subvencionado y en el DL 3.166;
   - definir el régimen aplicable al personal traspasado a SLEP.
7. **Estructura remuneracional y motores de cálculo** de cada estatuto (fase de Nómina).
8. **Modo de firma de los contratos CT:** queda «por definir» en la configuración. El circuito de firma existente no se modificó.

## 9. Ajuste posterior — Honorarios en el asistente (2026-11-18)

- **Paso 1:** se titula «Tipo de vinculación o contratación» y tiene cinco alternativas:
  - Código del Trabajo;
  - Estatuto Docente;
  - APS;
  - **Asistentes de la Educación — Normativa especial**: una sola tarjeta que resuelve la Ley 19.464 o la 21.109 según la naturaleza del empleador, y pide elegir si no está informada;
  - **Honorarios — Prestación de servicios**: tarjeta de ancho completo, identificada como vinculación civil y no como régimen laboral.
- **Honorarios:**
  - se elige el tipo de prestador: persona natural, o persona jurídica, que se informa como no administrada porque GPR no tiene contratos de proveedores;
  - se busca por RUN o nombre (también personas sin relaciones) o se ingresa el RUN de un externo;
  - se muestran sus relaciones vigentes;
  - luego se deriva al **módulo Honorarios existente** (`/honorarios?nuevo=1&rut=…&legalEntityId=…&origen=contratacion`), con el empleador y el prestador preseleccionados;
  - el módulo ofrece «Volver al asistente de contratación» (`/contracts?asistente=1&vinculacion=HONORARIOS&…`), que reabre el asistente con la misma selección.
- **Permisos:** la tarjeta solo aparece con permisos de Honorarios y solo es seleccionable con `honorarios.contract.manage`. Los permisos de Contratos no habilitan Honorarios: la API responde 403.
- **Consulta consolidada «Vinculaciones»** (`/vinculaciones`, solo lectura):
  - muestra en secciones separadas los contratos laborales (`/contracts`) y las prestaciones de servicios (`/honorarios/contracts`);
  - filtra por persona, empleador, tipo de relación y vigencia;
  - cada sección exige el permiso de su módulo.
- **Implementación:** sin cambios de API ni migraciones.
- **Pruebas en una copia aislada, con la interfaz real y login con TOTP:**
  - las cinco alternativas;
  - el flujo del Código del Trabajo intacto;
  - la elección de la ley de Asistentes;
  - un trabajador con contrato vigente contratado a honorarios: se creó el borrador en el módulo; los contratos laborales quedaron idénticos, sin duplicar la persona y sin eventos de integración laboral;
  - un prestador externo, para el que el módulo ofrece crear la ficha única;
  - la persona jurídica, informada como no administrada;
  - el regreso al asistente con la selección conservada;
  - «Vinculaciones» y su filtro;
  - un operador sin permisos de Honorarios: no ve la tarjeta ni las prestaciones, y la API le responde 403;
  - el Estatuto Docente sigue bloqueado.
