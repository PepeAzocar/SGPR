# DOC-19070 — Cargos del Estatuto Docente (Ley 19.070) para la EMPRESA DEMO

**Fecha:** 16-11-2026 (ejecución 23:00 hora local)
**Lote:** `DOC-19070-ESTATUTO-DOCENTE`
**Resultado:** la carga se aplicó en la base `gpr`, sobre la empresa DEMO-GPR. Antes se ensayó en una copia aislada, que ya se eliminó.

## 1. Entorno DEMO

| Elemento | Valor |
|---|---|
| Base | `gpr`, PostgreSQL 18 local. Es la misma base donde se cargó con autorización la matriz DEMO de Salud (CAT-DEMO). |
| Empresa | `DEMO-GPR` «EMPRESA DEMOSTRACIÓN GPR» (ficticia), activa |
| ID interno exigido | `cmwfmv0ey00052cueypv6s0h9` |
| Otras empresas en `gpr` | `LE-001` Imaginadem SpA (`seed-legal-entity`), la empresa oficial; quedó intacta |
| Archivo fuente | `GPR_DEMO_Estatuto_Docente_19070_Cargos_y_Catalogos.xlsx` · SHA-256 `2c0422c6134552630cba2362c538cc891673be6d5765d0af403280102552e2a6` |
| Instantánea JSON del archivo | `apps/api/scripts/catalogos-demo/GPR_DEMO_Estatuto_Docente_19070.json` (incluye el SHA-256 del Excel) |

**Cómo se identifica la empresa.** El importador busca la empresa por código y exige además `--le-id` igual a su ID interno. Se probó con el ID de Imaginadem y la carga se abortó sin escribir nada.

**El maestro de cargos es global.** La tabla `Cargo` no tiene columna de empresa. Los 44 cargos se distinguen por su código `DEMO-XXXXX`, por la marca «DEMO · Ley 19.070» en la descripción y porque sus llaves y asociaciones apuntan solo a catálogos de DEMO-GPR (pruebas 9 y 10). Ocurre igual con los 37 cargos de Salud. Por esto, los usuarios de cualquier empresa verán estos cargos en el mantenedor de Cargos.

## 2. Respaldo y ensayo

1. **Respaldo previo:** `C:\Users\admin\Desktop\GPR_RESPALDOS_B0_20261020\gpr_pre_doc19070_20261116_225834_pg18.backup` (1,79 MB). SHA-256 `2a09aa8b6b0c33493e0ce4e045f938dd9f5ee99665c62e94f8dd4b3c6e8ed5ab`, guardado en el `.sha256` adjunto. Su índice lista 352 tablas.
2. **Respaldo verificado:** lo restauré en `gpr_tmp_doc19070`. La huella de las 352 tablas, con conteo y md5 por tabla, es idéntica a la de `gpr`.
3. **Ensayo completo en la copia aislada:**

   | Prueba | Resultado |
   |---|---|
   | Empresa con ID equivocado | Abortada sin escribir |
   | Simulación (ROLLBACK) | Correcta |
   | Carga | 27/27 verificaciones OK |
   | Reimportación | Sin altas nuevas, 27/27 OK |
   | Conflicto de denominación (`DEMO-PROBID` renombrado en la copia) | Rechazo y reversión total; huella idéntica |
   | Cargo con una llave distinta (`DEMO-DOMAT` con otra familia) | Reversión total; sin escrituras en la bitácora |

   Después borré la copia.
4. **Antes de aplicar en `gpr`:** volví a comparar `gpr` con el respaldo y la única diferencia estaba en `IntegrationEvent`. El proceso programado del API reprograma cada minuto un evento retenido de conciliación y solo cambia `updatedAt` y `nextAttemptAt`. La huella excluye únicamente esas dos columnas de esa tabla. Con eso, el respaldo y `gpr` coinciden en las 352 tablas.
5. **En `gpr`:** simulación, ejecución 1 y ejecución 2 (reimportación). Cada ejecución terminó con 27/27 OK.

## 3. Recuento por hoja (ejecución 1 en `gpr`)

