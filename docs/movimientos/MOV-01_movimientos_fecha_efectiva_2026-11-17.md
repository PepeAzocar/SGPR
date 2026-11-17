# MOV-01 — Movimientos laborales, Fecha Efectiva, historial e integración con Nómina

Fecha: 2026-11-17 · Rama `fase13-base` (sin commit) · **Sin migraciones** · Base oficial `gpr` sin cambios (117 migraciones; ningún dato de prueba).

## 1. Estado anterior del modelo (lo que ya existía y se reutilizó)

La inspección mostró que el modelo temporal estaba implementado de punta a punta. No se crearon estructuras equivalentes.

| Requisito | Componente existente |
|---|---|
| Evento + Motivo configurables | `EventType` / `EventReason` (≈80 motivos en 20 eventos: ingreso, reingreso, contractuales, renovación, centro de costo, unidad, cargo, posición, jornada, remuneración, promoción, licencias, término, traslado…), con vigencia y versiones. |
| Movimiento con Fecha Efectiva, contrato y valores anterior/nuevo | `EmployeeEvent` (`effectiveDate`, `sequenceNumber`, `contractId`, `createdAt`/`createdBy`, `status` APPLIED/CANCELLED) + `EmployeeEventChange` (`oldValue`/`newValue`). Anexos: `ContractAnnex` + `AgreementEventValue` (anterior/nuevo, imputación). |
| Clase de Movimiento (outbox duradero) | `IntegrationEvent`: misma transacción que el cambio, bloqueo del agregado y clave de idempotencia por versión del origen (`skipDuplicates`). Guarda la operación (CREATE/UPDATE/CANCEL/RECONCILE), la Fecha Efectiva, la correlación con el origen (`sourceTable`/`sourceId`), los intentos y el error. |
| Monitor de Integración | `IntegrationProcessorService`: estados PENDING / HELD / RETRY / INTEGRATED / OBSERVED / NOT_APPLICABLE / FAILED. Aplica puertas del calendario por proceso, orden por colaborador, incidencias (`IntegrationException`), reintento y reproceso. |
| Clase de Datos bitemporal | `PayrollDataRecord`: `validFrom`/`validTo` (vigencia), `recordedAt`/`supersededAt` (lo conocido) y `replacesId`. Guarda el origen (`origin`, `sourceTable`/`sourceId`, `sourceEventId`) y la relación (`contractId`). El motor lee solo por `DataClassReader` (`value` / `segments` / `snapshot` con `asOf`). |
| Retroactivos → corrección | `IntegrationRetroactivity` (PENDING_CORRECTION, vinculado al proceso cerrado) → `IntegrationRetroactivityApplication` en la nómina de corrección (una sola vez). |
| Conciliación | `PayrollDataLoaderService.planAggregate` (plan de conservar, insertar y superar, sin escribir) + test de consistencia. |

## 2. Mejoras implementadas

1. **Validación de Evento y Motivo por Fecha Efectiva** (`employee-events/event-validation.ts`). Hasta ahora, un movimiento aceptaba eventos o motivos inactivos o no vigentes a su fecha. Desde ahora se exige:
   - evento activo;
   - motivo activo y del mismo evento;
   - motivo vigente a la **Fecha Efectiva** (misma regla que Contratos y Anexos: nunca a la fecha de registro).
2. **Altas, modificaciones y bajas de conceptos recurrentes** (antecedentes complementarios, `hr-supplemental-records`):
   - **Término con Fecha Efectiva** (`POST /hr-supplemental-records/:id/terminate`). Es la baja funcional, distinta de la anulación: el tramo se conserva y deja de regir desde el día siguiente. Solo acorta la vigencia, queda en la bitácora `mantenedor_auditoria` (valor anterior y motivo) y emite el evento de integración en la misma transacción.
   - **Sin traslapes en el origen.** Un tramo activo que se superpone con otro del mismo dato y sujeto se rechaza (409) con la indicación de terminar primero el vigente. Antes, el traslape recién se detectaba al integrar.
   - Una modificación queda como término del tramo vigente + tramo nuevo desde la Fecha Efectiva.
