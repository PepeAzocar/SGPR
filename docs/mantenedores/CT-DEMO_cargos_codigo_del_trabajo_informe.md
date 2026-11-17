# CT-DEMO — Cargos y catálogos del Código del Trabajo para la EMPRESA DEMO

**Fecha:** 16-11-2026 (ejecución 23:24 hora local)
**Lote:** `CT-DEMO-CODIGO-DEL-TRABAJO`

**Estado:**

| Fase | Resultado |
|---|---|
| Preparado | Sí |
| Probado | Sí, en copias aisladas, ya eliminadas |
| Importado | Sí, en la base `gpr`, empresa DEMO-GPR: 98 cargos y 332 filas de catálogo |
| Pendiente | Ninguno por resolver: los 5 cargos con denominación coincidente y sus 5 perfiles quedaron DESCARTADOS por decisión del responsable (sección 4) |

## 1. Entorno afectado y fuentes

| Elemento | Valor |
|---|---|
| Base | `gpr`, PostgreSQL 18 local. Es la misma base donde se cargaron con autorización las matrices DEMO de Salud (CAT-DEMO) y Docentes (DOC-19070). |
| Empresa | `DEMO-GPR` «EMPRESA DEMOSTRACIÓN GPR» (ficticia), activa |
| ID interno exigido | `cmwfmv0ey00052cueypv6s0h9` |
| Empresa oficial | `LE-001` Imaginadem SpA; sin cambios |
| Excel | `GPR_DEMO_Codigo_del_Trabajo_Cargos_y_Catalogos.xlsx` · SHA-256 `53bb85d1a973b9fea4681a6fd451235fbc451d283aa3f9d1472a21b325031f03` |
| Copia «(1)» del Excel | Idéntica byte a byte (mismo SHA-256) |
| Instrucciones | `Prompt_Claude_Codigo_Trabajo_DEMO.txt` · SHA-256 `3249996cc60133127a140b95edc45018d1dc3b0e8436eb2947c232889d76b33c`, más las hojas LEEME y «Normativa y reglas» del Excel |

**Cómo se identifica la empresa.** El importador busca la empresa por código y exige además `--le-id` igual a su ID interno. Se probó con el ID de Imaginadem y la carga se abortó.

**El maestro de Cargos es global** (no tiene columna de empresa). Los cargos se distinguen por el código `DEMO-XXXXX`, por la marca «DEMO · Código del Trabajo (propuesto)» en la descripción y porque sus llaves y asociaciones apuntan solo a catálogos de DEMO-GPR.

## 2. Respaldo, ensayo y reversión

1. **Respaldo:** `C:\Users\admin\Desktop\GPR_RESPALDOS_B0_20261020\gpr_pre_ctdemo_20261116_232244_pg18.backup` (1,87 MB). SHA-256 `af64d4c2ff40966352d77cfab407009dbdf746dfab6bc24848967a57f5a33a97`, en el `.sha256` adjunto. Su índice lista 352 tablas.
2. **Respaldo verificado:** lo restauré en `gpr_tmp_ctdemo` y su huella de las 352 tablas es idéntica a la de `gpr`. Justo antes de aplicar repetí la comparación y `gpr` no había cambiado.
3. **Ensayos en copias aisladas:**

   | Prueba | Resultado |
   |---|---|
   | Empresa con ID equivocado | Abortada |
   | Simulación | ROLLBACK correcto |
   | Carga | 26/26 OK |
   | Reimportación | Sin altas, 26/26 OK |
   | Conflicto de denominación (`DEMO-GESDOC` renombrado en la copia 2) | Se detuvo solo ese registro y se conservó el original. Sus 15 perfiles dependientes y sus 15 cargos quedaron pendientes; el resto se cargó. |
   | Cargo existente con una llave distinta (`DEMO-GEREG`) | Quedó PARCIAL y no se sobrescribió |

   Borré todas las copias de ensayo (`gpr_tmp_ctdemo`, `gpr_tmp_ctdemo2`, `gpr_tmp_ctfunc`, `gpr_tmp_ctpre`, `gpr_tmp_ctb0`).
4. **Reversión:** cada ejecución es una sola transacción, y un error revierte todo (probado). Si hubiera que deshacer la carga en `gpr`, el respaldo del punto 1 está verificado.

## 3. Resultado por entidad (ejecución 1 en `gpr`)

| Entidad | Esperados | Insertados | Reutilizados | Omitidos por duplicidad | Rechazados | Pendientes |
|---|---:|---:|---:|---:|---:|---:|
| Familia ocupacional | 22 | 21 | 1 | 0 | 0 | 0 |
| Clasificación cargo | 7 | 7 | 0 | 0 | 0 | 0 |
| Nivel responsabilidad | 6 | 0 | 6 | 0 | 0 | 0 |
| Categoría profesional | 7 | 7 | 0 | 0 | 0 | 0 |
| Requisitos formación | 24 | 24 | 0 | 0 | 0 | 0 |
| Competencias catálogo | 168 | 141 | 27 | 0 | 0 | 0 |
| Perfil competencias | 103 | 98 | 0 | 0 | 0 | **5** |
| **Catálogos (total)** | **337** | **298** | **34** | **0** | **0** | **5** |
| Cargos CT | 103 | 98 | 0 | 0 | 0 | **5** |
| Vínculos cargos (5 llaves) | 103 | 98 (490 llaves) | — | 0 | 0 | 5 |
| Perfil competencia | 927 | 882 | — | 0 | 0 | 45 |
| Cargo–competencia (estructurada) | 927 | 882 | — | 0 | 0 | 45 |
| Cargo formación | 106 | 101 | — | 0 | 0 | 5 |
| Verificación régimen (metadato del perfil) | 103 | 98 | — | — | 0 | 5 |

**Áreas de los 98 cargos importados:** 83 de Administración y 15 condicionales (11 de Educación y 4 de Salud). Los 5 pendientes son 2 de Administración y 3 de Salud.

**Reimportación (ejecución 2):** 0 insertados, 332 catálogos reutilizados, 98 cargos omitidos por estar ya cargados y 0 asociaciones nuevas. Siguen los mismos 5 pendientes y las mismas 983 asociaciones (882 + 101).

### Los 34 reutilizados (REUTILIZAR_SIN_SOBRESCRIBIR)

Los 34 existían en DEMO y ninguno se modificó: ni descripción, ni estado, ni vigencia, ni denominación. Los 303 marcados CREAR no existían y se crearon, salvo los 5 perfiles pendientes.

