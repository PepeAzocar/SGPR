# APS-03 — Importación de la Matriz de Sueldos Base APS (Puchuncaví, enero y junio 2026)

| Resultado | Valor |
|---|---|
| **MATRIZ IMPORTADA** | **SÍ** (como plantilla REFERENCIAL, sin empleador) |
| **REGISTROS** | **90 / 90** (idénticos a la fuente) |
| **DUPLICADOS** | **0** (reimportación idempotente verificada en `gpr`) |
| **ESTADO** | **BORRADOR / REFERENCIAL** |
| **REMUNERACIONES HABILITADAS** | **NO** |

Fecha: 23-11-2026 · Repositorio `GPR_FASE12`, rama `fase13-base` · Base `gpr` (PostgreSQL).

> **Nota sobre APS-02.** El mandato menciona un «APS-02». En el repositorio, la documentación y la base no existe ninguna entrega con ese nombre: lo implementado son APS-01 (contención, carrera, matrices y determinación) y sus pantallas. APS-03 se construyó sobre APS-01.

---

## 1. Estado inicial (verificado)

| Elemento | Valor |
|---|---|
| HEAD | `7ead1b1` (pantallas APS-01), sin cambios pendientes en el código |
| Migraciones en `gpr` | 126 (última `20270101090000_aps01_contencion_carrera`) |
| Escalas de sueldos APS en `gpr` | 0 (ninguna matriz de carrera ni escala cargada) |
| Empleadores | `LE-001` Imaginadem SpA y `DEMO-GPR`. **Puchuncaví no existe en GPR** |
| Contratos Ley 19.378 / determinaciones | 0 / 0 |
| Servicios existentes | Mantenedor `ApsSalaryScale` + `ApsBaseSalaryScale` (APS-01), con validaciones V-01…V-15, aprobación en dos niveles y activación con acto |
| API oficial | En ejecución (PID 11360, puerto 3000, build de APS-01); **no se detuvo** |

**Restricción del modelo detectada:** toda escala exigía un empleador de GPR (`legalEntityId` obligatorio). Como Puchuncaví no existe en GPR, y el mandato prohíbe crearlo o asociar la escala a otro empleador, la importación requería una **plantilla referencial sin empleador**. Se agregó al mismo mantenedor con una migración aditiva, sin crear una matriz paralela.

## 2. Identificación de la escala y del empleador

| Campo | Valor |
|---|---|
| Denominación | ESCALA SUELDOS BASE APS — PUCHUNCAVÍ — ENERO 2026 |
| Régimen | LEY_19378 |
| Empleador de origen | Municipalidad de Puchuncaví (**no existe en GPR; no se creó ni se vinculó a otro**) |
| Categorías / niveles | A–F / 1 (superior) a 15 (inicial) |
| Moneda / jornada | CLP / 44 horas semanales |
| Fecha de referencia | 01-01-2026 |
| Versión | v1 (`id db5b1fc0-562e-45dd-bd0a-052b5aae6c56`) |
| Importada | 23-11-2026 03:32, por `importador:APS-03 (Claude Code por mandato APS-03 del usuario (23-11-2026))` |
| Huella de los 90 montos | `55a6cbbf94dc62858ac18aa13914b82136d4fa87dc8039a83909dbfc3453c8d7` |

## 3. Fuente e integridad