3. **Historial Laboral** (`GET /employees/:id/labor-history`). Normaliza los movimientos de **todas** las fuentes de origen, sin copiarlos:
   - Fuentes: contrato (ingreso y término), eventos, anexos, afiliación sindical (descuento gremial), antecedentes complementarios, novedades de nómina, AFP y salud.
   - Datos de cada movimiento: evento, motivo, contrato, empleador, Fecha Efectiva, vigencia, registro (fecha y usuario), valores anterior y nuevo, estado del origen, documento, rectificación.
   - Integración: estado en el monitor, registros generados en la Clase de Datos, retroactividad y período afectado.
   - Orden determinista: Fecha Efectiva → secuencia o versión del origen → registro.
   - Filtros: período por Fecha Efectiva **o** por fecha de registro, evento, motivo, contrato, centro de costo, clase de información, futuros, con impacto en Nómina y rectificaciones.
4. **Situación a Fecha** (`GET /employees/:id/situation?date=&asOf=`). Lee la Clase de Datos (lo que usa el cálculo) por contrato y por colaborador, con nombres legibles:
   - Clasifica la situación como vigente, histórica o futura.
   - Marca los antecedentes **registrados después** de la fecha consultada (reconstrucción).
   - Con `asOf` muestra lo que el sistema sabía en ese instante (bitemporal).
5. **Conciliación GP ↔ Nómina por colaborador** (`GET /employees/:id/reconciliation`). Es un diagnóstico de solo lectura que informa:
   - faltantes o diferentes en Nómina;
   - registros obsoletos;
   - inconsistencias del origen;
   - eventos pendientes, retenidos o fallidos, con su causa;
   - incidencias abiertas;
   - correcciones pendientes;
   - movimientos aplicados **sin evento de integración**.
6. **Acceso «Historial Laboral»** en la Ficha del Colaborador (11.º acceso, grupo «Relaciones laborales y desarrollo»), con tres vistas: Movimientos, Situación a fecha y Conciliación con Nómina. Conserva el contexto validado (ID + RUN + alcance por empresa) y no permite registrar ni modificar.

## 3. Fecha Efectiva y dimensiones temporales

| Fecha | Dónde vive |
|---|---|
| Registro del movimiento | `createdAt`/`createdBy` del origen (Historial: «Registro»). |
| Efectiva desde / hasta | `effectiveDate`, `effectiveFrom`/`effectiveTo`, `validFrom`/`validTo`. |
| Aprobación | En los módulos que la tienen (novedades, honorarios, finiquitos); los eventos se aplican al registrarse. |
| Integración | `IntegrationEvent.occurredAt` / `processedAt`. |
| Aplicación en Nómina | `PayrollDataRecord.recordedAt`; retroactivos: `IntegrationRetroactivityApplication`. |
| Rectificación o reversión | Anulación (`CANCELLED`/`ANULADO`) + `supersededAt` del registro integrado (se conserva). |

- **Semántica única de límites:** días inclusivos (`desde` ≤ d ≤ `hasta`); 9999-12-31 = sin término (se muestra «Indefinida»). Los instantes se muestran en hora local y los días sin hora.
- **«Lo vigente» vs «lo conocido»:** `snapshot(on, asOf)`. Probado: al 10-11-2026 hoy rige 7.900.000, pero según lo conocido antes del registro retroactivo regía 7.800.000.

## 4. Integración GP → Nómina, retroactivos y corrección

- Un movimiento se considera integrado solo cuando el monitor aplicó el plan a la Clase de Datos (estado INTEGRATED y registros generados), no cuando se envió.
- **Retroactivo sobre nómina cerrada:**
  - se integra a la Clase de Datos con su Fecha Efectiva;
  - genera `IntegrationRetroactivity` PENDING_CORRECTION vinculada al proceso cerrado;
  - los resultados de la nómina regular **no cambian** (huella idéntica);
  - **no se genera ningún pago**.
- **Ventana cerrada (proceso calculado, no cerrado):** el monitor **retiene** (HELD) los cambios que alcanzan ese período y, en orden, los posteriores del mismo colaborador. Ejemplo verificado: la fecha de término es atributo de todo el contrato y alcanza octubre. Mientras está retenido no se aplica nada a medias, y la conciliación explica la diferencia.
- **Cambios dentro del mes:** se conservan los tramos (09-11 = valor anterior, 10-11 = nuevo). La proporcionalidad la aplica el motor según el régimen y el concepto; no se agregaron reglas genéricas.

## 5. Pruebas y resultados