| Catálogo | Código | Origen | Diferencia con el Excel (se conserva lo existente) |
|---|---|---|---|
| Familias ocupacionales | DEMO-MANINF | Salud (CAT-DEMO) | Ninguna |
| Niveles de responsabilidad | DEMO-DIREST | Salud (CAT-DEMO) | Ninguna |
| Niveles de responsabilidad | DEMO-JEFCOR | Salud (CAT-DEMO) | Ninguna |
| Niveles de responsabilidad | DEMO-PROAUT | Salud (CAT-DEMO) | Ninguna |
| Niveles de responsabilidad | DEMO-TECEJE | Salud (CAT-DEMO) | Ninguna |
| Niveles de responsabilidad | DEMO-ADMRES | Salud (CAT-DEMO) | Ninguna |
| Niveles de responsabilidad | DEMO-APORES | Salud (CAT-DEMO) | Ninguna |
| Competencias | DEMO-ATETEL | Salud (CAT-DEMO) | Solo mayúsculas: «atención telefónica» (BD) / «Atención telefónica» (Excel) |
| Competencias | DEMO-BIOSEG | Salud (CAT-DEMO) | Ninguna |
| Competencias | DEMO-COMEFE | Salud (CAT-DEMO) | Ninguna |
| Competencias | DEMO-CONFID | Salud (CAT-DEMO) | Ninguna |
| Competencias | DEMO-CONTAC | Salud (CAT-DEMO) | Solo mayúsculas: «control de accesos» (BD) / «Control de accesos» (Excel) |
| Competencias | DEMO-CONVEN | Salud (CAT-DEMO) | Solo mayúsculas: «control de vencimientos» (BD) / «Control de vencimientos» (Excel) |
| Competencias | DEMO-CONINT | Salud (CAT-DEMO) | Solo mayúsculas: «control interno» (BD) / «Control interno» (Excel) |
| Competencias | DEMO-CONESC | Docentes (DOC-19070) | Ninguna |
| Competencias | DEMO-GESINV | Salud (CAT-DEMO) | Solo mayúsculas: «gestión de inventarios» (BD) / «Gestión de inventarios» (Excel) |
| Competencias | DEMO-GESRED | Salud (CAT-DEMO) | Solo mayúsculas: «gestión de redes» (BD) / «Gestión de redes» (Excel) |
| Competencias | DEMO-GESDOC | Salud (CAT-DEMO) | Ninguna |
| Competencias | DEMO-LIMDES | Salud (CAT-DEMO) | Ninguna |
| Competencias | DEMO-MANPRE | Salud (CAT-DEMO) | Ninguna |
| Competencias | DEMO-MEJCON | Salud (CAT-DEMO) | Solo mayúsculas: «mejora continua» (BD) / «Mejora continua» (Excel) |
| Competencias | DEMO-PLAEST | Docentes (DOC-19070) | Ninguna |
| Competencias | DEMO-PRERIE | Salud (CAT-DEMO) | Ninguna |
| Competencias | DEMO-PRODAT | Salud (CAT-DEMO) | Solo mayúsculas: «protección de datos» (BD) / «Protección de datos» (Excel) |
| Competencias | DEMO-PROESC | Docentes (DOC-19070) | Ninguna |
| Competencias | DEMO-RESCON | Salud (CAT-DEMO) | Solo mayúsculas: «resolución de conflictos» (BD) / «Resolución de conflictos» (Excel) |
| Competencias | DEMO-RESPRO | Docentes (DOC-19070) | Ninguna |
| Competencias | DEMO-SEGIND | Salud (CAT-DEMO) | Solo mayúsculas: «seguimiento de indicadores» (BD) / «Seguimiento de indicadores» (Excel) |
| Competencias | DEMO-SEGLAB | Docentes (DOC-19070) | Ninguna |
| Competencias | DEMO-SEGVIA | Salud (CAT-DEMO) | Solo mayúsculas: «seguridad vial» (BD) / «Seguridad vial» (Excel) |
| Competencias | DEMO-TRACOL | Docentes (DOC-19070) | Ninguna |
| Competencias | DEMO-TRAEQU | Salud (CAT-DEMO) | Ninguna |
| Competencias | DEMO-TRAZAB | Salud (CAT-DEMO) | Ninguna |
| Competencias | DEMO-USSEHE | Salud (CAT-DEMO) | Solo mayúsculas: «uso seguro de herramientas» (BD) / «Uso seguro de herramientas» (Excel) |


## 4. Pendientes: 5 cargos y sus 5 perfiles

El TXT pide, ante un cargo con la misma denominación, reutilizarlo «cuando el modelo permita un cargo común multi-régimen»; si no, «detener solamente ese conflicto y no duplicar sin justificación». El modelo de GPR tiene **una sola familia, clasificación, nivel, categoría y perfil por cargo**, así que no admite un cargo común para varios regímenes:

- **4 cargos de Salud ya existentes** (`DEMO-SOMEA`, `DEMO-CONAM`, `DEMO-AUXAS`, `DEMO-GUARD`): reutilizarlos obligaría a sobrescribir sus llaves y su perfil.
- **`Analista de Remuneraciones`**: coincide con `CARGO-ANALISTA-REM`, un cargo de Imaginadem con 2 posiciones. Vincularlo a DEMO alteraría la empresa oficial.

Por eso detuve solo esos 5 cargos y sus perfiles (`DEMO-PANALR`, `DEMO-PGUARS`, `DEMO-PADMIS`, `DEMO-PAASEO`, `DEMO-PCONDA`). Los perfiles tienen además una denominación equivalente a perfiles DEMO de Salud ya existentes. Sus competencias y requisitos de formación sí se crearon, porque los usan otros cargos.

| Cargo | Denominación | Área | Motivo |
|---|---|---|---|
| DEMO-ANALR | Analista de Remuneraciones | Administración | Ya existe CARGO-ANALISTA-REM «Analista de Remuneraciones» (sin autor); el modelo no admite un cargo multi-régimen (una familia y un perfil por cargo) y reutilizarlo exigiría sobrescribir sus llaves o tocar un cargo de otra empresa: se detiene solo este cargo |
| DEMO-GUARS | Guardia de Seguridad | Administración | Ya existe DEMO-GUARD «Guardia de Seguridad» (CAT-DEMO carga masiva local (operación autorizada por el responsable GPR)); el modelo no admite un cargo multi-régimen (una familia y un perfil por cargo) y reutilizarlo exigiría sobrescribir sus llaves o tocar un cargo de otra empresa: se detiene solo este cargo |
| DEMO-ADMIS | Administrativo/a SOME | Salud | Ya existe DEMO-SOMEA «Administrativo/a SOME» (CAT-DEMO carga masiva local (operación autorizada por el responsable GPR)); el modelo no admite un cargo multi-régimen (una familia y un perfil por cargo) y reutilizarlo exigiría sobrescribir sus llaves o tocar un cargo de otra empresa: se detiene solo este cargo |
| DEMO-AASEO | Auxiliar de Aseo Clínico | Salud | Ya existe DEMO-AUXAS «Auxiliar de Aseo Clínico» (CAT-DEMO carga masiva local (operación autorizada por el responsable GPR)); el modelo no admite un cargo multi-régimen (una familia y un perfil por cargo) y reutilizarlo exigiría sobrescribir sus llaves o tocar un cargo de otra empresa: se detiene solo este cargo |
| DEMO-CONDA | Conductor/a de Ambulancia | Salud | Ya existe DEMO-CONAM «Conductor/a de Ambulancia» (CAT-DEMO carga masiva local (operación autorizada por el responsable GPR)); el modelo no admite un cargo multi-régimen (una familia y un perfil por cargo) y reutilizarlo exigiría sobrescribir sus llaves o tocar un cargo de otra empresa: se detiene solo este cargo |


