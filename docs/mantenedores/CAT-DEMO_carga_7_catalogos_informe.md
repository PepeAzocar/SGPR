# CAT-DEMO — Carga masiva de 7 catálogos de parámetros · Empresa DEMO

**Fecha:** 2026-11-16 · **Base:** `gpr` (PostgreSQL 18, local) · **Resultado:** catálogos cargados y verificados. En una segunda etapa, autorizada por el usuario («Sí, crear cargos»), se crearon los 37 cargos de Salud y se vincularon (ver §4 bis).

## 1. Identificación

| Elemento | Valor |
|---|---|
| Empresa | `DEMO-GPR` «EMPRESA DEMOSTRACIÓN GPR», id interno `cmwfmv0ey00052cueypv6s0h9` (el script aborta si el id no coincide) |
| Otras empresas | `LE-001` Imaginadem SpA (`seed-legal-entity`): sin cambios |
| Archivo fuente | `GPR_DEMO_catalogos_7_parametros_carga_masiva.xlsx`, SHA-256 `4ccd42613136354c3c9986803c929976c98563787406cf092c5a7a7fa3159872` |
| Tabla destino | `PositionCatalogItem` (catálogo tipado oficial POS-01/MNT-01), `legalEntityId` = DEMO |
| Mantenedores | Concentrador `/system-parameters`, área «Cargos, posiciones y profesiones» |

| Hoja | `catalogType` | Mantenedor |
|---|---|---|
| Familia ocupacional | `OCCUPATIONAL_FAMILY` | Familias ocupacionales |
| Clasificación cargo | `CARGO_CLASSIFICATION` | Clasificaciones de cargo |
| Nivel responsabilidad | `RESPONSIBILITY_LEVEL` | Niveles de responsabilidad |
| Categoría profesional | `PROFESSIONAL_CATEGORY` | Categorías profesionales |
| Requisitos formación | `EDUCATION_REQUIREMENT` | Requisitos de formación |
| Competencias catálogo | `COMPETENCY` | Competencias |
| Perfil competencias | `COMPETENCY_PROFILE` | Perfiles de competencias |

## 2. Respaldo

- `GPR_RESPALDOS_B0_20261020\gpr_pre_catdemo_20261116_200104_pg18.backup` (formato custom, 1 711 359 bytes).
- SHA-256 `91347e700a471e3b3cfebbccfe212c343e043e2ef1d1d36bd8f45394ef5b59b7` (archivo `.sha256` adjunto).
- Restauración verificada: se restauró completo en `gpr_tmp_catdemo` (352 tablas, 117 migraciones). Esa copia se usó para las pruebas y luego se eliminó.

## 3. Resultado por catálogo (`gpr`)

| Catálogo | Esperados | Insertados | Actualizados | Omitidos | Rechazados | Total vigente DEMO |
|---|---:|---:|---:|---:|---:|---:|
| Familia ocupacional | 18 | 18 | 0 | 0 | 0 | 18 |
| Clasificación cargo | 7 | 7 | 0 | 0 | 0 | 7 |
| Nivel responsabilidad | 6 | 6 | 0 | 0 | 0 | 6 |
| Categoría profesional | 6 | 6 | 0 | 0 | 0 | 6 |
| Requisitos formación | 6 | 6 | 0 | 0 | 0 | 6 |
| Competencias | 230 | 230 | 0 | 0 | 0 | 230 |
| Perfil competencias | 37 | 37 | 0 | 0 | 0 | 37 |
| **Total** | **310** | **310** | **0** | **0** | **0** | **310** |

En la segunda ejecución (reejecución) sobre `gpr` hubo 0 insertados, 0 actualizados y 310 omitidos.

## 4. Relaciones

| Relación | Esperadas | Resultado | Detalle |
|---|---:|---|---|
| Perfil ↔ competencia | 338 | **338 registradas y verificadas** (212 Técnica, 126 Conductual) | El modelo no tiene una tabla perfil–competencia. Se registran en `attributes.competencias` de cada perfil (código, id y tipo), con verificación referencial: cada id apunta a una competencia DEMO del mismo código. **No es una llave foránea** y la pantalla del mantenedor no muestra `attributes`. |
| Cargo ↔ 6 parámetros | 37 | **0 cargados · 37 pendientes** | Ninguno de los 37 cargos de Salud (`DEMO-MEDCI` … `DEMO-MANTE`) existe en GPR. DEMO solo tiene 4 cargos de educación (`DEMO-CAR-*`). Según la instrucción («cuando existan»), no se crearon cargos. |
| Categoría APS A–F | 37 | Conservada solo como referencia | Se guarda en `attributes.cargoReferencia` del perfil, junto con la habilitación específica, las observaciones y la nota «validar conforme a la Ley 19.378». No se creó como código del catálogo Categoría profesional. |

