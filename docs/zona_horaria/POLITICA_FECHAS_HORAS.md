# GPR — Política transversal de fechas y horas (TZ-01)

## Diagnóstico definitivo
| Mecanismo de escritura | Zona con la que guardaba | Evidencia |
|---|---|---|
| Prisma (API), con o sin valor explícito, incluido `@default(now())` y `@updatedAt` | **UTC** (convención de Prisma en `timestamp` sin zona) | 93 columnas con evidencia por id cuid (instante real de creación): 100 % UTC |
| Reloj de PostgreSQL: `DEFAULT CURRENT_TIMESTAMP`, disparadores (`NEW."updatedAt" := now()`), funciones SQL e importaciones por `psql` | **Hora civil de America/Santiago** (zona configurada del servidor y de cada sesión) | `pg_settings.TimeZone = America/Santiago`; 23 columnas escritas por el reloj de la base, confirmadas fila por fila |
| `current_date` en funciones (versiones de posiciones, unidades, profesión–especialidad) | Fecha civil de la sesión | Tras pasar las sesiones a UTC habría dado «mañana» entre las 21:00 y las 24:00 de Chile |
| JavaScript `new Date().toISOString().slice(0, 10)` (40 archivos) | Fecha **UTC** usada como «hoy» | Entre las 21:00 y las 24:00 de Chile devolvía el día siguiente |

El problema era de **almacenamiento** en las columnas escritas por el reloj de la base y de **visualización** en todas ellas: la API las leía como UTC, así que mostraban 3 horas menos en verano o 4 en invierno.

## Política
1. **Instante** (acontecimiento: creación, modificación, auditoría, aprobación, firma, emisión): se almacena **en UTC sin ambigüedad**.
   - Columnas nuevas y columnas escritas por el reloj de la base: `TIMESTAMPTZ(3)`.
   - Columnas escritas solo por Prisma: siguen como `timestamp(3)` con la convención UTC. Ya eran correctas, y convertir 870 columnas sin necesidad no aporta y agrega riesgo.
   - Todas las sesiones de la base trabajan en UTC: `ALTER DATABASE … SET timezone = 'UTC'` y la opción `-c TimeZone=UTC` del adaptador Prisma. Desde ahora el reloj de la base y Prisma escriben el mismo instante.
2. **Presentación**: un instante se muestra en la zona de la empresa (`LegalEntity.timeZone`, `America/Santiago` por defecto), con el horario de verano e invierno de la base IANA (`Intl.DateTimeFormat`). Nunca se usan desplazamientos fijos. Funciones: `formatInstant`, `zoneLabel` (`apps/api/src/common/time/time.ts`, `apps/web/src/lib/datetime.ts`).
3. **Fecha civil, fecha efectiva contractual y período de nómina**: es un día calendario sin hora (`date`, o `timestamp` a medianoche UTC por convención). No se convierte de zona; se presenta tal cual (`formatCivil`).
4. **«Hoy»**: siempre en la zona de la empresa. En la base se usa `gpr_hoy()` (configurable con `gpr.zona_horaria`) y en JavaScript `todayCivil()`.
5. **Horarios y jornadas** (horas de entrada y salida, horas semanales): son horas civiles locales, sin instante asociado; no se convierten.

## Inventario
El archivo `inventario_columnas.csv` clasifica las 901 columnas (generado con `apps/api/scripts/tz-inventario.mjs` sobre una copia):
- Por finalidad: creación y modificación (434), fecha civil en timestamp (210), instante de evento (144), aprobación y firma (51), auditoría (44), período (4) y por revisar (14).
- Por evidencia de almacenamiento: UTC (93), sin datos (520), sin evidencia (286; escritas por Prisma, por lo tanto en UTC) y mixto o local (columnas escritas por el reloj de la base, tratadas en TZ-01).

## Tratamiento de registros históricos
- Se convirtieron a `TIMESTAMPTZ` **25 columnas**, todas escritas por el reloj de la base (lista en la migración `20270108090000_tz01_zona_horaria`).
- Cada fila se interpretó según su mecanismo de escritura:
  - **`CUID_CREACION_UTC` / `CUID_CREACION_LOCAL`**: el id de Prisma contiene el instante real de creación y la columna coincidía con la hora UTC o con la hora local de ese instante.
  - **`ID_FUNCION_SQL`**: el id lo generó una función SQL (prefijos `mdh_`, `posv_` y otros), que escribía con el reloj de la base en hora local.
  - **`HISTORIAL_MISMA_SESION_SQL`**: la modificación quedó en el historial en la misma sesión SQL, en hora local.
  - **`DISPARADOR_RELOJ_BASE`**: un disparador asigna la hora en cada escritura.
- **Certeza**: ALTA en 9.883 filas. MEDIA en 20 filas, sin evidencia; se conservaron como UTC, que es el supuesto de Prisma, y quedan informadas.
- **Trazabilidad**: cada fila queda en `tz_rectificacion` con su valor original intacto, la zona aplicada, el criterio y la certeza. El registro es inmutable.
- **Lo que no se modificó**: el contenido de bitácoras, snapshots y documentos firmados. `ALTER TYPE` no ejecuta disparadores y no cambia snapshots ni códigos. Solo cambió el tipo de las columnas, con la misma lectura civil original y ahora con su zona explícita.
- **Recuperación**:
  - Respaldo previo: `C:/Respaldos_GPR/gpr_pre_tzdoc_20261201_203830.dump` y `C:/Respaldos_GPR/gpr_pre_deploy_doc01_*.dump`, ambos con su `.sha256`.
  - Reversión exacta: `apps/api/scripts/tz-revertir.sql`, que comprueba que cada valor revertido sea idéntico al original.