| Hoja | Esperados | Insertados | Reutilizados | Actualizados | Rechazados |
|---|---:|---:|---:|---:|---:|
| Familia ocupacional | 14 | 14 | 0 | 0 | 0 |
| Clasificación cargo | 4 | 4 | 0 | 0 | 0 |
| Nivel responsabilidad | 6 | 0 | **6** | 0 | 0 |
| Categoría profesional | 8 | 8 | 0 | 0 | 0 |
| Requisitos formación | 12 | 12 | 0 | 0 | 0 |
| Competencias catálogo | 117 | 113 | **4** | 0 | 0 |
| Perfil competencias | 44 | 44 | 0 | 0 | 0 |
| **Catálogos (total)** | **205** | **195** | **10** | **0** | **0** |
| Cargos 19070 | 44 | 44 | 0 | 0 | 0 |
| Vínculos cargos (5 llaves por cargo) | 44 | 44 cargos (220 llaves) | — | 0 | 0 |
| Perfil competencia | 431 | 431 | — | — | 0 |
| Cargo–competencia (`CargoCatalogItem`) | 431 | 431 | — | — | 0 |
| Cargo formación (`CargoCatalogItem`) | 92 | 92 | — | — | 0 |

**Reimportación (ejecución 2):** 0 insertados, 205 catálogos reutilizados, 44 cargos omitidos por estar ya cargados y 0 asociaciones nuevas. Siguen siendo exactamente 523 asociaciones (431 + 92).

### Valores reutilizados de la matriz DEMO de Salud

No se actualizó ninguno.

| Catálogo | Códigos | Diferencia con el Excel | Tratamiento |
|---|---|---|---|
| Nivel de responsabilidad | `DEMO-DIREST`, `DEMO-JEFCOR`, `DEMO-PROAUT`, `DEMO-TECEJE`, `DEMO-ADMRES`, `DEMO-APORES` | Misma denominación (R1–R6); el Excel trae otra descripción | Se conserva la definición de Salud, como indica el LEEME («NO modificar definiciones existentes»). La descripción propuesta queda en la traza bajo `diferenciasConservadas`. |
| Competencias | `DEMO-PROBID`, `DEMO-COMEFE`, `DEMO-RESCON`, `DEMO-TRAINT` | Ninguna | Reutilizados tal cual |

**Avisos del archivo.** En la hoja «Perfil competencia», `DEMO-RESCON` y `DEMO-TRAINT` aparecen con mayúscula inicial, mientras el catálogo los tiene en minúscula. La relación se carga por código y se conserva la denominación del catálogo. El aviso queda registrado en `avisosArchivo` de la traza.

## 4. Cómo quedó cada cargo

| Campo | Contenido |
|---|---|
| Código y denominación | Los del Excel, sin abreviar |
| Descripción | Texto íntegro de «Descripción general de labores», seguido de `[DEMO · Ley 19.070 (DFL 1/1996) · Función: … · Aplicabilidad: …]`. En los 14 condicionados la marca agrega: «requiere validación expresa de función efectiva, título, habilitación, empleador y acto administrativo; no habilita por sí sola contratación, encuadre estatutario, asignaciones ni nombramientos». Largo máximo: 412 de 500. |
| Requisitos de formación (texto) | «Habilitación y formación específica», íntegra. No se reemplazó por la formación genérica, de modo que se conservan las exigencias y excepciones del art. 24. |
| Competencias (texto) | Técnicas/distintivas, transversales y fundamento normativo |
| Llaves | Familia, clasificación, responsabilidad, categoría y perfil, todos de DEMO |
| Asociaciones estructuradas | Competencias del perfil y requisitos de formación (principal y complementarios) |
| Vigencia y estado | 01/01/2026 – 31/12/9999, Activo |
| Perfil (`attributes.cargoReferencia`) | Régimen referencial, función estatutaria, aplicabilidad, habilitación, fundamento, URL de la fuente, observación de importación, papel de cada requisito (Principal/Complementaria) y la advertencia de que las categorías internas no son tramos de Carrera Docente ni categorías A–F de la Ley 19.378 |

La columna H de las hojas de catálogo (fuente/criterio) no se guardó, como indica el LEEME.

### Los 44 cargos y sus vínculos