Cuando se creen los cargos, al reejecutar el mismo script se hará lo siguiente:
- Se completan solo las llaves vacías: familia, clasificación, responsabilidad, categoría y perfil.
- Se agregan en `CargoCatalogItem` la formación mínima (`EDUCATION_REQUIREMENT`) y las competencias del perfil (`COMPETENCY`).
- No se sobrescriben una llave ya asignada con otro valor (se informa como conflicto), ni el nombre, la descripción, los textos libres, las remuneraciones o los contratos.

Esto se probó en la copia con dos cargos temporales, que luego se eliminaron.

## 4 bis. Etapa 2 — Creación y vinculación de los 37 cargos (2026-11-16)

- **Respaldo previo:** `GPR_RESPALDOS_B0_20261020\gpr_pre_cargosdemo_20261116_201956_pg18.backup` (1 769 053 bytes), SHA-256 `202313967058af593aa4d948c4fd50b1a95f7d114520f6cd7961e829b275f093`. Se restauró en la copia `gpr_tmp_cargosdemo` para las pruebas; la copia ya se eliminó.
- **Mecanismo:** el mismo script, con la opción `--crear-cargos`. Replica `CargosService.create`:
  - cada referencia debe pertenecer a su catálogo y estar ACTIVA;
  - las asociaciones `CargoCatalogItem` se crean con id `cci_…`;
  - cada cargo queda en la bitácora con `CREACION` (trigger) y `MODIFICACION` (competencias y requisitos de formación, de [] a la lista).
- **Contenido de cada cargo:**

| Campo | Valor |
|---|---|
| Código y denominación | Los del Excel |
| Descripción | Convención DEMO («Cargo creado para EMPRESA DEMOSTRACIÓN GPR (ficticia).») + Observaciones y validación + «Categoría APS referencial: X (validar conforme a la Ley 19.378…)» |
| Requisitos de formación (texto) | La habilitación específica del Excel; no se reemplaza por la formación genérica |
| Llaves | Familia, clasificación, responsabilidad, categoría profesional y perfil de DEMO |
| Asociaciones | Formación mínima + las competencias del perfil |
| Vigencia | Desde 2026-01-01, hasta vacío (indefinida), igual que los cargos `DEMO-CAR-*` existentes; estado ACTIVE |
| Texto libre de competencias | Vacío: las competencias quedan estructuradas |

| Resultado en `gpr` | Valor |
|---|---|
| Cargos creados | 37 / 37 |
| Llaves asignadas | 185 (37 × 5) |
| Asociaciones `CargoCatalogItem` | 375 (37 de formación + 338 competencias) |
| Asociaciones hacia catálogos de otra empresa | 0 |
| Reejecución | 37 omitidos (ya vinculados), 0 nuevas asociaciones |
| Otros cargos (Imaginadem y `DEMO-CAR-*`) | Idénticos (huella) |

**Observación funcional:** se crearon como cargos separados, tal como vienen en el Excel, aunque sus observaciones los marcan como posibles equivalentes:
- `DEMO-QUFAR` y `DEMO-QFARM` (ambos «Químico/a farmacéutico/a»);
- `DEMO-CIRDE` y `DEMO-ODONT`;
- `DEMO-MEDGE` respecto de `DEMO-MEDCI`.

Si se decide fusionarlos, debe hacerse desde el mantenedor de Cargos.

`Cargo` no tiene empresa propia: es un maestro global, igual que los `DEMO-CAR-*`. La pertenencia a DEMO se expresa por el prefijo del código y por sus parámetros, que son todos de DEMO.

## 5. Pruebas

**En la copia aislada `gpr_tmp_catdemo`:**

| Prueba | Resultado |
|---|---|
| Validación del archivo: 310 códigos `^DEMO-[A-Z]{1,6}$`, únicos en todo el archivo, sin blancos, empresa DEMO, estado Activo, fechas DD/MM/AAAA → 2026-01-01 / 9999-12-31 | OK |
| Dry-run (ROLLBACK) | OK |
| Carga y 22 verificaciones | 22/22 OK |
| Reejecución | 0 insertados, 310 omitidos |
| Cambio manual (descripción y estado) y reejecución | Se restauran (1 actualizado) |
| Id de empresa equivocado | Aborta sin escribir |
| Código ya existente en otra empresa | Rechazado; se revierte la carga completa |
| Cargos existentes | Vinculado. Con una llave previa distinta queda PARCIAL con conflicto, sin sobrescribir; la reejecución no repite asociaciones |
| Suite unitaria API (`vitest`) | 819/819 OK (no se modificó código de `src`) |

