# CIERRE-DEMO — Cierre de los tres regímenes de cargos DEMO en GPR

**Fecha:** 16-11-2026 (hora de Chile)
**Base:** `gpr` (PostgreSQL 18 local)
**Empresa:** DEMO-GPR, ID `cmwfmv0ey00052cueypv6s0h9`
**Commits anteriores:** `853fce8` (las tres cargas). Este cierre agrega la corrección de vigencias de Salud y las herramientas de verificación.

| Fase | Estado |
|---|---|
| Datos | Verificados |
| Corrección de vigencias de Salud | Probada en copia aislada y aplicada |
| Integridad | Verificada |
| Revisión visual | **Pendiente:** el panel del navegador no tiene una sesión iniciada por el usuario (sección 6) |

## 1. Registros existentes por régimen

| Régimen | Lote | Cargos | Condicionados | Catálogos propios | Cargo–competencia | Cargo–formación | Llaves (5 por cargo) |
|---|---|---:|---:|---:|---:|---:|---:|
| Salud (Ley 19.378, referencial) | CAT-DEMO | 37 | — (categoría APS solo referencial) | 310 | 338 | 37 | 185 |
| Estatuto Docente (Ley 19.070) | DOC-19070 | 44 | 14 | 195 (+10 reutilizados) | 431 | 92 | 220 |
| Código del Trabajo | CT-DEMO | 98 | 15 (11 Educación y 4 Salud) | 298 (+34 reutilizados) | 882 | 101 | 490 |
| **Total** | | **179** | **29** | **803** | **1.651** | **230** | **895** |

**Estado y vigencias:**
- Los 179 cargos están activos, con vigencia del 01/01/2026 al 31/12/9999.
- Los 803 catálogos están en DEMO, activos y con la misma vigencia.
- Cada cargo tiene sus 5 llaves (familia, clasificación, nivel, categoría y perfil), todas de DEMO y activas, sin vínculos a otras empresas.

**Separación de regímenes:** cada cargo lleva su marca en la descripción, para buscarlo y distinguirlo en el mantenedor:

| Régimen | Marca en la descripción |
|---|---|
| Salud | «Categoría APS referencial … Ley 19.378» |
| Docentes | «[DEMO · Ley 19.070 (DFL 1/1996) · Función … · Aplicabilidad …]» |
| Código del Trabajo | «[DEMO · Código del Trabajo (propuesto) · Área … · Aplicabilidad …]» |

El perfil de cada cargo guarda además en `attributes.cargoReferencia` el régimen, la aplicabilidad y las condiciones legales.

**Descartados:** los 5 cargos del Código del Trabajo con denominación coincidente y sus perfiles no existen en la base, por decisión del responsable. Son `DEMO-ANALR`, `DEMO-GUARS`, `DEMO-ADMIS`, `DEMO-AASEO`, `DEMO-CONDA` y los perfiles `DEMO-P…`.

## 2. Corrección de vigencias de Salud

| Paso | Detalle |
|---|---|
| Respaldo previo | `GPR_RESPALDOS_B0_20261020\gpr_pre_vigsalud_20261116_234048_pg18.backup`, SHA-256 `87507972f9973202bca8ad051cbf1c4a872f3b6ca9e11cf3182a4498432b0288`, 352 tablas |
| Ensayo en copia aislada (`gpr_tmp_vigsalud`, ya eliminada) | Simulación con ROLLBACK, aplicación (37 actualizados), reejecución (0 actualizados) e integridad completa 26/26 |
| Aplicación en `gpr` | 37 cargos: «Vigente hasta» pasó de *sin término* a **31/12/9999**. «Vigente desde» se mantiene en 01/01/2026 y el estado en Activo. |
| Bitácora | 37 MODIFICACION en `MasterDataHistory`, cada una con un único cambio `effectiveTo: null → 9999-12-31T00:00:00`. Actor: `CIERRE-DEMO corrección de vigencia (operación autorizada por el responsable GPR)`. |
| Controles en la transacción | Ninguna otra columna de los 37 cargos cambió (comparación por huella de todas las columnas, salvo vigencia hasta y auditoría). Tampoco cambiaron otros cargos, asociaciones ni catálogos; si algo hubiera cambiado, la transacción se revertía. |
| Script | `apps/api/scripts/catalogos-demo/corrige-vigencia-cargos-salud.mjs`. Exige que el cargo haya sido creado por la carga de Salud, que esté Activo y que su vigencia empiece el 01/01/2026; si no, aborta sin escribir. Es idempotente. |

## 3. Pruebas ejecutadas

| Prueba | Resultado |
|---|---|
| Verificador de Salud (`verifica-catalogos-demo.mjs`) | 25/25 |
| Verificador de Docentes (`verifica-cargos-docentes-19070.mjs`) | 27/27 |
| Verificador del Código del Trabajo (`verifica-cargos-codigo-trabajo.mjs`) | 26/26 |
| Los tres verificadores contra la referencia previa a la corrección | Solo cambian `MasterDataHistory` (las 37 entradas de la corrección) y, en Docentes y Código del Trabajo, `Cargo` (la vigencia corregida). Es el efecto esperado y nada más. |
| Integridad conjunta (`integridad-regimenes-demo.mjs`) | 26/26 (detalle abajo) |
| Regresión API (vitest) | 819/819 |
| Pruebas web (vitest) | 25/25 |
| E2E HTTP `master-data.functional.mjs` (antes del commit `853fce8`, sobre una copia con las cargas) | 62/62. La corrección de vigencia no cambia código del producto. |