| # | Código | Denominación | Función | Aplicabilidad | Familia | Clasif. | Resp. | Categoría | Perfil | Comp. | Formación (P = principal) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | DEMO-DIRES | Director/a de establecimiento | Directiva | Directa | DEMO-DIRESC | DEMO-FUNDOC | DEMO-DIREST | DEMO-DIRECT | DEMO-PDIRES | 11 | DEMO-TIDOHA (P), DEMO-DILIPE |
| 2 | DEMO-SUBDI | Subdirector/a de establecimiento | Directiva | Directa | DEMO-DIRESC | DEMO-FUNDOC | DEMO-JEFCOR | DEMO-DIRECT | DEMO-PSUBDI | 10 | DEMO-TIDOHA (P), DEMO-DILIPE |
| 3 | DEMO-INSPE | Inspector/a general docente | Directiva | Directa | DEMO-DIRESC | DEMO-FUNDOC | DEMO-JEFCOR | DEMO-DIRECT | DEMO-PINSPE | 10 | DEMO-TIDOHA (P), DEMO-DILIPE |
| 4 | DEMO-JEFUT | Jefe/a de Unidad Técnico-Pedagógica | Técnico-pedagógica | Directa | DEMO-GESTEC | DEMO-FUNTEC | DEMO-JEFCOR | DEMO-TECNIC | DEMO-PJEFUT | 10 | DEMO-TIDOHA (P), DEMO-PERTEC |
| 5 | DEMO-COACA | Coordinador/a académico/a docente | Técnico-pedagógica | **Condicionada** | DEMO-GESTEC | DEMO-FUNTEC | DEMO-JEFCOR | DEMO-TECNIC | DEMO-PCOACA | 9 | DEMO-TIDOHA (P), DEMO-PERTEC |
| 6 | DEMO-COCUR | Curriculista docente | Técnico-pedagógica | Directa | DEMO-GESTEC | DEMO-FUNTEC | DEMO-PROAUT | DEMO-TECNIC | DEMO-PCOCUR | 9 | DEMO-TIDOHA (P), DEMO-PERTEC |
| 7 | DEMO-EVAPE | Evaluador/a pedagógico/a docente | Técnico-pedagógica | Directa | DEMO-GESTEC | DEMO-FUNTEC | DEMO-PROAUT | DEMO-TECNIC | DEMO-PEVAPE | 10 | DEMO-TIDOHA (P), DEMO-PERTEC |
| 8 | DEMO-ORIED | Orientador/a educacional docente | Técnico-pedagógica | Directa | DEMO-ORICON | DEMO-FUNTEC | DEMO-PROAUT | DEMO-TECNIC | DEMO-PORIED | 9 | DEMO-TIDOHA (P), DEMO-PERTEC |
| 9 | DEMO-COCIN | Coordinador/a ciclo inicial docente | Técnico-pedagógica | **Condicionada** | DEMO-COCINI | DEMO-FUNTEC | DEMO-JEFCOR | DEMO-TECNIC | DEMO-PCOCIN | 10 | DEMO-TIDOHA (P), DEMO-PERTEC |
| 10 | DEMO-COPRI | Coordinador/a primer ciclo básico docente | Técnico-pedagógica | **Condicionada** | DEMO-COCINI | DEMO-FUNTEC | DEMO-JEFCOR | DEMO-TECNIC | DEMO-PCOPRI | 10 | DEMO-TIDOHA (P), DEMO-PERTEC |
| 11 | DEMO-COSEG | Coordinador/a segundo ciclo básico docente | Técnico-pedagógica | **Condicionada** | DEMO-COCINI | DEMO-FUNTEC | DEMO-JEFCOR | DEMO-TECNIC | DEMO-PCOSEG | 9 | DEMO-TIDOHA (P), DEMO-PERTEC |
| 12 | DEMO-COMED | Coordinador/a enseñanza media docente | Técnico-pedagógica | **Condicionada** | DEMO-COCINI | DEMO-FUNTEC | DEMO-JEFCOR | DEMO-TECNIC | DEMO-PCOMED | 10 | DEMO-TIDOHA (P), DEMO-PERTEC |
| 13 | DEMO-COTPR | Coordinador/a área técnico-profesional docente | Técnico-pedagógica | **Condicionada** | DEMO-EDUTEC | DEMO-FUNTEC | DEMO-JEFCOR | DEMO-TECNIC | DEMO-PCOTPR | 10 | DEMO-TIDOHA (P), DEMO-PERTEC |
| 14 | DEMO-COPIE | Coordinador/a PIE docente | Técnico-pedagógica | **Condicionada** | DEMO-EDDIIN | DEMO-FUNTEC | DEMO-JEFCOR | DEMO-TECNIC | DEMO-PCOPIE | 10 | DEMO-TIDOHA (P), DEMO-PERTEC |
| 15 | DEMO-CODIF | Coordinador/a educación diferencial docente | Técnico-pedagógica | **Condicionada** | DEMO-EDDIIN | DEMO-FUNTEC | DEMO-JEFCOR | DEMO-TECNIC | DEMO-PCODIF | 9 | DEMO-TIDOHA (P), DEMO-PERTEC |
| 16 | DEMO-COPAR | Coordinador/a educación parvularia docente | Técnico-pedagógica | **Condicionada** | DEMO-EDUPAR | DEMO-FUNTEC | DEMO-JEFCOR | DEMO-TECNIC | DEMO-PCOPAR | 10 | DEMO-TIDOHA (P), DEMO-PERTEC |
| 17 | DEMO-COFOR | Coordinador/a desarrollo profesional docente | Técnico-pedagógica | Directa | DEMO-FORDOC | DEMO-FUNTEC | DEMO-JEFCOR | DEMO-TECNIC | DEMO-PCOFOR | 10 | DEMO-TIDOHA (P), DEMO-PERTEC |
| 18 | DEMO-ENCON | Encargado/a convivencia escolar docente | Técnico-pedagógica | **Condicionada** | DEMO-ORICON | DEMO-FUNTEC | DEMO-JEFCOR | DEMO-TECNIC | DEMO-PENCON | 9 | DEMO-TIDOHA (P), DEMO-PERTEC |
| 19 | DEMO-COSEP | Coordinador/a SEP docente | Técnico-pedagógica | **Condicionada** | DEMO-GESTEC | DEMO-FUNTEC | DEMO-JEFCOR | DEMO-TECNIC | DEMO-PCOSEP | 10 | DEMO-TIDOHA (P), DEMO-PERTEC |
| 20 | DEMO-PRURA | Profesor/a encargado/a escuela rural | Directiva | Directa | DEMO-DIRESC | DEMO-FUNDOC | DEMO-JEFCOR | DEMO-DIRECT | DEMO-PPRURA | 10 | DEMO-TIDOHA (P), DEMO-DILIPE, DEMO-FOMURU |
| 21 | DEMO-EDPAR | Educador/a de párvulos | Docencia de aula | Directa | DEMO-EDUPAR | DEMO-DOCAUL | DEMO-PROAUT | DEMO-PARVUL | DEMO-PEDPAR | 10 | DEMO-TIDOHA (P), DEMO-TIEDPA |
| 22 | DEMO-DGBAS | Profesor/a educación general básica | Docencia de aula | Directa | DEMO-EDGEBA | DEMO-DOCAUL | DEMO-PROAUT | DEMO-BASICA | DEMO-PDGBAS | 10 | DEMO-TIDOHA (P), DEMO-TIPREB |
| 23 | DEMO-DOLEN | Docente de Lenguaje y Comunicación | Docencia de aula | Directa | DEMO-EDMEHC | DEMO-DOCAUL | DEMO-PROAUT | DEMO-MEDHCX | DEMO-PDOLEN | 10 | DEMO-TIDOHA (P), DEMO-TIDOEM |
| 24 | DEMO-DOMAT | Docente de Matemática | Docencia de aula | Directa | DEMO-EDMEHC | DEMO-DOCAUL | DEMO-PROAUT | DEMO-MEDHCX | DEMO-PDOMAT | 10 | DEMO-TIDOHA (P), DEMO-TIDOEM |
| 25 | DEMO-DOHIS | Docente de Historia y Ciencias Sociales | Docencia de aula | Directa | DEMO-EDMEHC | DEMO-DOCAUL | DEMO-PROAUT | DEMO-MEDHCX | DEMO-PDOHIS | 10 | DEMO-TIDOHA (P), DEMO-TIDOEM |
| 26 | DEMO-DOCNA | Docente de Ciencias Naturales | Docencia de aula | Directa | DEMO-EDGEBA | DEMO-DOCAUL | DEMO-PROAUT | DEMO-BASICA | DEMO-PDOCNA | 10 | DEMO-TIDOHA (P), DEMO-TIPREB |
| 27 | DEMO-DOBIO | Docente de Biología | Docencia de aula | Directa | DEMO-EDMEHC | DEMO-DOCAUL | DEMO-PROAUT | DEMO-MEDHCX | DEMO-PDOBIO | 10 | DEMO-TIDOHA (P), DEMO-TIDOEM |
| 28 | DEMO-DOFIS | Docente de Física | Docencia de aula | Directa | DEMO-EDMEHC | DEMO-DOCAUL | DEMO-PROAUT | DEMO-MEDHCX | DEMO-PDOFIS | 10 | DEMO-TIDOHA (P), DEMO-TIDOEM |
| 29 | DEMO-DOQUI | Docente de Química | Docencia de aula | Directa | DEMO-EDMEHC | DEMO-DOCAUL | DEMO-PROAUT | DEMO-MEDHCX | DEMO-PDOQUI | 10 | DEMO-TIDOHA (P), DEMO-TIDOEM |
| 30 | DEMO-DOING | Docente de Inglés | Docencia de aula | Directa | DEMO-EDMEHC | DEMO-DOCAUL | DEMO-PROAUT | DEMO-MEDHCX | DEMO-PDOING | 10 | DEMO-TIDOHA (P), DEMO-TIDOEM |
| 31 | DEMO-DOEFI | Docente de Educación Física y Salud | Docencia de aula | Directa | DEMO-EDMEHC | DEMO-DOCAUL | DEMO-PROAUT | DEMO-MEDHCX | DEMO-PDOEFI | 9 | DEMO-TIDOHA (P), DEMO-TIDOEM |
| 32 | DEMO-DOMUS | Docente de Música | Docencia de aula | Directa | DEMO-EDMEHC | DEMO-DOCAUL | DEMO-PROAUT | DEMO-MEDHCX | DEMO-PDOMUS | 10 | DEMO-TIDOHA (P), DEMO-TIDOEM |
| 33 | DEMO-DOART | Docente de Artes Visuales | Docencia de aula | Directa | DEMO-EDMEHC | DEMO-DOCAUL | DEMO-PROAUT | DEMO-MEDHCX | DEMO-PDOART | 9 | DEMO-TIDOHA (P), DEMO-TIDOEM |
| 34 | DEMO-DOTEC | Docente de Tecnología | Docencia de aula | Directa | DEMO-EDMEHC | DEMO-DOCAUL | DEMO-PROAUT | DEMO-MEDHCX | DEMO-PDOTEC | 10 | DEMO-TIDOHA (P), DEMO-TIDOEM |
| 35 | DEMO-DOFIL | Docente de Filosofía | Docencia de aula | Directa | DEMO-EDMEHC | DEMO-DOCAUL | DEMO-PROAUT | DEMO-MEDHCX | DEMO-PDOFIL | 10 | DEMO-TIDOHA (P), DEMO-TIDOEM |
| 36 | DEMO-DOCIU | Docente de Educación Ciudadana | Docencia de aula | Directa | DEMO-EDMEHC | DEMO-DOCAUL | DEMO-PROAUT | DEMO-MEDHCX | DEMO-PDOCIU | 10 | DEMO-TIDOHA (P), DEMO-TIDOEM |
| 37 | DEMO-DOREL | Docente de Religión | Docencia de aula | Directa | DEMO-EDMEHC | DEMO-DOCAUL | DEMO-PROAUT | DEMO-MEDHCX | DEMO-PDOREL | 10 | DEMO-TIDOHA (P), DEMO-TIDOEM, DEMO-CEENRE |
| 38 | DEMO-DODIF | Educador/a diferencial | Docencia de aula | Directa | DEMO-EDDIIN | DEMO-DOMOES | DEMO-PROAUT | DEMO-DIFERE | DEMO-PDODIF | 10 | DEMO-TIDOHA (P), DEMO-TIDOED |
| 39 | DEMO-DOTPR | Docente de especialidad técnico-profesional | Docencia de aula | Directa | DEMO-EDUTEC | DEMO-DOMOES | DEMO-PROAUT | DEMO-MEDTPX | DEMO-PDOTPR | 10 | DEMO-TIDOHA (P), DEMO-HADOTE |
| 40 | DEMO-DOTAL | Docente de talleres técnico-profesionales | Docencia de aula | **Condicionada** | DEMO-EDUTEC | DEMO-DOMOES | DEMO-PROAUT | DEMO-MEDTPX | DEMO-PDOTAL | 10 | DEMO-TIDOHA (P), DEMO-HADOTE |
| 41 | DEMO-DOADU | Docente educación de jóvenes y adultos | Docencia de aula | Directa | DEMO-EDPEJA | DEMO-DOMOES | DEMO-PROAUT | DEMO-ADULTO | DEMO-PDOADU | 9 | DEMO-TIDOHA (P), DEMO-FOEDAD |
| 42 | DEMO-DOMUL | Docente escuela rural multigrado | Docencia de aula | Directa | DEMO-EDRUMU | DEMO-DOMOES | DEMO-PROAUT | DEMO-BASICA | DEMO-PDOMUL | 10 | DEMO-TIDOHA (P), DEMO-TIPREB, DEMO-FOMURU |
| 43 | DEMO-DOREF | Docente apoyo pedagógico y reforzamiento | Docencia de aula | **Condicionada** | DEMO-APOREF | DEMO-DOCAUL | DEMO-PROAUT | DEMO-BASICA | DEMO-PDOREF | 10 | DEMO-TIDOHA (P), DEMO-TIPREB |
| 44 | DEMO-DOINT | Docente educación intercultural bilingüe | Docencia de aula | **Condicionada** | DEMO-EDUINT | DEMO-DOMOES | DEMO-PROAUT | DEMO-BASICA | DEMO-PDOINT | 9 | DEMO-TIDOHA (P), DEMO-TIPREB, DEMO-FOEDIN |