**Decisión del responsable (16-11-2026): DESCARTADOS.** Se mantienen los cargos existentes (`DEMO-GUARD`, `DEMO-SOMEA`, `DEMO-AUXAS`, `DEMO-CONAM` de Salud y `CARGO-ANALISTA-REM` de Imaginadem), y los 5 duplicados del Código del Trabajo no se crean. Cuando una persona en uno de esos puestos se rija por el Código del Trabajo, se usa el cargo existente: el régimen se determina en el contrato, no en el cargo.

Si se reejecuta el importador, estos 5 volverán a aparecer como PENDIENTE (denominación coincidente) sin crearse. Es el resultado esperado y no requiere acción.

## 5. Contenido de cada cargo importado

| Campo | Contenido |
|---|---|
| Descripción | Texto íntegro del Excel, seguido de `[DEMO · Código del Trabajo (propuesto) · Área: … · Aplicabilidad: … — no asigna por sí solo el Código del Trabajo ni otro régimen; verificar empleador, vínculo y funciones reales]`. Largo máximo: 381 de 500. |
| Marca de los 15 de Educación/Salud | «CONDICIONAL · Educación Ley 19.464 / Ley 21.109 / sostenedor» o «CONDICIONAL · Salud Ley 19.378 / función y empleador» |
| Requisitos de formación (texto) | «Habilitación / formación específica», íntegra |
| Competencias (texto) | Técnicas, transversales y «Observaciones régimen» (advertencias de OS10, licencia de conducir, honorarios y Estatuto Docente) |
| Vigencia y estado | 01/01/2026 – 31/12/9999, Activo |
| Perfil (`attributes.cargoReferencia`) | La hoja «Verificación régimen» completa (condición, control legal previo, estado de validación, fuente), además de área, aplicabilidad, papel de cada requisito, nota sobre exclusión de jornada y advertencia de taxonomía interna |

**La fecha 31/12/9999 la soportan los tipos de dato.** Las columnas `date` (catálogos) y `timestamp` (cargos) la guardan sin truncar ni desplazar por zona horaria (pruebas 4 y 8b). La interfaz la muestra como `31-12-9999`, porque recorta el texto ISO.

**No hay asignación de régimen.** Las reglas de régimen de contratos y nómina no leen el cargo, y la carga no tocó contratos, personas, horas, jornada ni nómina. La prueba 13 lo confirma por huella.

### Los 103 cargos

