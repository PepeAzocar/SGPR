# Cierre 2026-12-01 — Posiciones, Profesiones y menú de mantenedores

Desarrollos cerrados: **UI-01** (menú por módulos), **UBF-01** (acceso Ubicaciones Físicas), **REG-POS** (selector de
regímenes laborales permitidos), **PROF-ESP-01** (asociación profesión ↔ especialidad) y **POS-SUP** (accesos a
Posiciones superiores). Rama `fase13-base`.

## 1. Commits

| Commit | Requerimiento | Contenido |
|---|---|---|
| `18a7441` | UI-01 | Menú por módulos, inicio por niveles (`homeModules.ts`), `styles/design-system.css`, íconos |
| `299c98f` | UBF-01 | Fila «Ubicaciones Físicas» del concentrador → mantenedor WORKPLACE existente |
| `ab2be11` | REG-POS | `CheckList`, reglas y validación de regímenes (API y web), `test/regpos.functional.mjs` |
| `a66b8a3` | PROF-ESP-01 | Migración 20270105090000, API `/profession-specialties`, pestaña de asociaciones, filtro y compatibilidad en Posiciones, `test/profesp.functional.mjs` |
| `e955a59` | POS-SUP | «+ Nuevo»/«Ver» de Posición superior con pila de formularios, `parentCandidates`, fila «Posiciones superiores», `test/possup.functional.mjs` |

Los archivos compartidos por varios requerimientos (`PositionsPage.tsx`, `positionRules.ts`, `position-rules.ts`,
`positions.service.ts`, sus pruebas y `SystemParametersPage.tsx`) se registraron en versiones intermedias, de modo que
cada commit contiene solo su requerimiento. Cada etapa se compiló y probó por separado:

| Etapa | Web (tsc / vitest) | API (tsc / vitest) |
|---|---|---|
| UI-01 + UBF-01 + REG-POS | OK / 82 | OK / 988 |
| + PROF-ESP-01 | OK / 84 | OK / 999 |
| + POS-SUP (final) | OK / 87 | OK / 999 |

## 2. Despliegue en la base oficial `gpr`

- Migración **130** `20270105090000_profesp01_profesion_especialidad` aplicada el 2026-12-01 a las 14:05; API oficial
  (puerto 3000, `apps/api/dist`) recompilada y reiniciada. REG-POS se desplegó antes, a las 13:05, sin migración.
- Carga inicial: **926 asociaciones**, una por especialidad. Cada una replica la profesión principal (`parentId`), el
  estado y la vigencia, y tiene 926 registros `CREACION` en el historial.

## 3. Verificación posterior al despliegue

### Integridad

- **Comparación con el respaldo previo.** El respaldo se restauró en una copia y se comparó tabla por tabla (filas y
  huella md5) con `gpr`. Solo cambiaron:
  - `_prisma_migrations`: 129 → 130.
  - `MasterDataHistory`: 2490 → 3416 (+926 registros iniciales).
  - Tabla nueva `ProfessionSpecialty` (926).
  - `IntegrationEvent`: solo `updatedAt` de un evento retenido, que el procesador de integración actualiza
    periódicamente. Ajeno al despliegue.
- **Catálogo y posiciones.** El catálogo de profesiones y especialidades, las 16 posiciones y sus requisitos,
  regímenes, versiones y distribución de costos son idénticos al respaldo.
- **Asociaciones originales.** Las 926 conservan su autoría de migración y no se han modificado (`createdAt = updatedAt`).
  Ninguna especialidad queda sin su asociación.
- **DEMO-POS-SG-001 Secretario/a General.** Huella idéntica al respaldo, antes y después de las pruebas de pantalla.
  Se conservan:
  - 15 versiones;
  - 9 requisitos (5 profesiones, 1 especialidad y 3 habilitaciones);
  - régimen Código del Trabajo;
  - raíz, sin posición superior;
  - presupuesto 72.000.000;
  - cargo DEMO-GEREG.
- **Especialidades duplicadas.** No se fusionaron ni eliminaron: siguen 120 nombres repetidos, para un requerimiento
  independiente.

### Pruebas autenticadas en la API oficial

16/16. Solo lecturas y escrituras que la API rechaza por validación; al final, conteos y huellas idénticos:
- Listado de asociaciones: 926.
- Catálogo con profesiones asociadas y filtro por profesión; historial de una asociación.
- Rechazo de duplicados, de tipo incorrecto y de alcance inválido.
- Detalle de SG-001, con `laborRegimesInUse` y sus 9 requisitos.
- Rechazo de «propia superior».
- Rechazo de una especialidad sin profesión asociada.

### Pantallas en `localhost:5173` contra la API oficial

Sin guardar en la base real.
- **Selector de especialidades.** La pantalla obtiene `/profession-specialties` (200) y usa las asociaciones reales; el
  respaldo por profesión principal solo se activa si esa llamada falla. Para SG-001 ofrece las 35 especialidades que
  calcula la API.
- **Formulario de Posiciones.** Funcionan:
  - «+ Nuevo» y «Cancelar y volver» de la posición superior, que recupera los datos sin guardar;
  - «Ver» deshabilitado en una posición raíz;
  - «Ver» del cargo;
  - casillas de regímenes;
  - «Cancelar» del formulario.
- **Utilidades.** En Parámetros del sistema → «Cargos, posiciones y profesiones» están «Ubicaciones Físicas»
  (`/position-catalogs?tab=WORKPLACE`), «Posiciones superiores» (`/positions`) y Profesiones y Especialidades
  (`/professions`).