**Cargos condicionados (14):** COACA, COCIN, COPRI, COSEG, COMED, COTPR, COPIE, CODIF, COPAR, ENCON, COSEP, DOTAL, DOREF y DOINT, todos con prefijo `DEMO-`. Las reglas de régimen de contratos y nómina (`contracts/regime-rules.ts`, `teacher-profiles.ts`) no leen el cargo. Por eso crear estos cargos no encuadra a ninguna persona en la Ley 19.070, ni asigna tramos, BRP, horas o remuneraciones.

## 5. Mantenedores y desplegables (extensión mínima de la interfaz)

El backend ya tenía los 7 catálogos con su mantenedor, sus desplegables y la importación oficial. Lo que faltaba era usar el perfil en el cargo. Hice dos cambios en el frontend, sin migración ni cambios en el API:

- **Formulario de Cargo** (`MasterData.tsx` y `OrgMaintainer.tsx`): al elegir un «Perfil de competencias», sus competencias se agregan a «Competencias (catálogo)». Solo se suman, no se quita ninguna de las ya marcadas, y el usuario puede editar la selección. El formulario indica cuántas competencias aporta el perfil. Al guardar se aplica la validación habitual del servicio de Cargos.
- **Catálogos de posiciones → Perfiles de competencias** (`PositionCatalogsPage.tsx`): se agregaron las columnas «Competencias del perfil» (cantidad y códigos) y «Cargo · aplicabilidad».
- **Pruebas nuevas:** 5, en `OrgMaintainer.fills.test.ts`.