| # | Código | Denominación | Área | Aplicabilidad | Familia | Clasif. | Resp. | Categoría | Perfil | Comp. | Formación (P = principal) | Resultado |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | DEMO-GEREG | Gerente/a general | Administración | CT sujeto a validación | DEMO-DIRECG | DEMO-DIRECE | DEMO-DIREST | DEMO-DIREEJ | DEMO-PGEREG | 9 | DEMO-TITULP (P) | Importado |
| 2 | DEMO-DIREA | Director/a de Administración y Finanzas | Administración | CT sujeto a validación | DEMO-DIRECG | DEMO-DIRECE | DEMO-DIREST | DEMO-DIREEJ | DEMO-PDIREA | 9 | DEMO-TITUPR (P) | Importado |
| 3 | DEMO-DIREP | Director/a de Personas | Administración | CT sujeto a validación | DEMO-DIRECG | DEMO-DIRECE | DEMO-DIREST | DEMO-DIREEJ | DEMO-PDIREP | 9 | DEMO-TIPROF (P) | Importado |
| 4 | DEMO-DIREO | Director/a de Operaciones | Administración | CT sujeto a validación | DEMO-DIRECG | DEMO-DIRECE | DEMO-DIREST | DEMO-DIREEJ | DEMO-PDIREO | 9 | DEMO-TITULP (P) | Importado |
| 5 | DEMO-DIRET | Director/a de Tecnología | Administración | CT sujeto a validación | DEMO-DIRECG | DEMO-DIRECE | DEMO-DIREST | DEMO-DIREEJ | DEMO-PDIRET | 9 | DEMO-TPIITI (P) | Importado |
| 6 | DEMO-SECEJ | Secretario/a ejecutivo/a | Administración | CT sujeto a validación | DEMO-DIRECG | DEMO-GESTIA | DEMO-ADMRES | DEMO-ADMING | DEMO-PSECEJ | 9 | DEMO-TITUTE (P) | Importado |
| 7 | DEMO-ASISG | Asistente de gerencia | Administración | CT sujeto a validación | DEMO-DIRECG | DEMO-GESTIA | DEMO-ADMRES | DEMO-ADMING | DEMO-PASISG | 9 | DEMO-TITUTE (P) | Importado |
| 8 | DEMO-JEFEC | Jefe/a de Contabilidad | Administración | CT sujeto a validación | DEMO-FINANC | DEMO-JEFATC | DEMO-JEFCOR | DEMO-JEFATS | DEMO-PJEFEC | 9 | DEMO-TITUPR (P) | Importado |
| 9 | DEMO-CONTG | Contador/a general | Administración | CT sujeto a validación | DEMO-FINANC | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PCONTG | 9 | DEMO-TITUPR (P) | Importado |
| 10 | DEMO-ANALC | Analista contable | Administración | CT sujeto a validación | DEMO-FINANC | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PANALC | 9 | DEMO-TITUPR (P) | Importado |
| 11 | DEMO-ASISC | Asistente contable | Administración | CT sujeto a validación | DEMO-FINANC | DEMO-GESTIA | DEMO-ADMRES | DEMO-ADMING | DEMO-PASISC | 9 | DEMO-TITUTE (P) | Importado |
| 12 | DEMO-ANALP | Analista de presupuesto | Administración | CT sujeto a validación | DEMO-FINANC | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PANALP | 9 | DEMO-TITPRO (P) | Importado |
| 13 | DEMO-ANACO | Analista de control de gestión | Administración | CT sujeto a validación | DEMO-PLANIC | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PANACO | 9 | DEMO-TITPRO (P) | Importado |
| 14 | DEMO-AUDII | Auditor/a interno/a | Administración | CT sujeto a validación | DEMO-PLANIC | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PAUDII | 9 | DEMO-TITUPR (P) | Importado |
| 15 | DEMO-JEFET | Jefe/a de Tesorería | Administración | CT sujeto a validación | DEMO-TESORR | DEMO-JEFATC | DEMO-JEFCOR | DEMO-JEFATS | DEMO-PJEFET | 9 | DEMO-TITUPR (P) | Importado |
| 16 | DEMO-TESOR | Tesorero/a | Administración | CT sujeto a validación | DEMO-TESORR | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PTESOR | 9 | DEMO-TITUPR (P) | Importado |
| 17 | DEMO-ANAPA | Analista de pagos | Administración | CT sujeto a validación | DEMO-TESORR | DEMO-GESTIA | DEMO-ADMRES | DEMO-ADMING | DEMO-PANAPA | 9 | DEMO-TITUTE (P) | Importado |
| 18 | DEMO-ANCOB | Analista de cobranzas | Administración | CT sujeto a validación | DEMO-TESORR | DEMO-GESTIA | DEMO-ADMRES | DEMO-ADMING | DEMO-PANCOB | 9 | DEMO-TITUTE (P) | Importado |
| 19 | DEMO-CAJER | Cajero/a recaudador/a | Administración | CT sujeto a validación | DEMO-TESORR | DEMO-GESTIA | DEMO-ADMRES | DEMO-ADMING | DEMO-PCAJER | 9 | DEMO-EDUCAM (P) | Importado |
| 20 | DEMO-JEFEG | Jefe/a de Gestión de Personas | Administración | CT sujeto a validación | DEMO-GESTIP | DEMO-JEFATC | DEMO-JEFCOR | DEMO-JEFATS | DEMO-PJEFEG | 9 | DEMO-TIPROF (P) | Importado |
| 21 | DEMO-ANALR | Analista de Remuneraciones | Administración | CT sujeto a validación | DEMO-GESTIP | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PANALR | 9 | DEMO-TIPROF (P) | **Pendiente** |
| 22 | DEMO-ASISR | Asistente de Remuneraciones | Administración | CT sujeto a validación | DEMO-GESTIP | DEMO-GESTIA | DEMO-ADMRES | DEMO-ADMING | DEMO-PASISR | 9 | DEMO-TITUTE (P) | Importado |
| 23 | DEMO-ANALS | Analista de Selección | Administración | CT sujeto a validación | DEMO-GESTIP | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PANALS | 9 | DEMO-TIPROF (P) | Importado |
| 24 | DEMO-ANACA | Analista de Capacitación | Administración | CT sujeto a validación | DEMO-GESTIP | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PANACA | 9 | DEMO-TIPROF (P) | Importado |
| 25 | DEMO-ANCON | Analista de Contratos | Administración | CT sujeto a validación | DEMO-GESTIP | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PANCON | 9 | DEMO-TIPROF (P) | Importado |
| 26 | DEMO-ENCAB | Encargado/a de Bienestar | Administración | CT sujeto a validación | DEMO-GESTIP | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PENCAB | 9 | DEMO-TIPROF (P) | Importado |
| 27 | DEMO-ENCAR | Encargado/a de Relaciones Laborales | Administración | CT sujeto a validación | DEMO-RELACL | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PENCAR | 9 | DEMO-TIPROF (P) | Importado |
| 28 | DEMO-PREVR | Prevencionista de Riesgos | Administración | CT sujeto a validación | DEMO-RELACL | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PPREVR | 9 | DEMO-TPPRTI (P) | Importado |
| 29 | DEMO-ANASE | Analista de Seguridad y Salud Laboral | Administración | CT sujeto a validación | DEMO-RELACL | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PANASE | 9 | DEMO-TPPRTI (P) | Importado |
| 30 | DEMO-JEFEA | Jefe/a de Adquisiciones | Administración | CT sujeto a validación | DEMO-ABASTC | DEMO-JEFATC | DEMO-JEFCOR | DEMO-JEFATS | DEMO-PJEFEA | 9 | DEMO-TITULP (P) | Importado |
| 31 | DEMO-COMPR | Comprador/a | Administración | CT sujeto a validación | DEMO-ABASTC | DEMO-GESTIA | DEMO-ADMRES | DEMO-ADMING | DEMO-PCOMPR | 9 | DEMO-TITUTE (P) | Importado |
| 32 | DEMO-ANALL | Analista de Licitaciones | Administración | CT sujeto a validación | DEMO-ABASTC | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PANALL | 9 | DEMO-TITULP (P) | Importado |
| 33 | DEMO-ADMIC | Administrador/a de Contratos | Administración | CT sujeto a validación | DEMO-ABASTC | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PADMIC | 9 | DEMO-TITULP (P) | Importado |
| 34 | DEMO-ENCAA | Encargado/a de Abastecimiento | Administración | CT sujeto a validación | DEMO-LOGISE | DEMO-JEFATC | DEMO-JEFCOR | DEMO-JEFATS | DEMO-PENCAA | 9 | DEMO-TITTEC (P) | Importado |
| 35 | DEMO-ENCAI | Encargado/a de Inventarios | Administración | CT sujeto a validación | DEMO-LOGISE | DEMO-SOPORT | DEMO-TECEJE | DEMO-TECNIE | DEMO-PENCAI | 9 | DEMO-TITTEC (P) | Importado |
| 36 | DEMO-BODEG | Bodeguero/a | Administración | CT sujeto a validación | DEMO-LOGISE | DEMO-SERVIO | DEMO-APORES | DEMO-OPERAO | DEMO-PBODEG | 9 | DEMO-EDUCAM (P) | Importado |
| 37 | DEMO-OPERI | Operador/a de Inventarios | Administración | CT sujeto a validación | DEMO-LOGISE | DEMO-SOPORT | DEMO-TECEJE | DEMO-TECNIE | DEMO-POPERI | 9 | DEMO-TITTEC (P) | Importado |
| 38 | DEMO-ENCAC | Encargado/a de Control Patrimonial | Administración | CT sujeto a validación | DEMO-LOGISE | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PENCAC | 9 | DEMO-TITULP (P) | Importado |
| 39 | DEMO-JEFEI | Jefe/a de Informática | Administración | CT sujeto a validación | DEMO-TECNOD | DEMO-JEFATC | DEMO-JEFCOR | DEMO-JEFATS | DEMO-PJEFEI | 9 | DEMO-TPIITI (P) | Importado |
| 40 | DEMO-ANASI | Analista de Sistemas | Administración | CT sujeto a validación | DEMO-TECNOD | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PANASI | 9 | DEMO-TPIITI (P) | Importado |
| 41 | DEMO-DESAF | Desarrollador/a Full Stack | Administración | CT sujeto a validación | DEMO-TECNOD | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PDESAF | 9 | DEMO-TPIITI (P) | Importado |
| 42 | DEMO-DESAB | Desarrollador/a Backend | Administración | CT sujeto a validación | DEMO-TECNOD | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PDESAB | 9 | DEMO-TPIITI (P) | Importado |
| 43 | DEMO-DESFR | Desarrollador/a Frontend | Administración | CT sujeto a validación | DEMO-TECNOD | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PDESFR | 9 | DEMO-TPIITI (P) | Importado |
| 44 | DEMO-ANCAL | Analista de Calidad de Software | Administración | CT sujeto a validación | DEMO-TECNOD | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PANCAL | 9 | DEMO-TPIITI (P) | Importado |
| 45 | DEMO-INGEB | Ingeniero/a de Bases de Datos | Administración | CT sujeto a validación | DEMO-TECNOD | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PINGEB | 9 | DEMO-TPIITI (P) | Importado |
| 46 | DEMO-ADMIB | Administrador/a de Bases de Datos | Administración | CT sujeto a validación | DEMO-TECNOD | DEMO-SOPORT | DEMO-TECEJE | DEMO-TECNIE | DEMO-PADMIB | 9 | DEMO-TITULT (P) | Importado |
| 47 | DEMO-INGER | Ingeniero/a de Redes | Administración | CT sujeto a validación | DEMO-REDESC | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PINGER | 9 | DEMO-TPIITI (P) | Importado |
| 48 | DEMO-TECNS | Técnico/a de Soporte TI | Administración | CT sujeto a validación | DEMO-TECNOD | DEMO-SOPORT | DEMO-TECEJE | DEMO-TECNIE | DEMO-PTECNS | 9 | DEMO-TITULT (P) | Importado |
| 49 | DEMO-OPERM | Operador/a de Mesa de Ayuda | Administración | CT sujeto a validación | DEMO-TECNOD | DEMO-GESTIA | DEMO-ADMRES | DEMO-ADMING | DEMO-POPERM | 9 | DEMO-TITULT (P) | Importado |
| 50 | DEMO-ENCCI | Encargado/a de Ciberseguridad | Administración | CT sujeto a validación | DEMO-REDESC | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PENCCI | 9 | DEMO-TPIITI (P) | Importado |
| 51 | DEMO-TECNT | Técnico/a de Telecomunicaciones | Administración | CT sujeto a validación | DEMO-REDESC | DEMO-SOPORT | DEMO-TECEJE | DEMO-TECNIE | DEMO-PTECNT | 9 | DEMO-TITULT (P) | Importado |
| 52 | DEMO-JEFEO | Jefe/a de Operaciones y Servicios Generales | Administración | CT sujeto a validación | DEMO-OPERAS | DEMO-JEFATC | DEMO-JEFCOR | DEMO-JEFATS | DEMO-PJEFEO | 9 | DEMO-TITULP (P) | Importado |
| 53 | DEMO-SUPES | Supervisor/a de Servicios Generales | Administración | CT sujeto a validación | DEMO-OPERAS | DEMO-JEFATC | DEMO-JEFCOR | DEMO-JEFATS | DEMO-PSUPES | 9 | DEMO-TITUTE (P) | Importado |
| 54 | DEMO-COORT | Coordinador/a de Transporte | Administración | CT sujeto a validación | DEMO-OPERAS | DEMO-JEFATC | DEMO-JEFCOR | DEMO-JEFATS | DEMO-PCOORT | 9 | DEMO-TITTEC (P) | Importado |
| 55 | DEMO-CONDP | Conductor/a profesional | Administración | CT sujeto a validación | DEMO-OPERAS | DEMO-SERVIO | DEMO-APORES | DEMO-OPERAO | DEMO-PCONDP | 9 | DEMO-LICENC (P) | Importado |
| 56 | DEMO-CONDR | Conductor/a de reparto | Administración | CT sujeto a validación | DEMO-OPERAS | DEMO-SERVIO | DEMO-APORES | DEMO-OPERAO | DEMO-PCONDR | 9 | DEMO-LICENC (P) | Importado |
| 57 | DEMO-STAFE | Estafeta | Administración | CT sujeto a validación | DEMO-OPERAS | DEMO-SERVIO | DEMO-APORES | DEMO-OPERAO | DEMO-PSTAFE | 9 | DEMO-EDUCAM (P) | Importado |
| 58 | DEMO-AUXIA | Auxiliar de aseo | Administración | CT sujeto a validación | DEMO-OPERAS | DEMO-SERVIO | DEMO-APORES | DEMO-OPERAO | DEMO-PAUXIA | 9 | DEMO-EDUCAB (P) | Importado |
| 59 | DEMO-JARDI | Jardinero/a | Administración | CT sujeto a validación | DEMO-OPERAS | DEMO-SERVIO | DEMO-APORES | DEMO-OPERAO | DEMO-PJARDI | 9 | DEMO-EDUCAB (P) | Importado |
| 60 | DEMO-TECNM | Técnico/a de Mantenimiento | Administración | CT sujeto a validación | DEMO-MANINF | DEMO-SOPORT | DEMO-TECEJE | DEMO-TECNIE | DEMO-PTECNM | 9 | DEMO-TITECN (P) | Importado |
| 61 | DEMO-ELECM | Electricista de Mantención | Administración | CT sujeto a validación | DEMO-MANINF | DEMO-SOPORT | DEMO-TECEJE | DEMO-TECNIE | DEMO-PELECM | 9 | DEMO-TITECN (P), DEMO-CERTIS | Importado |
| 62 | DEMO-TECNC | Técnico/a de Climatización | Administración | CT sujeto a validación | DEMO-MANINF | DEMO-SOPORT | DEMO-TECEJE | DEMO-TECNIE | DEMO-PTECNC | 9 | DEMO-TITECN (P) | Importado |
| 63 | DEMO-GASFM | Gasfíter de Mantención | Administración | CT sujeto a validación | DEMO-MANINF | DEMO-SERVIO | DEMO-APORES | DEMO-OPERAO | DEMO-PGASFM | 9 | DEMO-TITECN (P), DEMO-CERTIS | Importado |
| 64 | DEMO-MAESO | Maestro/a de Obras Menores | Administración | CT sujeto a validación | DEMO-MANINF | DEMO-SERVIO | DEMO-APORES | DEMO-OPERAO | DEMO-PMAESO | 9 | DEMO-CAPACE (P) | Importado |
| 65 | DEMO-JEFES | Jefe/a de Seguridad | Administración | CT sujeto a validación | DEMO-SEGURC | DEMO-JEFATC | DEMO-JEFCOR | DEMO-JEFATS | DEMO-PJEFES | 9 | DEMO-TITUTE (P) | Importado |
| 66 | DEMO-SUPSE | Supervisor/a de Seguridad | Administración | CT sujeto a validación | DEMO-SEGURC | DEMO-JEFATC | DEMO-JEFCOR | DEMO-JEFATS | DEMO-PSUPSE | 9 | DEMO-EDUCAM (P), DEMO-CREDEA | Importado |
| 67 | DEMO-GUARS | Guardia de Seguridad | Administración | CT sujeto a validación | DEMO-SEGURC | DEMO-SERVIO | DEMO-APORES | DEMO-OPERAO | DEMO-PGUARS | 9 | DEMO-CREDEA (P) | **Pendiente** |
| 68 | DEMO-ORTER | Portero/a | Administración | CT sujeto a validación | DEMO-SEGURC | DEMO-SERVIO | DEMO-APORES | DEMO-OPERAO | DEMO-PORTER | 9 | DEMO-EDUCAM (P) | Importado |
| 69 | DEMO-OPERC | Operador/a de Control de Acceso | Administración | CT sujeto a validación | DEMO-SEGURC | DEMO-SOPORT | DEMO-TECEJE | DEMO-TECNIE | DEMO-POPERC | 9 | DEMO-EDUCAM (P) | Importado |
| 70 | DEMO-JEFAT | Jefe/a de Atención al Usuario | Administración | CT sujeto a validación | DEMO-ATENCS | DEMO-JEFATC | DEMO-JEFCOR | DEMO-JEFATS | DEMO-PJEFAT | 9 | DEMO-TITULP (P) | Importado |
| 71 | DEMO-EJECA | Ejecutivo/a de Atención | Administración | CT sujeto a validación | DEMO-ATENCS | DEMO-ATENCC | DEMO-ADMRES | DEMO-COMERA | DEMO-PEJECA | 9 | DEMO-EDUCAM (P) | Importado |
| 72 | DEMO-RECEP | Recepcionista | Administración | CT sujeto a validación | DEMO-ATENCS | DEMO-GESTIA | DEMO-ADMRES | DEMO-ADMING | DEMO-PRECEP | 9 | DEMO-EDUCAM (P) | Importado |
| 73 | DEMO-IGITA | Digitador/a | Administración | CT sujeto a validación | DEMO-ATENCS | DEMO-GESTIA | DEMO-ADMRES | DEMO-ADMING | DEMO-PIGITA | 9 | DEMO-EDUCAM (P) | Importado |
| 74 | DEMO-TELEF | Telefonista | Administración | CT sujeto a validación | DEMO-ATENCS | DEMO-GESTIA | DEMO-ADMRES | DEMO-ADMING | DEMO-PTELEF | 9 | DEMO-EDUCAM (P) | Importado |
| 75 | DEMO-JEFCO | Jefe/a Comercial y Convenios | Administración | CT sujeto a validación | DEMO-COMERC | DEMO-JEFATC | DEMO-JEFCOR | DEMO-JEFATS | DEMO-PJEFCO | 9 | DEMO-TITPRO (P) | Importado |
| 76 | DEMO-EJECV | Ejecutivo/a de Ventas | Administración | CT sujeto a validación | DEMO-COMERC | DEMO-ATENCC | DEMO-ADMRES | DEMO-COMERA | DEMO-PEJECV | 9 | DEMO-EDUCAM (P) | Importado |
| 77 | DEMO-EJECC | Ejecutivo/a de Convenios | Administración | CT sujeto a validación | DEMO-COMERC | DEMO-ATENCC | DEMO-ADMRES | DEMO-COMERA | DEMO-PEJECC | 9 | DEMO-TITUTE (P) | Importado |
| 78 | DEMO-ANALM | Analista de Marketing | Administración | CT sujeto a validación | DEMO-COMUND | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PANALM | 9 | DEMO-TPCDTI (P) | Importado |
| 79 | DEMO-DISEG | Diseñador/a Gráfico/a | Administración | CT sujeto a validación | DEMO-COMUND | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PDISEG | 9 | DEMO-TPCDTI (P) | Importado |
| 80 | DEMO-ENCRE | Encargado/a de Redes Sociales | Administración | CT sujeto a validación | DEMO-COMUND | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PENCRE | 9 | DEMO-TPCDTI (P) | Importado |
| 81 | DEMO-ANCOM | Analista de Comunicaciones | Administración | CT sujeto a validación | DEMO-COMUND | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PANCOM | 9 | DEMO-TPCDTI (P) | Importado |
| 82 | DEMO-ADMIE | Administrador/a de Establecimiento Educacional | Educación | **CONDICIONAL · Educación Ley 19.464 / Ley 21.109 / sostenedor** | DEMO-ADMINE | DEMO-JEFATC | DEMO-JEFCOR | DEMO-JEFATS | DEMO-PADMIE | 9 | DEMO-TITULP (P) | Importado |
| 83 | DEMO-SECES | Secretario/a Escolar | Educación | **CONDICIONAL · Educación Ley 19.464 / Ley 21.109 / sostenedor** | DEMO-ADMINE | DEMO-GESTIA | DEMO-ADMRES | DEMO-ADMING | DEMO-PSECES | 9 | DEMO-TITUTE (P) | Importado |
| 84 | DEMO-ASISA | Asistente de Aula | Educación | **CONDICIONAL · Educación Ley 19.464 / Ley 21.109 / sostenedor** | DEMO-APOYOE | DEMO-SOPORT | DEMO-TECEJE | DEMO-TECNIE | DEMO-PASISA | 9 | DEMO-TTECNI (P) | Importado |
| 85 | DEMO-INSPP | Inspector/a de Patio no docente | Educación | **CONDICIONAL · Educación Ley 19.464 / Ley 21.109 / sostenedor** | DEMO-APOYOE | DEMO-GESTIA | DEMO-ADMRES | DEMO-ADMING | DEMO-PINSPP | 9 | DEMO-EDUCAM (P) | Importado |
| 86 | DEMO-ENCBI | Encargado/a de Biblioteca Escolar | Educación | **CONDICIONAL · Educación Ley 19.464 / Ley 21.109 / sostenedor** | DEMO-APOYOE | DEMO-SOPORT | DEMO-TECEJE | DEMO-TECNIE | DEMO-PENCBI | 9 | DEMO-TITUTE (P) | Importado |
| 87 | DEMO-AUXIB | Auxiliar de Biblioteca | Educación | **CONDICIONAL · Educación Ley 19.464 / Ley 21.109 / sostenedor** | DEMO-APOYOE | DEMO-GESTIA | DEMO-ADMRES | DEMO-ADMING | DEMO-PAUXIB | 9 | DEMO-EDUCAM (P) | Importado |
| 88 | DEMO-TECNL | Técnico/a de Laboratorio Escolar | Educación | **CONDICIONAL · Educación Ley 19.464 / Ley 21.109 / sostenedor** | DEMO-APOYOE | DEMO-SOPORT | DEMO-TECEJE | DEMO-TECNIE | DEMO-PTECNL | 9 | DEMO-TTECNI (P) | Importado |
| 89 | DEMO-PSICA | Psicólogo/a de Apoyo Escolar | Educación | **CONDICIONAL · Educación Ley 19.464 / Ley 21.109 / sostenedor** | DEMO-APOYOS | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PPSICA | 9 | DEMO-TPPTIT (P) | Importado |
| 90 | DEMO-TRABS | Trabajador/a Social Escolar | Educación | **CONDICIONAL · Educación Ley 19.464 / Ley 21.109 / sostenedor** | DEMO-APOYOS | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PTRABS | 9 | DEMO-TPAPTI (P) | Importado |
| 91 | DEMO-ENCCO | Encargado/a de Convivencia Escolar no docente | Educación | **CONDICIONAL · Educación Ley 19.464 / Ley 21.109 / sostenedor** | DEMO-APOYOS | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PENCCO | 9 | DEMO-FORMAA (P) | Importado |
| 92 | DEMO-AUASE | Auxiliar de Aseo Escolar | Educación | **CONDICIONAL · Educación Ley 19.464 / Ley 21.109 / sostenedor** | DEMO-APOYOE | DEMO-SERVIO | DEMO-APORES | DEMO-OPERAO | DEMO-PAUASE | 9 | DEMO-EDUCAB (P) | Importado |
| 93 | DEMO-JEFSO | Jefe/a de SOME | Salud | **CONDICIONAL · Salud Ley 19.378 / función y empleador** | DEMO-ADMINS | DEMO-JEFATC | DEMO-JEFCOR | DEMO-JEFATS | DEMO-PJEFSO | 9 | DEMO-TITUTE (P) | Importado |
| 94 | DEMO-ADMIS | Administrativo/a SOME | Salud | **CONDICIONAL · Salud Ley 19.378 / función y empleador** | DEMO-ADMINS | DEMO-GESTIA | DEMO-ADMRES | DEMO-ADMING | DEMO-PADMIS | 9 | DEMO-EDUCAM (P) | **Pendiente** |
| 95 | DEMO-SECRC | Secretario/a de CESFAM | Salud | **CONDICIONAL · Salud Ley 19.378 / función y empleador** | DEMO-ADMINS | DEMO-GESTIA | DEMO-ADMRES | DEMO-ADMING | DEMO-PSECRC | 9 | DEMO-TITUTE (P) | Importado |
| 96 | DEMO-DIGIC | Digitador/a Clínico/a | Salud | **CONDICIONAL · Salud Ley 19.378 / función y empleador** | DEMO-ADMINS | DEMO-GESTIA | DEMO-ADMRES | DEMO-ADMING | DEMO-PDIGIC | 9 | DEMO-EDUCAM (P) | Importado |
| 97 | DEMO-AASEO | Auxiliar de Aseo Clínico | Salud | **CONDICIONAL · Salud Ley 19.378 / función y empleador** | DEMO-SERVIA | DEMO-SERVIO | DEMO-APORES | DEMO-OPERAO | DEMO-PAASEO | 9 | DEMO-EDUCAM (P) | **Pendiente** |
| 98 | DEMO-CONDA | Conductor/a de Ambulancia | Salud | **CONDICIONAL · Salud Ley 19.378 / función y empleador** | DEMO-SERVIA | DEMO-SERVIO | DEMO-APORES | DEMO-OPERAO | DEMO-PCONDA | 9 | DEMO-LICENC (P) | **Pendiente** |
| 99 | DEMO-ENCBO | Encargado/a de Bodega Sanitaria | Salud | **CONDICIONAL · Salud Ley 19.378 / función y empleador** | DEMO-SERVIA | DEMO-SOPORT | DEMO-TECEJE | DEMO-TECNIE | DEMO-PENCBO | 9 | DEMO-TITTEC (P) | Importado |
| 100 | DEMO-COORH | Coordinador/a de Honorarios | Administración | CT sujeto a validación | DEMO-GESTIH | DEMO-JEFATC | DEMO-JEFCOR | DEMO-JEFATS | DEMO-PCOORH | 9 | DEMO-TITULP (P) | Importado |
| 101 | DEMO-ANALB | Analista de Boletas de Honorarios | Administración | CT sujeto a validación | DEMO-GESTIH | DEMO-GESTIA | DEMO-ADMRES | DEMO-ADMING | DEMO-PANALB | 9 | DEMO-TITUTE (P) | Importado |
| 102 | DEMO-ENREC | Encargado/a de Recepción de Servicios | Administración | CT sujeto a validación | DEMO-GESTIH | DEMO-GESTIA | DEMO-ADMRES | DEMO-ADMING | DEMO-PENREC | 9 | DEMO-TITUTE (P) | Importado |
| 103 | DEMO-ANALT | Analista de Transferencias | Administración | CT sujeto a validación | DEMO-GESTIH | DEMO-PROFEE | DEMO-PROAUT | DEMO-PROFES | DEMO-PANALT | 9 | DEMO-TITUPR (P) | Importado |