| Documento | Contenido verificado | SHA-256 | Tamaño |
|---|---|---|---|
| [`tsueldoss2026.pdf`](https://munipuchuncavi.cl/2.0/sitio10/pdf/transparencianew/remuneraciones/tsueldoss2026.pdf) | «ESCALA DE SUELDOS ENERO 2026 SALUD»; PDF de Excel creado el 11-02-2026; 6 bloques categoría/nivel con «SUELDO BASE» y «ASIG. APS 100%» | `884fe1241ae8116788431335904bd0092ccd8afea7883f5a5fde15f96ccc8eec` | 147.036 bytes |
| [`tsueldoss2026_2.pdf`](https://munipuchuncavi.cl/2.0/sitio10/pdf/transparencianew/remuneraciones/tsueldoss2026_2.pdf) | «ESCALA DE SUELDOS JUNIO 2026 SALUD» (creado el 08-06-2026): los 90 montos **reajustados en 1,4%** | `ca0767a5fa4989c3a6df16b13c9ed1c74b7f0863cdfc2439e0389921e7766ee5` | 145.502 bytes |
| [`tsueldoss2026_3.pdf`](https://munipuchuncavi.cl/2.0/sitio10/pdf/transparencianew/remuneraciones/tsueldoss2026_3.pdf) | Escala de sueldos base de los funcionarios **municipales** de la Contraloría (Ley 21.806, vigencia 01-06-2026, 1,4%). **No es una escala APS** | `2c4cb3d89df34cc1c72de6e7d8835652f330be641d8fa728cee252d00b725e23` | 320.208 bytes |

- **Integridad:** se extrajo el texto del PDF de enero y se compararon los 90 montos con la matriz del mandato: **90 de 90 coinciden**, sin diferencias.
- **Publicaciones posteriores:** la versión de junio 2026 existe y **no se importó** (el mandato autoriza la de enero y prohíbe reemplazarla). Queda registrada como observación en la plantilla y debe importarse como versión propia, con su vigencia, si se autoriza.
- **Vigencia efectiva y acto administrativo** de la escala de enero: no constan en el documento. Quedan pendientes de verificación antes de cualquier uso.

## 4. Los 90 registros importados (CLP, 44 horas)

| Nivel | A | B | C | D | E | F |
|---|---|---|---|---|---|---|
| 15 | 865936 | 691158 | 383553 | 355190 | 333019 | 309825 |
| 14 | 964272 | 768698 | 422121 | 387802 | 364020 | 336862 |
| 13 | 1062620 | 846238 | 460705 | 420410 | 395007 | 363896 |
| 12 | 1180618 | 939272 | 499264 | 453026 | 426010 | 390932 |
| 11 | 1278961 | 1016808 | 537846 | 495487 | 456997 | 417970 |
| 10 | 1375443 | 1094337 | 576408 | 518254 | 487993 | 445005 |
| 9 | 1475633 | 1171872 | 614987 | 550861 | 518992 | 472037 |
| 8 | 1488493 | 1249411 | 653557 | 583478 | 549981 | 499067 |
| 7 | 1642106 | 1326932 | 694472 | 618067 | 582852 | 527741 |
| 6 | 1738630 | 1404457 | 733045 | 650686 | 613849 | 554774 |
| 5 | 1835139 | 1481999 | 771610 | 681657 | 644843 | 581811 |
| 4 | 1931667 | 1559533 | 810189 | 715912 | 675830 | 608848 |
| 3 | 2028190 | 1607518 | 848755 | 736105 | 706832 | 635877 |
| 2 | 2124707 | 1683619 | 887339 | 781142 | 737825 | 662917 |
| 1 | 2197806 | 1744492 | 923564 | 811780 | 766933 | 688301 |

**Validaciones:**
- 6 categorías ✔.
- 15 niveles ✔.
- 90 valores ✔.
- Sin nulos, negativos, ceros, duplicados ni valores no enteros ✔.
- Progresión estrictamente ascendente del nivel 15 al 1 en las seis categorías ✔.
- Nivel 1 superior y nivel 15 inicial ✔.

**Observación de origen (registrada, no corregida):** en la categoría A, el paso del nivel 9 ($1.475.633) al 8 ($1.488.493) es de $12.860, frente a un promedio de $95.134 por nivel. El mismo patrón aparece en la publicación de junio.

## 5. Tablas, servicios y migración

- **Migración** `20270102090000_aps03_escalas_referenciales` (aditiva; `gpr` pasa de 126 a 127):
  - **Columnas nuevas en `ApsSalaryScale`:** `kind` (ENTIDAD/REFERENCIAL), `name`, `originEmployerName`, `currency`, `referenceDate`, `sourceUrl`, `sourceDocument`, `sourceSha256`, `importedBy`, `importedAt` e `importObservations`.
  - **Empleador opcional:** `legalEntityId` acepta nulo, y en `ApsBaseSalaryScale` también `administrativeEntityId`, pero solo para una escala REFERENCIAL (restricción CHECK).
  - **Índices únicos por contenido:** evitan duplicados también en la base.
  - **Triggers:**
    - una referencial solo la registra el importador oficial;
    - nunca sale de BORRADOR;
    - no cambia de tipo ni de empleador;
    - sus 90 montos no se modifican ni se eliminan.
- **Tablas usadas:** `ApsSalaryScale` (encabezado), `ApsBaseSalaryScale` (90 celdas) y `ApsCareerAudit` (bitácora encadenada). No se creó una matriz paralela.
- **Servicio oficial:** `ApsCareerService.importReferenceScale`.
  - Valida sin modificar montos.
  - Rechaza un empleador que exista en GPR.
  - Es idempotente y versiona: con montos distintos crea una nueva versión con sus diferencias por celda.
  - Hace una verificación posterior de 90 celdas con la misma huella. Si algo falla, revierte toda la transacción.
- **Vías de uso:**
  - Importador CLI `scripts/importar-escala-aps.mjs`: simulación por defecto; `--aplicar` exige un respaldo con SHA-256, confirmar la base y un responsable.
  - API `POST /api/aps-career/reference-scales/import` y `GET /api/aps-career/reference-scales`.
  - Pantalla **Gestión de Personas → Carrera APS → Escalas referenciales**: muestra los 90 valores, el estado, la vigencia, la versión, el empleador de origen, la fuente, la huella, el historial de versiones y las observaciones. No ofrece botones de envío ni de aprobación.
- **Fuente versionada en el repositorio:** `docs/carrera_aps/fuentes/escala_sueldos_aps_puchuncavi_2026-01.csv` y `.json`.

## 6. Integración con la carrera funcionaria y con la Asignación de Atención Primaria

- La relación técnica no cambia: **categoría aprobada + nivel aprobado + escala del empleador APROBADA y ACTIVA + jornada = sueldo base aplicable**.
- Una plantilla referencial **nunca** entra en ese cálculo:
  - no es de un empleador de GPR;
  - el listado de escalas de empleadores la excluye;
  - no puede activarse.
- No se usaron tramos de puntaje de La Pintana ni de ningún otro municipio. Las matrices de puntajes y de sueldos siguen siendo independientes.
- **Asignación de Atención Primaria:** no se importaron montos. El sistema la sigue calculando como el 100% del sueldo base aplicable, sin un haber duplicado.

## 7. Pruebas ejecutadas (copias aisladas `gpr_tmp_*`, nunca contratos reales)

| Prueba | Resultado |
|---|---|
| Unitarias API (incluye `aps-import.spec.ts`: 90 valores, anomalía, huella, estructura inválida y progresión) | **946 / 946** |
| `test/aps03.functional.mjs` (CLI y API; 90/90; integridad; idempotencia; versionamiento con diferencias; restricción de empleador; empresa no creada; inmutabilidad por triggers; bloqueo de envío y activación; listados; integridad de datos protegidos) | **46 / 46** |
| `test/aps01.functional.mjs` sobre la **misma copia** con la plantilla importada (nivel aprobado, sueldo base, asignación 100%, ficha APS) | **124 / 124** |
| Nómina Código del Trabajo (`nomina-ct`, ciclo) | 21 / 21; **sin diferencias de cálculo** respecto de la línea base anterior a APS-01 |
| CONTAB-02 | 98 / 99: la misma **falla preexistente** documentada en APS-01 (espera la versión 2 del preasiento y obtiene la 3). Sin alteraciones contables nuevas |
| MREG-05 (regímenes) | 65 / 65 |
| Reversión `REVERTIR_APS03.sql` (copia en 126 → 127 → importación → reversión) | Esquema **idéntico**; datos idénticos salvo 1 asiento de la bitácora APS, que se conserva a propósito |
| Verificación visual (copia, API de prueba, Vite) | Pestaña «Escalas referenciales» con v1 y v2, 90 valores, fuente, huellas y observaciones; sin errores de consola |

**Defectos encontrados y corregidos durante las pruebas:**
- Variable PL/pgSQL `kind` ambigua con la columna: la importación se revirtió completa, como se esperaba.
- Dato de prueba del acto con un campo demasiado corto.

## 8. Despliegue en `gpr`

| Paso | Resultado |
|---|---|
| Respaldo previo | `C:\Respaldos_GPR\gpr_pre_aps03_despliegue_20261123_0030.dump`, SHA-256 `5a6fdd3adde81cfbc6aa5e6248c325bccd172c0dd750b638a49e7c9fd3a1885a`, `sha256sum -c` OK, 375 tablas con datos |
| API compilada anterior | `C:\Respaldos_GPR\dist_7ead1b1_20261123` |
| Migración | `prisma migrate deploy`: `gpr` en **127** |
| Build | `nest build` en `apps\api\dist` |
| Importación | Simulación → `--aplicar` → **IMPORTADA v1 (BORRADOR / REFERENCIAL)**; reejecución → **SIN CAMBIOS** |
| Verificación (solo lectura) | 1 plantilla; 90/90 montos idénticos al CSV; 90 combinaciones distintas; sin empleador; 44 h; 0 escalas de empleador; 2 empresas (sin Puchuncaví); 0 contratos APS; 0 determinaciones; 1 asiento de bitácora |
| Push remoto | No |

**Incidencia de respaldo (corregida):** el importador nombraba su respaldo por minuto, y la reejecución de idempotencia, ocurrida en el mismo minuto, **sobrescribió** el respaldo previo a la importación. Por eso `gpr_pre_aps03_importacion_20261123_0332.dump` contiene `gpr` *después* de importar. El estado previo está cubierto por `gpr_pre_aps03_despliegue_20261123_0030.dump` más la migración, que no carga datos. El script ya usa segundos y se niega a sobrescribir un respaldo existente.

**API en ejecución:** la API oficial (PID 11360) sigue con la build anterior. La pestaña «Escalas referenciales» y los nuevos endpoints funcionarán **al reiniciarla**. Los datos ya están en `gpr`.

**Reversión:**
1. Detener la API.
2. Ejecutar `psql -d gpr -v ON_ERROR_STOP=1 -1 -f C:\Respaldos_GPR\REVERTIR_APS03.sql`, que elimina las plantillas referenciales y revierte la migración.
3. Restaurar `dist_7ead1b1_20261123`.
4. Hacer `git revert` de los commits de APS-03.

## 9. Commits

- `c0429f6` feat(gpr): APS-03 escalas de sueldos APS referenciales e importador oficial.
- Commit de este informe y de la corrección del nombre del respaldo del importador.

## 10. Estado final, observaciones y pendientes

- La escala de enero 2026 de Puchuncaví está en `gpr` como **plantilla REFERENCIAL en BORRADOR**, con su fuente, huella y observaciones. **No habilita remuneraciones ni cálculos.**
- **Para usarla en remuneraciones** sería necesario:
  1. que exista en GPR el empleador destinatario correcto, con naturaleza jurídica municipal y acto de creación;
  2. registrar la escala como versión **de ese empleador**: no se «promueve» una referencial;
  3. confirmar la versión salarial aplicable (enero o junio 2026, Ley 21.806) y su vigencia efectiva;
  4. contar con el acuerdo del Concejo y el decreto;
  5. tener aprobados el SBMN y los parámetros APS;
  6. tener la matriz de puntajes **del mismo empleador**;
  7. completar la validación técnica, la aprobación en dos niveles y el control de remuneraciones;
  8. resolver PVJ-13 antes de cualquier pago.
- **Escala de junio 2026:** importada el 23-11-2026 por autorización del usuario, como plantilla propia (ver §11). La de enero no se modificó.
- **Observación de origen:** categoría A, paso del nivel 9 al 8 = $12.860. Conviene consultarla al municipio emisor.

---

## 11. Addendum — Escala de junio 2026 (importada el 23-11-2026)

| Resultado | Valor |
|---|---|
| **MATRIZ IMPORTADA** | **SÍ** — «ESCALA SUELDOS BASE APS — PUCHUNCAVÍ — JUNIO 2026», v1, id `9965972d-096a-4c7e-9ddf-bd9a5e4ea42f` |
| **REGISTROS** | **90 / 90** (idénticos a la fuente) |
| **DUPLICADOS** | **0** (la simulación posterior confirma que no se crearía otra versión) |
| **ESTADO** | **BORRADOR / REFERENCIAL**, sin empleador |
| **REMUNERACIONES HABILITADAS** | **NO** |

- **Autorización:** el usuario la pidió expresamente el 23-11-2026, tras haber respondido primero «No por ahora».
- **Fuente:** `tsueldoss2026_2.pdf`, descargado de nuevo el 23-11-2026. Datos del documento:
  - SHA-256 `ca0767a5fa4989c3a6df16b13c9ed1c74b7f0863cdfc2439e0389921e7766ee5`, idéntico al registrado en la importación de enero;
  - 145.502 bytes;
  - creado el 08-06-2026.
- **Datos versionados:** los 90 montos están en `docs/carrera_aps/fuentes/escala_sueldos_aps_puchuncavi_2026-06.csv` y los metadatos en `docs/carrera_aps/fuentes/escala_sueldos_aps_puchuncavi_2026-06.json`.
- **Por qué una plantilla propia y no una v2 de enero:** cada escala corresponde a una vigencia distinta. Fechas de referencia:
  - enero: 01-01-2026;
  - junio: 01-06-2026.

  Ninguna reemplaza a la otra: `supersedesId` queda vacío en ambas. La de enero conserva su id, sus 90 montos y su huella `55a6cbbf…`. La de junio tiene la huella `61802d79…`.
- **Relación con enero:** cada monto equivale a enero × 1,014.
  - La razón va de 1,013997 a 1,014004.
  - 65 de los 90 montos coinciden con el redondeo exacto. Los otros 25 difieren en ±$1, lo que se atribuye al redondeo de la fuente.
  - Se importaron los montos publicados, sin corregir ninguno.
- **Observación de origen (heredada):** en la categoría A, el paso del nivel 9 ($1.496.293) al 8 ($1.509.332) es de $13.039, frente a un promedio de $96.465.
- **Respaldo previo:** `C:\Respaldos_GPR\gpr_pre_aps03_importacion_20261123_103634.dump`.
  - SHA-256 `cb5d3297c9c18ac8d5fd0b8a62d85e2cdc755fa595cb6b74ff11f556b088fcf4`.
  - `sha256sum -c` dio OK.
  - El informe JSON está en `C:\Respaldos_GPR\importacion_aps03\`.
- **Verificación posterior:**
  - las dos plantillas tienen 90 celdas, que coinciden 90/90 con su CSV;
  - no hay escalas de empleador;
  - `gpr` sigue con 127 migraciones;
  - no hubo cambios de código ni de esquema.
- **Reversión solo de junio:** restaurar el respaldo anterior. Las guardas de la base impiden borrar una plantilla referencial por la aplicación, así que no hay otra vía. `REVERTIR_APS03.sql` elimina **ambas** plantillas.
- **Pendiente:** acreditar la vigencia efectiva, el acto administrativo y su relación con el reajuste de la Ley 21.806.