## 6. Pruebas ejecutadas

| N.º | Prueba | Copia (ej. 1 / ej. 2) | `gpr` (ej. 1 / ej. 2) |
|---|---|---|---|
| 1 | Conteo por maestro: 14 / 4 / 6 / 8 / 12 / 117 / 44 | OK / OK | OK / OK |
| 1b | Los 10 reutilizados, sin duplicar | OK | OK |
| 2–4 | 205 catálogos en DEMO (ID interno), Activo, vigencia 2026-01-01 → 9999-12-31 comparada en SQL, sin desfase horario | OK | OK |
| 5 | Códigos únicos por catálogo y conformes (largo máximo 11) | OK | OK |
| 6 / 6b | Textos íntegros, con tildes y ñ, en los 195 insertados; definiciones de Salud conservadas | OK | OK |
| 7 / 7b | 431 relaciones perfil–competencia exactas y válidas; referencia al cargo en los 44 perfiles | OK | OK |
| 8 / 8b / 8c | 44 cargos Activos con código DEMO- y 5 letras, vigencia completa, textos idénticos al Excel | OK | OK |
| 9 | 220 llaves exactas, todas de DEMO | OK | OK |
| 10 | 431 cargo–competencia + 92 cargo–formación, exactas, sin duplicados ni vínculos a otras empresas | OK | OK |
| 11 / 11b | Separación 30 Directa / 14 Condicionada; ningún cargo de «Fuera de alcance» dado de alta | OK | OK |
| 12 / 12b | Desplegables de los 7 catálogos (`status=ACTIVE`); cargo localizable por código y por nombre | OK | OK |
| 12c | Bitácora: 195 altas de catálogo, 44 altas de cargo, 44 modificaciones de asociaciones y 7 importaciones | OK | OK |
| 13 | Huella de las 352 tablas sin cambios fuera del alcance (Salud, Imaginadem, contratos, nómina, LRE, roles, permisos, usuarios) | OK | OK |
| — | Negativas: ID de empresa equivocado, conflicto de denominación, conflicto de llave | Abortan o revierten | — |
| — | Regresión API (vitest) | — | 819/819 |
| — | Pruebas web (vitest) | — | 12/12, 5 nuevas |
| — | Tipos del frontend (`tsc -b`) | — | Sin errores |