## 6. Pruebas

| N.º | Prueba | Copia (ej. 1 / 2) | `gpr` (ej. 1 / 2) |
|---|---|---|---|
| 1 | 7 catálogos: 337 filas procesadas (332 presentes y 5 perfiles pendientes sin crear) | OK / OK | OK / OK |
| 1b | Los 34 REUTILIZAR existen y se reutilizaron sin sobrescribir | OK | OK |
| 2–4 | En DEMO (ID interno), Activo, vigencia 2026-01-01 → 9999-12-31 comparada en SQL | OK | OK |
| 5 | Códigos únicos por catálogo y conformes; sin denominaciones equivalentes creadas por el lote | OK | OK |
| 6 | 298 insertados con texto íntegro (tildes y ñ) | OK | OK |
| 7 / 7b | 882 relaciones perfil–competencia válidas; «Verificación régimen» en los 98 perfiles | OK | OK |
| 8 / 8b / 8c | 98 cargos Activos con vigencia completa y textos idénticos; 5 pendientes no creados | OK | OK |
| 9 | 490 llaves exactas, todas de DEMO | OK | OK |
| 10 | 882 cargo–competencia + 101 cargo–formación, exactas, sin duplicados | OK | OK |
| 11 / 11b | 15 CONDICIONAL de Educación/Salud y Administración «CT sujeto a validación»; «Fuera de alcance» no origina cargos | OK | OK |
| 12 / 12b | Desplegables de los 7 catálogos filtrados por empresa; cargo localizable por código y nombre | OK | OK |
| 12c | Bitácora: 298 altas de catálogo, 98 de cargo, 98 de asociaciones, 7 importaciones; ninguna modificación de catálogos | OK | OK |
| 13 | Huella de las 352 tablas sin cambios fuera del alcance (Salud, Docentes, Imaginadem, contratos, nómina, roles, usuarios) | OK | OK |
| — | Negativas: ID equivocado, conflicto de denominación (detiene solo ese registro), conflicto de llave | Conformes | — |
| — | **E2E HTTP** `test/master-data.functional.mjs` sobre una copia con la carga ya aplicada (API real con permisos granulares) | 62/62 | — |
| — | Regresión API (vitest) | — | 819/819 |
| — | Pruebas web (vitest) | — | 25/25 |
| — | Tipos del frontend (`tsc -b`) | — | Sin errores |