**Detalle de la integridad conjunta.** Restauré tres respaldos verificados por SHA-256 en copias temporales, ya eliminadas:

| Respaldo | Estado que representa |
|---|---|
| `gpr_pre_catdemo` | Antes de cualquier carga DEMO |
| `gpr_pre_doc19070` | Después de Salud |
| `gpr_pre_ctdemo` | Después de Docentes |

Contra ellos comprobé:
- **Salud:** sus filas (catálogos, cargos, asociaciones y bitácora) están idénticas al estado posterior a su carga, salvo la vigencia corregida.
- **Docentes:** sus filas están idénticas al estado posterior a su carga. Es la verificación de integridad docente con referencia posterior a la carga conjunta.
- **Resto de la base:** las 351 tablas restantes, sin las filas de los tres lotes ni la corrección, están idénticas al estado anterior a toda carga DEMO. Incluye Imaginadem, contratos, nómina, liquidaciones, LRE/PREVIRED, honorarios, finiquitos, bancos, roles, permisos y usuarios.
- **`dp_acceso`:** se revisa aparte (sección 5).

**Referencias para comparaciones futuras:** `evidencia/huella_gpr_post_conjunta.json` (huella completa) y `evidencia/huella_{salud,doc19070,ct}_gpr_post_correccion.json`.

## 4. Correcciones de código (este cierre)

| Archivo | Corrección |
|---|---|
| `scripts/catalogos-demo/verifica-catalogos-demo.mjs` | **Prueba 9:** contaba todos los catálogos activos de DEMO. Desde las matrices de Docentes y del Código del Trabajo daba una falla falsa (por ejemplo, 53 familias = 18 + 14 + 21). Ahora cuenta solo los códigos del archivo de Salud. **Huella:** excluye las dos columnas volátiles de `IntegrationEvent` (`updatedAt` y `nextAttemptAt`), igual que los otros dos verificadores. |
| `scripts/catalogos-demo/integridad-regimenes-demo.mjs` | Nuevo, solo lectura: la verificación integral por régimen y frente al estado original. |
| `scripts/catalogos-demo/corrige-vigencia-cargos-salud.mjs` | Nuevo: la corrección de vigencias (sección 2). |
| Producto (API y web) y migraciones | Sin cambios |

## 5. Revisión de las 6 entradas nuevas de `dp_acceso`

Las revisé solo leyendo; no borré ni modifiqué la bitácora.

| Hora local (16-11) | Usuario | Operación | IP |
|---|---|---|---|
| 20:20:58 (4 entradas) | admin@gpr.local | CONSULTA `/api/employees` (×2) y `/api/contracts` (×2) | ::1 |
| 23:34:42 (2 entradas) | admin@gpr.local | CONSULTA `/api/employees` (×2) | ::1 |

**Conclusión: corresponden a una sesión autorizada.**
- **Inicio de sesión:** `SecurityAuditLog` registra `LOGIN_PRIMER_FACTOR` a las 19:00 y `LOGIN_OK` a las 19:02 para `admin@gpr.local`, desde `::1`, con factores `pwd` y `otp`.
- **Duración:** la sesión dura 8 horas (`JWT_EXPIRES_IN`), y las 6 consultas caen dentro de ese periodo.
- **Sin otros eventos:** no hay intentos fallidos ni otros inicios de sesión posteriores.
- **Tipo de operación:** son solo lecturas de listados, sin escrituras.

**Origen:** el panel del navegador de Claude no tiene sesión iniciada, y abrirlo no genera entradas; lo comprobé y `dp_acceso` siguió en 214 filas. Las consultas provienen del cliente donde el usuario inició sesión, en el mismo equipo. Las 208 entradas anteriores están intactas.

## 6. Revisión visual

**Pendiente.** El panel del navegador de esta sesión muestra la pantalla de inicio de sesión. No se pidieron ni ingresaron credenciales ni códigos MFA.

La sesión válida de `admin@gpr.local` (iniciada a las 19:02, hasta las 03:02) está en otro navegador. Para completar la revisión hay dos caminos:
- Que el usuario inicie sesión en el panel del navegador de la aplicación Claude.
- Que autorice usar su Chrome mediante la extensión Claude in Chrome.

Mientras tanto, la visibilidad está verificada con las mismas consultas que usan los endpoints de los mantenedores:
- Desplegables por tipo, empresa y estado.
- Búsqueda de cargos por código y denominación.
- La prueba E2E HTTP con permisos reales (62/62).

## 7. Pendientes

1. **Revisión visual** con una sesión iniciada por el usuario (sección 6).
2. **Validaciones jurídicas** de cada matriz; ver sus informes:
   - `CAT-DEMO_carga_7_catalogos_informe.md`
   - `DOC-19070_cargos_estatuto_docente_informe.md`
   - `CT-DEMO_cargos_codigo_del_trabajo_informe.md`
3. **Sin push:** los commits están solo en la rama local `fase13-base`.