La prueba 12 equivale en SQL a las consultas de lista y búsqueda. Además comprobé que el servidor de desarrollo (`localhost:5173`) carga los módulos modificados y que el campo Perfil trae la nueva regla. **No revisé las pantallas con sesión iniciada:** la aplicación exige contraseña y segundo factor, y no los ingresé.

## 7. Seguridad

- **Cómo se cargó:** la carga fue directa a la base, en una sola transacción y con triggers, CHECK y bitácora activos. El autor quedó registrado como `DOC-19070 carga masiva local (operación autorizada por el responsable GPR)`. Se usó esta vía porque el permiso de importación oficial `masterdata.positions.import` no está asignado a nadie. No se otorgaron permisos ni roles, ni se tocaron usuarios, sesiones, MFA o guardas.
- **Qué no se modificó:** contratos, calidad titular/contratado, nombramientos, cargas horarias, tramos, bienios, BRP, asignaciones, remuneraciones, pagos ni LRE/PREVIRED.
- **Sin servicios externos:** no se usaron APIs externas ni claves de terceros.

## 8. Compromisos normativos pendientes (validación humana)

1. **Cargos condicionados:** antes de vincular personas a cualquiera de los 14, hay que validar función efectiva, título y habilitación, empleador y acto administrativo.
2. **Requisitos del art. 24:** se registran como texto y como requisito asociado, no como validación automática por nombre del puesto. Las excepciones deben revisarse caso a caso.
3. **Régimen del sostenedor:** verificar el régimen del sostenedor y las disposiciones de traspaso a SLEP (Ley 21.040). No hay encuadre retroactivo.
4. **Profesor/a jefe de curso:** no se creó como cargo. Corresponde a una responsabilidad adicional del docente.
5. **Cargos excluidos:** los 14 de la hoja «Fuera de alcance» no se cargaron, entre ellos Inspector/a de patio, Psicólogo/a PIE, asistentes, auxiliares, Jefe/a DAEM y Profesor/a jefe. Corresponden a otro estatuto o requieren una revisión especial.