**Permisos.** La prueba E2E comprueba que un usuario sin perfil, o con un perfil de otra área, recibe 403 al crear, importar o exportar. También comprueba que la creación rápida no elude la autorización y que nadie importa en una empresa fuera de su alcance.

**Revisión en pantalla:** no la hice, porque requiere contraseña y segundo factor. La visibilidad se verificó con las mismas consultas de los endpoints de lista y con la prueba HTTP.

## 7. Correcciones de código

| Archivo | Cambio |
|---|---|
| Importador (`scripts/catalogos-demo/`) | Nuevos `carga-cargos-codigo-trabajo.mjs` y `verifica-cargos-codigo-trabajo.mjs` |
| Interfaz (`apps/web/src/pages/PositionCatalogsPage.tsx`) | La columna «Cargo · aplicabilidad» del mantenedor de perfiles muestra el área cuando no hay función estatutaria. El formulario de Cargo ya agrega las competencias del perfil elegido (desde DOC-19070). |
| Prueba E2E (`apps/api/test/master-data.functional.mjs`, línea 128) | La prueba tomaba la primera familia activa sin mirar la empresa. Desde las cargas DEMO de hoy esa familia era de DEMO, y el importador de Cargos la rechazaba con razón por estar fuera del alcance del usuario de prueba. Ahora elige una familia dentro de su alcance. **No es un defecto del producto:** el control por empresa funciona. Sobre el respaldo anterior a las cargas DEMO pasaba 62/62; con las cargas DEMO y sin el ajuste daba 6 fallas, todas en la sección de importación de Cargos; con el ajuste, 62/62. |
| Migraciones | Ninguna |
| Cálculo de nómina | Sin cambios |

