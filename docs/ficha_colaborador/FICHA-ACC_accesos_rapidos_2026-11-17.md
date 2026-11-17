# FICHA-ACC — Ampliación de accesos rápidos de la Ficha del Colaborador

Fecha: 2026-11-17 · Rama `fase13-base` (sin commit) · Sin migraciones · Base oficial `gpr` sin cambios (117 migraciones).

## 1. Accesos implementados (10, agrupados)

| Grupo | Acceso | Estado | Destino reutilizado |
|---|---|---|---|
| Información personal y familiar | Domicilios | existente, sin cambios | `AddressesMaintainer` |
| | Teléfonos | existente, sin cambios | `PhonesMaintainer` |
| | **Grupo Familiar** | nuevo | `FamilyGroupPage` fijada a la persona |
| Relaciones laborales y desarrollo | **Contratos** | nuevo (consulta) | `/contracts`, anexos, documentos y firma electrónica; operaciones en el módulo Contratos |
| | **Capacitación** | nuevo (consulta, alcance APS) | Control de Capacitación APS (`/aps-employee-training-years`) |
| | Desvinculación | existente, sin cambios | `SeparationTab` |
| Remuneraciones y situaciones especiales | Registro Bancario | existente, sin cambios | `EmployeeBankAccountsPage` |
| | Retenciones Judiciales | existente, sin cambios | `JudicialRetentionsTab` |
| | **Licencias Médicas** | nuevo | `MedicalLeavesPage` fijada a la persona |
| Prestación de servicios | **Honorarios** | nuevo | módulo Honorarios (prestador, contratos, obligaciones, boletas, recepción, transferencias) |

Cada acceso abre un modal con cabecera de contexto: nombre, RUN, empleador(es) con el tipo de relación (laboral u honorarios) y, en Contratos y Honorarios, la relación consultada. Si la persona no tiene registros, el acceso muestra un estado vacío informativo, no un error.

## 2. Identidad única y relaciones múltiples

- La identidad es el registro `Employee` (persona natural, RUN canónico único). Las relaciones laborales (`Contract`) y de honorarios (`hon_contrato`) apuntan al mismo ID interno. No se fusiona, crea ni duplica ninguna persona.
- El nuevo `GET /employees/:id/context?rut=` clasifica a la persona como `LABORAL`, `HONORARIOS`, `LABORAL_Y_HONORARIOS` o `SIN_RELACION`, e informa sus empleadores sin repetirlos.
- Contratos muestra solo contratos de trabajo. Honorarios muestra solo prestaciones de servicios. Los honorarios no se suman a la relación laboral ni generan novedades de nómina (verificado).

## 3. Componentes reutilizados y archivos

**Backend (`apps/api`)**
- `src/employees/person-context.ts` (nuevo): reglas puras (tipo de relación, vigencias, alcance, empleadores).
- `src/employees/person-context.service.ts` (nuevo) y `employees.controller.ts` / `employees.module.ts`: ruta `GET /employees/:id/context` (mismo permiso que la ficha: ADMIN/RRHH o `people.view`).
- `src/honorarios/hon-constants.ts`: `HON_VIEW_PERMISSIONS` (lista existente, movida para reutilizarla sin duplicar).
- `src/honorarios/honorarios.module.ts` / `.service.ts`: filtro opcional `employeeId` en `GET /honorarios/obligations` (se suma al alcance por empresa).
- `src/aps/aps-employee-training-years.service.ts`: incluye el nombre de la institución capacitadora (solo lectura).
- `src/employees/person-context.spec.ts` (nuevo, 15 pruebas) y `test/ficha-accesos.functional.mjs` (nuevo, 56 verificaciones).

**Frontend (`apps/web`)**
- `src/lib/personContext.ts` (nuevo): reglas, grupos, permisos, contexto de navegación y vigencia de contratos. `personContext.test.ts` (17 pruebas).
- `src/components/PersonRelatedAccess.tsx`: diez accesos agrupados, carga y validación del contexto, limpieza al cambiar de persona, reapertura con `?acceso=`.
- `src/components/person-related/FichaAccesses.tsx` (nuevo): Licencias, Grupo Familiar, Capacitación, Contratos y Honorarios.
- `src/components/person-related/ReturnToFicha.tsx` (nuevo) + `Layout.tsx`: aviso «Volver a la ficha» en el módulo de destino.
- `MedicalLeavesPage.tsx` y `FamilyGroupPage.tsx`: prop opcional `employeeId` (persona fija; sin ella, la pantalla funciona igual que antes).
- `ContractsPage.tsx`: preselección del colaborador con `?employeeId=`.
- `EmployeeDetailPage.tsx`: descarta la ficha anterior al cambiar de persona y entrega el RUN esperado.
- `Icon.tsx` (íconos nuevos) e `index.css` (grupos compactos, cabecera de contexto, desplazamiento dentro del modal).