## 9. Problemas no resueltos

1. **Revisión en pantalla:** falta hacerla con sesión iniciada (contraseña y MFA, a cargo del usuario).
2. **Perfil ↔ competencia no es una tabla:** se guarda en `attributes.competencias`. Se puede ver y usar desde el cargo, pero no editar desde el mantenedor de perfiles. Si se necesita editarla, hay que crear una tabla relacional, lo que requiere migración y autorización.
3. **Papel de cada requisito:** `CargoCatalogItem` no tiene columna de papel, así que Principal/Complementaria se guarda en el perfil (`cargoReferencia.formacion`) y no en el vínculo del cargo.
4. **Cargo sin empresa:** el maestro de Cargos es global. Separarlo por empresa sería un cambio de modelo.
5. **Diferencias de definición:** las descripciones de los 6 niveles R1–R6 que trae el Excel difieren de las de Salud. Se mantuvieron las de Salud; si se prefiere otra redacción, debe decidirse por separado.
6. **Confirmado en git:** commit «feat(gpr): carga masiva cargos Codigo del Trabajo y catalogos DEMO» (rama fase13-base, sin push; SHA en `git log`).

## 10. Archivos

- **Scripts:** `apps/api/scripts/catalogos-demo/carga-cargos-docentes-19070.mjs` (importador) y `verifica-cargos-docentes-19070.mjs` (verificador y huella)
- **Evidencia:** `apps/api/scripts/catalogos-demo/evidencia/*doc19070*` (huellas, trazas de copia y de `gpr`, verificaciones y conflictos)
- **Frontend:** `apps/web/src/components/OrgMaintainer.tsx`, `MasterData.tsx`, `pages/PositionCatalogsPage.tsx` y `components/OrgMaintainer.fills.test.ts`