## 8. Validaciones jurídicas pendientes

1. **Ningún cargo determina régimen.** El Código del Trabajo no contiene un catálogo cerrado de cargos. Antes de contratar o reclasificar, hay que verificar empleador, vínculo, función y estatuto.
2. **11 de Educación:** revisar la Ley 19.464, la Ley 21.109, el sostenedor y el traspaso a SLEP, donde la Ley 21.109 puede ser principal y el Código del Trabajo supletorio.
3. **4 de Salud importados, más 3 pendientes:** revisar la Ley 19.378 si pertenecen a atención primaria municipal.
4. **Funcionarios sujetos a estatuto:** no pasan a régimen del Código del Trabajo por ocupar un cargo administrativo.
5. **Gestión de honorarios:** el cargo no crea contrato laboral para el prestador.
6. **Formación:** los requisitos no acreditan títulos ni habilitaciones (OS10, licencia de conducir, SEC, prevención de riesgos).
7. **Jefaturas y direcciones:** no implican exclusión automática de jornada.
8. **Categorías y niveles:** son internos de GPR; no son categorías APS A–F ni tramos docentes.

## 9. Incidencias

1. **5 cargos y 5 perfiles con denominación coincidente:** descartados por decisión del responsable (sección 4).
2. **12 competencias reutilizadas** difieren solo en la mayúscula inicial; se conserva el texto de la base.
3. **Prueba E2E desactualizada**, corregida (sección 7).
4. **`IntegrationEvent`:** el proceso programado del API actualiza cada minuto dos fechas de un evento retenido. La huella excluye solo esas dos columnas.
5. **El TXT no estaba al inicio.** Empecé con el Excel y su LEEME. Cuando llegó, apliqué sus reglas antes de tocar `gpr`: denominaciones equivalentes y cargo multi-régimen.
6. **Revisión en pantalla** pendiente (requiere iniciar sesión).
7. **Confirmado en git:** commit «feat(gpr): carga masiva cargos Codigo del Trabajo y catalogos DEMO» (rama fase13-base, sin push; SHA en `git log`).

## 10. Confirmación sobre otras empresas y nóminas

La huella de las 352 tablas, con conteo y md5 por tabla, es idéntica antes y después en todo lo ajeno a la carga. Eso incluye:
- Imaginadem (`LE-001`) y sus cargos (`CARGO-ANALISTA-REM` intacto).
- Los catálogos y cargos DEMO de Salud y Docentes.
- Contratos, nómina y liquidaciones, LRE/PREVIRED, honorarios, finiquitos, bancos, roles, permisos, usuarios y sesiones.

## 11. Archivos

- **Scripts:** `apps/api/scripts/catalogos-demo/carga-cargos-codigo-trabajo.mjs`, `verifica-cargos-codigo-trabajo.mjs` y la instantánea `GPR_DEMO_Codigo_del_Trabajo.json`
- **Evidencia:** `apps/api/scripts/catalogos-demo/evidencia/*_ct_*` (huellas, trazas de copias y de `gpr`, verificaciones y conflictos)
- **Interfaz:** `apps/web/src/pages/PositionCatalogsPage.tsx`
- **Prueba E2E:** `apps/api/test/master-data.functional.mjs`