- **«Guardar».** Se ejercitó en copias aisladas, nunca en `gpr`: creación de asociación, «+ Nuevo» con guardado (la
  superior creada queda seleccionada), modificación de la superior y casillas de regímenes guardadas y recuperadas.

### Regresión funcional

Sobre una copia de `gpr` posterior al despliegue, con la API oficial compilada:

| Suite | Resultado |
|---|---|
| `profesp.functional.mjs` | 47/47 |
| `possup.functional.mjs` | 18/18 |
| `regpos.functional.mjs` | 34/34 |
| `mnt01-cierre.functional.mjs` | 68/68 |
| `pos04.functional.mjs` | 45/47 (2 fallas preexistentes) |
| `imp-profesiones.functional.mjs` | 27/28 (1 falla preexistente) |

**Fallas preexistentes.** Las tres se reproducen igual con la API anterior; se deben a cambios en los datos, no al
código:
1. **POS-04, «usuario de otra empresa no consulta SG-001: 403».** La prueba busca la posición de código `SG-001`, que
   ya no existe en `gpr`; la posición de la empresa de demostración es `DEMO-POS-SG-001`. La consulta va a un id
   indefinido y responde 404 en lugar de 403.
2. **POS-04, «Establecimiento y Lugar de prestación se conservan».** Misma causa: sin `SG-001`, la lectura de control
   no devuelve fila.
3. **IMP-PROF-01, «ninguna posición o colaborador recibió especialidades importadas».** El 2026-12-01 a las 13:19,
   `admin@gpr.local` configuró en DEMO-POS-SG-001 (versión 15) requisitos con 5 profesiones y 1 especialidad del
   catálogo importado. La aserción supone un catálogo aún sin uso. Es configuración legítima del usuario.

Corregirlas exige actualizar las pruebas a los datos vigentes, lo que queda fuera de este cierre.

## 4. Respaldos

| Respaldo | Ubicación | Verificación |
|---|---|---|
| Base `gpr` previa a la migración 130 | `C:\Respaldos_GPR\gpr_pre_profesp_20261201_140531.dump` | Índice legible; restaurado íntegro en copia (376 tablas). SHA-256 `5c50c10b57bd00dd5b70e898007b07820de07bf867db534353300e91093ce710` |
| API previa a PROF-ESP-01 | `C:\Respaldos_GPR\dist_pre_profesp_20261201_140531` | `main.js` presente; sin el servicio de asociaciones |
| API previa a REG-POS | `C:\Respaldos_GPR\dist_pre_regpos_20261201_130443` | `main.js` presente |
| Reversión dirigida | `C:\Respaldos_GPR\REVERTIR_PROFESP01.sql` | Probada en copia: deja 129 migraciones, sin tabla ni funciones; la migración se reaplica sin errores |

## 5. Procedimiento de rollback

**A. Retirar solo PROF-ESP-01, conservando los datos posteriores.**
1. Respaldar `gpr`: `pg_dump -Fc -f C:\Respaldos_GPR\gpr_pre_rollback_<fecha>.dump`.
2. Detener la API oficial: cerrar su ventana `cmd`.
3. Ejecutar `psql <gpr> -f C:\Respaldos_GPR\REVERTIR_PROFESP01.sql`. Elimina la tabla, los triggers, las funciones y el
   registro de la migración. El catálogo no se toca y el historial se conserva.
4. Reemplazar `apps/api/dist` por `C:\Respaldos_GPR\dist_pre_profesp_20261201_140531` y reiniciar la API
   (`node --enable-source-maps .\dist\main`).
5. Frontend: sin la ruta nueva, el selector de especialidades usa la profesión principal automáticamente. Si además
   se quiere retirar la interfaz, revertir `a66b8a3` (y `e955a59` si corresponde) con `git revert`.

**B. Restauración completa de la base al estado previo a la migración 130.** Descarta todo lo registrado después de
las 14:05 del 2026-12-01.
1. Detener la API y respaldar el estado actual.
2. `pg_restore --clean --if-exists -d <gpr> C:\Respaldos_GPR\gpr_pre_profesp_20261201_140531.dump`.
3. Restaurar `dist_pre_profesp_20261201_140531` y reiniciar la API.

**C. REG-POS (sin migración).** Restaurar `dist_pre_regpos_20261201_130443` y revertir `ab2be11`.

## 6. Fuera de los commits (estado final del repositorio)

Se dejaron sin registrar a propósito, por ser ajenos a estos desarrollos o artefactos locales:
- `apps/api/tsconfig.build.tsbuildinfo`: artefacto de compilación, modificado.
- Carpetas `apps/api/dist_acum/` y `apps/api/dist_aps/`: compilaciones de prueba de otros trabajos.
- `apps/api/q-tmp.cjs`: script temporal.
- IMP-PROF-01: `apps/api/scripts/importar-profesiones-especialidades.mjs`, `apps/api/test/imp-profesiones.functional.mjs`
  y `docs/catalogos/IMP-PROF-01_*`. Es otro requerimiento, no incluido en este alcance.
- `AMBIENTE_DEMO/*.txt`, `EJECUTAR_GPR_FASE12.bat`, `INSTALAR_GPR_FASE12.ps1`, `LEEME.txt`, `RECUPERAR_CLAVE_ADMIN.bat`,
  `ESTADO_GPR.md` y los documentos sueltos de `docs/` (evaluaciones, contratos, imágenes, APS-IND, informes PDF de
  prueba, prompts, seguridad).