**En `gpr`:** dry-run OK, carga OK, 22/22 verificaciones OK, reejecución sin duplicados y nueva verificación 22/22 OK.

**Etapa 2 (cargos):**
- En la copia `gpr_tmp_cargosdemo`:
  - sin `--crear-cargos`, los 37 quedan PENDIENTES;
  - dry-run OK;
  - creación con 25/25 verificaciones OK;
  - reejecución sin cambios.
- En `gpr`: dry-run, creación y 25/25 OK; reejecución con 37 omitidos y 25/25 OK.
- Las 3 verificaciones nuevas de la etapa 2:
  - 8: llaves y asociaciones exactas por cargo;
  - 8b: ningún vínculo hacia otra empresa;
  - 8c/8d: la categoría APS no se usa como código, y la denominación y la habilitación son idénticas al Excel.
- La huella ahora excluye solo los 37 cargos del archivo y sus asociaciones. El resto de `Cargo` debe quedar idéntico, y así quedó.
- Un defecto del verificador, que no pasaba los códigos a la huella posterior, se detectó en la copia y se corrigió antes de ejecutar en `gpr`.

Las 22 verificaciones cubren lo siguiente:
- Conteo por catálogo.
- Estado ACTIVE.
- Vigencia exacta hasta 9999-12-31.
- Asociación con el id de DEMO.
- Unicidad global y de `(catalogType, code)`.
- Denominación y descripción idénticas al Excel, carácter por carácter, incluidos «≥», «·» y las tildes.
- Las 338 relaciones.
- La visibilidad con el mismo filtro del mantenedor (`GET /position-catalogs/:type?legalEntityId=DEMO&status=ACTIVE&on=hoy`).
- Que los registros no sean visibles para otras empresas.
- La bitácora: 310 `CREACION` por trigger.
- La **huella de las 352 tablas** (conteo + md5): todo lo ajeno a los registros DEMO quedó idéntico. Eso incluye nómina, contratos, cargos, roles, permisos, usuarios y los catálogos de Imaginadem.

## 6. Seguridad y trazabilidad

- No se modificaron roles, permisos, usuarios, migraciones, triggers ni código de la aplicación. No se desactivó ninguna protección: los CHECK, los guards y el trigger de bitácora estuvieron activos.
- **Vía de carga:** el importador oficial (`/system-parameters` → Importar) exige el permiso `masterdata.positions.import`, que hoy no está asignado a nadie (decisión MNT-01), y la sesión web exige contraseña + MFA. No se otorgaron permisos para habilitarlo. La carga se hizo con un importador local transaccional sobre la conexión de base ya autorizada del proyecto. Replica lo que hace `PositionCatalogsService.create`, y la bitácora queda con el actor «CAT-DEMO carga masiva local…».
- Se registraron 7 operaciones `ImportacionMaestros / IMPORTACION` (una por mantenedor) con el archivo, el SHA-256 y los conteos, visibles en «operaciones» de cada mantenedor.

## 7. Pendientes

1. ~~Crear los 37 cargos de Salud de DEMO~~: **hecho en la etapa 2** (§4 bis). Queda pendiente decidir si se fusionan los cargos posiblemente equivalentes.
2. **Verificación visual en la interfaz:** requiere iniciar sesión (contraseña + MFA), que no se ingresó. La visibilidad se comprobó con la misma consulta del servicio.
3. **Perfil ↔ competencia:** si se necesita verla o editarla en pantalla, o como llave foránea, se requiere una tabla relacional y su interfaz (cambio de modelo, no hecho).
4. **Categoría APS A–F:** es referencial y debe validarse conforme a la Ley 19.378 según función, título y habilitación.

## 8. Archivos (confirmados en el commit «feat(gpr): carga masiva cargos Codigo del Trabajo y catalogos DEMO» (rama fase13-base, sin push; SHA en `git log`))

- `apps/api/scripts/catalogos-demo/xlsx_a_json.py`: lector .xlsx → JSON (solo biblioteca estándar).
- `apps/api/scripts/catalogos-demo/GPR_DEMO_catalogos_7_parametros.json`: instantánea del Excel, con su SHA-256.
- `apps/api/scripts/catalogos-demo/carga-catalogos-demo.mjs`: importador idempotente.
- `apps/api/scripts/catalogos-demo/verifica-catalogos-demo.mjs`: 22 verificaciones + huella.
- `apps/api/scripts/catalogos-demo/evidencia/`: huellas previas de ambas etapas, trazas por registro de cada ejecución y resultados de verificación.
- Este informe.