| Suite | Resultado |
|---|---|
| API unitarias (`vitest run`) | **852/852** (incluye 23 nuevas: historial, orden, filtros, situación, Evento ↔ Motivo) |
| Web unitarias | **44/44** (incluye 4 nuevas) · `tsc -b` sin errores |
| Funcional `test/movimientos.functional.mjs` sobre copia aislada, **con el procesador de integración real** | **88/88** |
| Revisión en navegador (API y web de prueba sobre la copia) | 11 accesos; Historial con 19 movimientos, Situación a fecha reconstruida y bitemporal, Conciliación con diferencias explicadas; sin errores de consola |

La prueba funcional verifica el **contenido integrado** en la Clase de Datos (lo que lee el motor) a distintas fechas y cortes, no solo respuestas HTTP. Cobertura de los 35 escenarios del encargo:

- **Cubiertos directamente:** 1–4, 6, 9 (prórroga, retenida por ventana), 10 (rectificación rechazada en el origen), 11–19, 20–21, 22–35.
- **Contrato simultáneo:** se insertó por SQL en la copia, porque la API exige posición y documento.
- **Persona con contrato laboral y honorarios:** el historial laboral no la mezcla con sus honorarios.
- **Pendientes 5, 7 y 8:** ver §6.1.

Para repetir (desde `apps/api`, sobre una copia nueva por ejecución):

```bash
node_modules/.bin/tsc -p tsconfig.build.json --outDir dist_mov --incremental false
```

```bash
node test/movimientos.functional.mjs gpr_tmp_<copia_nueva>
```

## 6. Pendientes reales y hallazgos (sin cambios, requieren decisión)

1. **Centro de costo, cargo y posición por anexo (escenarios 5, 7, 8):** el pipeline existe (`AgreementEventValue` → `CTR.CENTRO_COSTO` / `CTR.POSICION`, con pruebas unitarias propias), pero **ningún motivo tiene una versión configurada con campos imputables** en la base. No se puede registrar un anexo que los impute hasta configurar el catálogo (Parámetros → Eventos y motivos → versiones y campos). No se inventó configuración.
2. **Permiso de antecedentes complementarios:** `hr-supplemental-records` no está asignada al área Personas en la guardia de roles, así que su alta y su término exigen `utilities.manage`, no `people.manage`. Corregirlo cambia la seguridad vigente y requiere autorización.
3. **Registros heredados sin evento:** los contratos de origen no siempre tienen motivo ni usuario de registro (se muestran «sin motivo registrado»). No se inventaron eventos, motivos ni fechas.
4. **Retroactividad por empresa:** `EmployeeEvent.retroactive` se calcula con el último período procesado global. La retroactividad real por proceso (empresa y régimen) la determina el monitor (`IntegrationRetroactivity`), que es la fuente que usa el historial.
5. **Ventanas de octubre:** la copia tiene octubre-2026 calculado con la ventana cerrada. Los cambios que lo alcanzan quedan retenidos hasta cerrar el proceso o reabrir la ventana (operación del calendario).

## 7. Archivos

- **API — nuevos:**
  - `src/employees/labor-history.ts`, `labor-history.service.ts`, `labor-history.spec.ts`
  - `src/employee-events/event-validation.ts`
  - `test/movimientos.functional.mjs`
- **API — modificados:**
  - `src/employees/employees.controller.ts` / `employees.module.ts` (3 rutas)
  - `src/employee-events/employee-events.service.ts`
  - `src/hr-supplemental/hr-supplemental.service.ts`, `.controller.ts`, `dto/create-hr-supplemental-record.dto.ts`
- **Web — nuevos:**
  - `src/components/person-related/LaborHistoryAccess.tsx`
  - `src/lib/laborHistory.ts`, `laborHistory.test.ts`
- **Web — modificados:**
  - `src/lib/personContext.ts` (+ test)
  - `src/components/PersonRelatedAccess.tsx`

## 8. Disponibilidad

- **No desplegado.** La API oficial (3000, `dist`) no se recompiló.
- El Vite de desarrollo (5173) ya muestra el acceso, deshabilitado con aviso hasta que la API incluya las rutas.
- **Activación:** `npm run build` en `apps/api` y reiniciar la API. No hay migraciones.
- La copia `gpr_tmp_mov`, la compilación `dist_mov` y los usuarios de prueba se eliminaron.
