# MNT-01 — Mantenedores de datos maestros y parámetros del sistema

Fecha: 2026-11-14 · Rama `fase13-base` · Commits `8767d5e` (corrección previa ORG-DEL, base de mensajes de error) y `abace23` (MNT-01).

## 1. Resultado

GPR administra sus 57 mantenedores de datos maestros desde la interfaz con un mismo componente (`OrgMaintainerPage`), ahora con: crear, consultar, modificar, eliminar definitivamente (con verificación de dependencias), desactivar/reactivar, vigencias, búsqueda, filtros (estado, vigencia, empresa), orden, paginación, exportación Excel/CSV/PDF filtrada, importación Excel con plantilla y vista previa, bitácora por registro y bitácora de cargas.

Acceso adicional y centralizado: **Utilidades → Parámetros del sistema → Mantenedores y parámetros** (`/system-parameters`), por área, con la matriz de operaciones que el usuario puede ejercer y el acceso al MISMO mantenedor de su menú original.

## 2. Matriz de resultados

| Mantenedor | Área | Ubicación (además de Parámetros → Mantenedores y parámetros) | Estado | Crear | Consultar | Modificar | Eliminar | Desactivar | Importar | Exportar | Permisos | Pruebas |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Cargos | Estructura organizacional | Gestión de Personas → Estructura Organizacional (/cargos) | Ampliado | Sí | Sí | Sí | Sí (análisis de impacto) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.org.* | Funcional + unitarias |
| Centros de costo | Estructura organizacional | Gestión de Personas → Estructura Organizacional (/cost-centers) | Ampliado | Sí | Sí | Sí | Sí (análisis de impacto) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.org.* | Funcional + unitarias |
| Bandas salariales | Estructura organizacional | Gestión de Personas → Estructura Organizacional (/salary-bands) | Ampliado | Sí | Sí | Sí | Sí (nuevo, con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.org.* | Unitarias + componente común probado |
| Unidades de negocio | Estructura organizacional | Gestión de Personas → Estructura Organizacional (/business-units) | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.org.* | Unitarias + componente común probado |
| Divisiones | Estructura organizacional | Gestión de Personas → Estructura Organizacional (/divisions) | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.org.* | Unitarias + componente común probado |
| Entidades legales (empresas) | Estructura organizacional | Gestión de Personas → Estructura Organizacional (/legal-entities) | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | No aplica | Sí (Excel, CSV, PDF) | masterdata.org.* + masterdata.sensitive | Unitarias + componente común probado |
| Familias ocupacionales | Cargos, posiciones y profesiones | Utilidades → Define compañía → Catálogos de posiciones | Ampliado | Sí | Sí | Sí | Sí (nuevo, con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.positions.* | Funcional + unitarias |
| Clasificaciones de cargo | Cargos, posiciones y profesiones | Utilidades → Define compañía → Catálogos de posiciones | Ampliado | Sí | Sí | Sí | Sí (nuevo, con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.positions.* | Funcional + unitarias |
| Niveles de responsabilidad | Cargos, posiciones y profesiones | Utilidades → Define compañía → Catálogos de posiciones | Ampliado | Sí | Sí | Sí | Sí (nuevo, con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.positions.* | Funcional + unitarias |
| Categorías profesionales | Cargos, posiciones y profesiones | Gestión de Personas → Estructura Organizacional (/professions) | Ampliado | Sí | Sí | Sí | Sí (nuevo, con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.positions.* | Funcional + unitarias |
| Perfiles de competencias | Cargos, posiciones y profesiones | Utilidades → Define compañía → Catálogos de posiciones | Ampliado | Sí | Sí | Sí | Sí (nuevo, con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.positions.* | Funcional + unitarias |
| Competencias | Cargos, posiciones y profesiones | Utilidades → Define compañía → Catálogos de posiciones | Nuevo | Sí | Sí | Sí | Sí (nuevo, con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.positions.* | Funcional + unitarias |
| Requisitos de formación | Cargos, posiciones y profesiones | Utilidades → Define compañía → Catálogos de posiciones | Nuevo | Sí | Sí | Sí | Sí (nuevo, con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.positions.* | Funcional + unitarias |
| Tipos de posición | Cargos, posiciones y profesiones | Utilidades → Define compañía → Catálogos de posiciones | Ampliado | Sí | Sí | Sí | Sí (nuevo, con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.positions.* | Funcional + unitarias |
| Niveles jerárquicos | Cargos, posiciones y profesiones | Utilidades → Define compañía → Catálogos de posiciones | Ampliado | Sí | Sí | Sí | Sí (nuevo, con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.positions.* | Funcional + unitarias |
| Grados o clasificaciones | Cargos, posiciones y profesiones | Utilidades → Define compañía → Catálogos de posiciones | Ampliado | Sí | Sí | Sí | Sí (nuevo, con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.positions.* | Funcional + unitarias |
| Modalidades de jornada | Cargos, posiciones y profesiones | Utilidades → Define compañía → Catálogos de posiciones | Ampliado | Sí | Sí | Sí | Sí (nuevo, con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.positions.* | Funcional + unitarias |
| Estados administrativos | Cargos, posiciones y profesiones | Utilidades → Define compañía → Catálogos de posiciones | Ampliado | Sí | Sí | Sí | Sí (nuevo, con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.positions.* | Funcional + unitarias |
| Estados presupuestarios | Cargos, posiciones y profesiones | Utilidades → Define compañía → Catálogos de posiciones | Ampliado | Sí | Sí | Sí | Sí (nuevo, con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.positions.* | Funcional + unitarias |
| Profesiones | Cargos, posiciones y profesiones | Gestión de Personas → Estructura Organizacional (/professions) | Ampliado | Sí | Sí | Sí | Sí (nuevo, con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.positions.* | Funcional + unitarias |
| Especialidades profesionales | Cargos, posiciones y profesiones | Gestión de Personas → Estructura Organizacional (/professions) | Ampliado | Sí | Sí | Sí | Sí (nuevo, con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.positions.* | Funcional + unitarias |
| Requisitos y habilitaciones profesionales | Cargos, posiciones y profesiones | Gestión de Personas → Estructura Organizacional (/professions) | Ampliado | Sí | Sí | Sí | Sí (nuevo, con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.positions.* | Funcional + unitarias |
| Establecimientos y lugares de trabajo | Cargos, posiciones y profesiones | Utilidades → Define compañía → Catálogos de posiciones | Ampliado | Sí | Sí | Sí | Sí (análisis de impacto) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.positions.* | Funcional + unitarias |
| Regímenes jurídicos | Personas, contratos y movimientos | Utilidades → Parámetros → Catálogos | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | No aplica | Sí (Excel, CSV, PDF) | masterdata.people.* + masterdata.sensitive | Unitarias + componente común probado |
| Tipos y modalidades de contrato | Personas, contratos y movimientos | Utilidades → Parámetros → Catálogos | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.people.* | Unitarias + componente común probado |
| Estamentos (clasificación por régimen) | Personas, contratos y movimientos | Utilidades → Parámetros → Catálogos | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.people.* | Unitarias + componente común probado |
| Tipos de evento (movimientos de personal) | Personas, contratos y movimientos | Utilidades → Parámetros → Catálogos | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.people.* | Unitarias + componente común probado |
| Motivos de movimientos de personal | Personas, contratos y movimientos | Utilidades → Parámetros → Catálogos | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.people.* | Unitarias + componente común probado |
| Tipos de anexo de contrato | Personas, contratos y movimientos | Utilidades → Parámetros → Catálogos | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.people.* | Unitarias + componente común probado |
| Tipos de domicilio | Personas, contratos y movimientos | Utilidades → Parámetros → Catálogos | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.people.* | Unitarias + componente común probado |
| Tipos de teléfono | Personas, contratos y movimientos | Utilidades → Parámetros → Catálogos | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.people.* | Unitarias + componente común probado |
| AFP | Instituciones previsionales y de salud | Utilidades → Parámetros → Catálogos | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | No aplica | Sí (Excel, CSV, PDF) | masterdata.social.* + masterdata.sensitive | Unitarias + componente común probado |
| Instituciones de salud | Instituciones previsionales y de salud | Utilidades → Parámetros → Catálogos | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | No aplica | Sí (Excel, CSV, PDF) | masterdata.social.* + masterdata.sensitive | Unitarias + componente común probado |
| Mutualidades | Instituciones previsionales y de salud | Utilidades → Parámetros → Catálogos | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | No aplica | Sí (Excel, CSV, PDF) | masterdata.social.* + masterdata.sensitive | Unitarias + componente común probado |
| Cajas de compensación | Instituciones previsionales y de salud | Utilidades → Parámetros → Catálogos | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | No aplica | Sí (Excel, CSV, PDF) | masterdata.social.* + masterdata.sensitive | Unitarias + componente común probado |
| Bancos | Bancos y medios de pago | Utilidades → Parámetros → Catálogos | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.payments.* | Funcional + unitarias |
| Tipos de cuenta bancaria | Bancos y medios de pago | Utilidades → Parámetros → Catálogos | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.payments.* | Unitarias + componente común probado |
| Formas de pago | Bancos y medios de pago | Utilidades → Parámetros → Catálogos | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.payments.* | Unitarias + componente común probado |
| Países | Geografía y nacionalidades | Utilidades → Parámetros → Catálogos geográficos | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.geo.* | Unitarias + componente común probado |
| Regiones | Geografía y nacionalidades | Utilidades → Parámetros → Catálogos geográficos | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.geo.* | Unitarias + componente común probado |
| Comunas | Geografía y nacionalidades | Utilidades → Parámetros → Catálogos geográficos | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.geo.* | Unitarias + componente común probado |
| Nacionalidades | Geografía y nacionalidades | Utilidades → Parámetros → Catálogos geográficos | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.geo.* | Unitarias + componente común probado |
| Categorías funcionarias APS | Salud primaria (APS) y formación | Utilidades → Cursos e Institución (APS) | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | No aplica | Sí (Excel, CSV, PDF) | masterdata.aps.* + masterdata.sensitive | Unitarias + componente común probado |
| Tipos de establecimiento APS | Salud primaria (APS) y formación | Utilidades → Cursos e Institución (APS) | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.aps.* | Unitarias + componente común probado |
| Establecimientos de salud APS | Salud primaria (APS) y formación | Utilidades → Cursos e Institución (APS) | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.aps.* | Unitarias + componente común probado |
| Servicios de salud | Salud primaria (APS) y formación | Utilidades → Cursos e Institución (APS) | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.aps.* | Unitarias + componente común probado |
| Instituciones laborales APS | Salud primaria (APS) y formación | Utilidades → Cursos e Institución (APS) | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.aps.* | Unitarias + componente común probado |
| Profesiones APS | Salud primaria (APS) y formación | Utilidades → Cursos e Institución (APS) | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.aps.* | Unitarias + componente común probado |
| Tipos de capacitación | Salud primaria (APS) y formación | Utilidades → Cursos e Institución (APS) | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.aps.* | Unitarias + componente común probado |
| Niveles técnicos de capacitación | Salud primaria (APS) y formación | Utilidades → Cursos e Institución (APS) | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.aps.* | Unitarias + componente común probado |
| Niveles de evaluación de capacitación | Salud primaria (APS) y formación | Utilidades → Cursos e Institución (APS) | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.aps.* | Unitarias + componente común probado |
| Reglas de duración de capacitación | Salud primaria (APS) y formación | Utilidades → Cursos e Institución (APS) | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | No aplica | Sí (Excel, CSV, PDF) | masterdata.aps.* + masterdata.sensitive | Unitarias + componente común probado |
| Tipos de educación | Salud primaria (APS) y formación | Utilidades → Cursos e Institución (APS) | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.aps.* | Unitarias + componente común probado |
| Tipos de institución educacional | Salud primaria (APS) y formación | Utilidades → Cursos e Institución (APS) | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.aps.* | Unitarias + componente común probado |
| Instituciones educacionales | Salud primaria (APS) y formación | Utilidades → Cursos e Institución (APS) | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | Sí | Sí (Excel, CSV, PDF) | masterdata.aps.* | Unitarias + componente común probado |
| Indicadores económicos (UF, UTM, ingreso mínimo, topes) | Tablas legales oficiales | Utilidades → Parámetros → Catálogos | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | No aplica | Sí (Excel, CSV, PDF) | masterdata.legal.* + masterdata.sensitive | Unitarias + componente común probado |
| Tabla del impuesto único | Tablas legales oficiales | Utilidades → Parámetros → Catálogos | Ampliado | Sí | Sí | Sí | Sí (con dependencias) | Sí | No aplica | Sí (Excel, CSV, PDF) | masterdata.legal.* + masterdata.sensitive | Unitarias + componente común probado |

Unidades Organizacionales: se conservan en su módulo propio (Diseñador Organizacional, Mantenedor de Unidades, Importar / Exportar estructura, ORG-DEL); no se duplicaron.

## 3. Clasificación de datos (no todo selector es un mantenedor)

| Clase | Contenido | Tratamiento |
|---|---|---|
| Catálogo administrable | Cargos, centros de costo, bandas, catálogos de posiciones, tipos de contrato, estamentos, motivos, bancos, geografía, APS | CRUD completo + importación |
| Tabla legal oficial | AFP (tasas), indicadores económicos, tabla del impuesto único | Mantención controlada; sensibles; sin importación masiva |
| Configuración del sistema | Regímenes jurídicos, tipos de evento, categorías APS, reglas de duración | Sensibles o sin importación |
| Administrados en su propio módulo (no se convierten) | Conceptos, variables, tablas y fórmulas de nómina; tipos de licencia médica y cotización; tipos de ausencia y certificados (Portal); categorías documentales y circuitos de firma; catálogos de asignación familiar; formatos bancarios; normas legales; perfiles sectoriales (versionados) | Sin cambios |
| Transaccionales | Contratos, posiciones, liquidaciones, eventos, etc. | Fuera del alcance |

## 4. Seguridad

- Permisos nuevos `masterdata.<área>.<operación>` (8 áreas × 7 operaciones) + `masterdata.sensitive`, módulo **MASTERDATA** en Seguridad → Define Roles y perfiles.
- **No se asignaron a ningún rol ni usuario (tampoco ADMIN).** Las facultades existentes (ADMIN, people.manage, payroll.manage, etc.) se conservan sin cambios.
- Importar y exportar a Excel/CSV exigen el permiso explícito (nadie los tiene hasta que se asignen).
- Los guards aceptan el permiso granular solo para la operación y el área exactas; los parámetros sensibles exigen además `masterdata.sensitive` para escribir por esa vía.
- Las capacidades que ve la interfaz se calculan en la API desde los mismos decoradores de cada endpoint (sin listas paralelas).
- La creación rápida (Posiciones) usa el mismo endpoint, permisos, validaciones y bitácora del mantenedor; se oculta sin permiso de creación y propone la empresa de la posición.
- Alcance por empresa (laxo, como Estructura): exportación e importación limitadas a la empresa del usuario y a los registros comunes.

## 5. Componentes reutilizados

`OrgMaintainerPage`, `MaintainerFields`, `QuickCreateModal` (MasterData), `HistoryTable`/`MaintainerAuditPanel`, `listPdf`, endpoints y servicios oficiales de cada catálogo, triggers `master_data_history`, `CatalogAuditInterceptor`, `MasterDataHistory`, lector/escritor xlsx propios (`common/utils/xlsx*.ts`), análisis de impacto ORG-DEL (cargos, centros de costo, establecimientos), `PrismaExceptionFilter`, RBAC (`AccessPermission`, guards).

## 6. Nuevos recursos

- API: `src/master-data/` (registry, RouteIndex, servicio, controlador `/master-data/*`).
- Web: `api/masterData.ts`, `components/MasterDataImport.tsx`, `pages/SystemParametersPage.tsx`; ampliaciones en `OrgMaintainer.tsx`, `RequireRole.tsx`, `menu.ts`, `PositionsPage.tsx`, `SecurityPage.tsx`, acceso por `?tab=` en Catálogos, APS, Geografía, Posiciones y Profesiones.
- Catálogos nuevos: **Competencias** y **Requisitos de formación** (catálogo tipado existente), conectados al Mantenedor de Cargos.

## 7. Migraciones

- `20261220090000_mnt01_permisos_mantenedores` (aditiva): 57 permisos, sin asignaciones; amplía el CHECK de `PositionCatalogItem`. Aplicada en `gpr` el 2026-11-14 tras respaldo verificado `gpr_pre_migr_mnt01_20261114_085443_pg18.backup` (+sha256 OK). Huellas de datos idénticas antes/después.

## 8. Pruebas

| Prueba | Resultado |
|---|---|
| Unitarias API (incl. `registry.spec.ts`, `prisma-exception.filter.spec.ts`) | 814/814 |
| Unitarias web (menú) | 18/18 |
| `test/master-data.functional.mjs` (copia aislada) | 62/62 |
| Regresión `test/org-delete-http.functional.mjs` | 42/42 |
| Regresión `test/org-structure.functional.mjs` | 54/54 |
| Verificación visual (API y web aisladas, perfil granular y ADMIN) | OK |

## 9. Pendientes

1. Asignar los permisos MASTERDATA a los roles que correspondan (incluido el perfil del administrador para importar/exportar).
2. «Generar PDF» conserva su comportamiento anterior (visible con consulta); Excel/CSV exigen el permiso de exportación.
3. Competencias y Requisitos de formación del cargo siguen siendo texto (compatibilidad); se completan desde catálogo sin llave foránea.
4. El alta directa de centros de costo por API no valida el alcance por empresa del usuario (comportamiento previo); la importación sí lo valida.
5. En el menú lateral, un perfil solo granular accede por «Mantenedores y parámetros» (los menús originales mantienen sus reglas).