## 4. Controles de seguridad aplicados

- **Identificación:** por ID interno, con contraste del RUN esperado: un desfase o una manipulación responde 409.
- **Segregación por empleador:** con alcance restringido, una persona cuyas relaciones están todas fuera del alcance responde 403, y una cuenta sin empresas asignadas también. Esto bloquea los diez accesos de esa ficha.
- **Datos de Honorarios:** solo se informan a quien tiene algún permiso de Honorarios. Sin él, el contexto ni siquiera revela si existen.
- **Permisos por acceso:** cada acceso replica el permiso de su módulo:
  - Grupo Familiar: `people.family.view`, sin el atajo del rol RRHH.
  - Licencias Médicas: `medical_leaves.view`.
  - Honorarios: cualquier permiso del módulo.
  - Retenciones Judiciales: `judicial.view`.
  - Desvinculación: `finiquito.view`.

  Ocultar un botón no reemplaza el control del backend.
- **Defensa adicional en pantalla:** se descartan registros cuyo `employeeId` no sea el de la ficha, y el estado de navegación manipulado se ignora.
- **Operaciones sin atajos:** crear, aprobar, recepcionar, habilitar y pagar se hacen en los módulos de origen, con sus validaciones. Desde la ficha no se omite ninguna aprobación, recepción ni control de pago (interruptor de pagos de Honorarios intacto).

## 5. Resultados de pruebas

| Suite | Resultado |
|---|---|
| API unitarias (`vitest run`) | 834/834 (81 archivos), incluye 15 nuevas |
| Web unitarias | 40/40 (6 archivos), incluye 17 nuevas |
| Compilación web (`tsc -b`) | sin errores |
| Funcional en copia aislada `gpr_tmp_ficha` (20 escenarios del encargo) | **56/56** |
| Revisión visual en el navegador (API y web de prueba sobre la copia) | 10 accesos agrupados; Honorarios, Contratos, Licencias, Grupo Familiar y Capacitación operativos; ida y vuelta a la ficha conserva persona y acceso; sin errores de consola |

Para repetir la prueba funcional (desde `apps/api`, sobre una copia nueva, nunca `gpr`):

```bash
node_modules/.bin/tsc -p tsconfig.build.json --outDir dist_ficha --incremental false
```

```bash
node test/ficha-accesos.functional.mjs gpr_tmp_<copia_nueva>
```

La prueba apaga el procesador de integración de su API (`INTEGRATION_PROCESSOR=off`): su reevaluación periódica de eventos HELD escribe por sí sola y ocultaría si una consulta escribe. Los contratos de honorarios no se pueden eliminar (HON_GUARD), así que cada ejecución necesita una copia nueva.

La copia, la compilación `dist_ficha` y el usuario de revisión visual se eliminaron al terminar.

## 6. Dependencias pendientes (no implementadas, por diseño)

1. **Persona jurídica prestadora de servicios (escenario 3):** GPR no tiene registro de proveedor ni prestador persona jurídica, y `hon_contrato.employeeId` exige una persona natural. Implementarlo requiere un modelo nuevo (registro por RUT de la entidad, facturas distintas de las boletas) y una migración. No se creó ninguna relación laboral ni persona ficticia.
2. **Capacitación general:** solo existe el Control de Capacitación de la carrera APS (Ley 19.378). Para los demás regímenes no hay módulo, así que el acceso consulta lo existente e informa la dependencia.
3. **Alcance por empleador previo en otros endpoints:** `GET /employees/:id`, `/contracts`, `/family-group/*`, `/aps-employee-training-years` y `/generated-documents` controlan por rol o permiso, pero no por empresa. La ficha ahora valida el alcance antes de abrir los accesos, pero las rutas directas siguen como estaban. Endurecerlas cambia la seguridad vigente y requiere autorización (tarea SEG aparte).
4. **Efectos de consultas ya existentes:** `GET /electronic-signature/requests` ejecuta `expireOverdue` (marca VENCIDA las solicitudes vencidas). El acceso Contratos usa esa consulta, así que hereda ese comportamiento del módulo.
5. **Grupo familiar:** el «reconocimiento vigente como carga» se informa con los datos del módulo. La validación con la entidad administradora sigue siendo la del proceso existente.

## 7. Estado de despliegue

- **No desplegado.** La API oficial (puerto 3000) no se recompiló ni reinició, y no hay migraciones.
- El servidor web de desarrollo (5173) toma el código fuente actual. Mientras la API oficial no se recompile, los cinco accesos nuevos aparecen deshabilitados con el aviso «La API en ejecución aún no incluye el contexto de persona». Los cinco existentes siguen operando.
- **Para activar:** compilar `dist` (`npm run build` en `apps/api`) y reiniciar la API oficial.
