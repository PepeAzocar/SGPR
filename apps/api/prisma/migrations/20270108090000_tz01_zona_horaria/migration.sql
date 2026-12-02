-- TZ-01: normalización transversal de instantes temporales (ver docs/zona_horaria/POLITICA_FECHAS_HORAS.md).
-- Diagnóstico: Prisma escribe los instantes en UTC; el reloj de PostgreSQL (valores por defecto, disparadores y
-- funciones SQL) los escribía en la hora civil de la zona de la base (America/Santiago). Esta migración:
--  1) fija la zona de las sesiones de la base en UTC: desde ahora el reloj de la base también escribe UTC;
--  2) agrega gpr_hoy(): la fecha civil se calcula en la zona de la empresa (America/Santiago por defecto), con su
--     horario de verano e invierno, y reemplaza current_date en las funciones que la usaban;
--  3) convierte a TIMESTAMPTZ solo las columnas escritas por el reloj de la base, interpretando cada fila según su
--     mecanismo de escritura con evidencia (instante real del id cuid, prefijo del id de función SQL, historial de la
--     misma sesión). Cada fila queda registrada en tz_rectificacion con su valor original, la zona aplicada, el
--     criterio y la certeza (reversible: scripts/tz-revertir.sql). No se usan desplazamientos fijos;
--  4) agrega la zona horaria de cada empresa (LegalEntity.timeZone).
-- Las demás columnas (escritas por Prisma en UTC) no se modifican. Los disparadores de inmutabilidad no se disparan
-- (ALTER TYPE no ejecuta disparadores de fila) y no cambia ningún snapshot ni código de verificación.
SET LOCAL timezone = 'UTC';
DO $$ BEGIN EXECUTE format('ALTER DATABASE %I SET timezone TO %L', current_database(), 'UTC'); END $$;

ALTER TABLE "LegalEntity" ADD COLUMN "timeZone" VARCHAR(40) NOT NULL DEFAULT 'America/Santiago';

CREATE OR REPLACE FUNCTION gpr_hoy() RETURNS date LANGUAGE sql STABLE AS $f$
  SELECT (now() AT TIME ZONE coalesce(nullif(current_setting('gpr.zona_horaria', true), ''), 'America/Santiago'))::date
$f$;
DO $$ DECLARE r record; src text; BEGIN
  FOR r IN SELECT p.oid, p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.proname IN ('org_unit_version_write', 'position_version_snapshot', 'profession_specialty_sync') LOOP
    src := pg_get_functiondef(r.oid);
    IF src ~* 'current_date' THEN EXECUTE regexp_replace(src, 'current_date', 'gpr_hoy()', 'gi'); END IF;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION tz_cuid_instante(t text) RETURNS timestamp LANGUAGE plpgsql IMMUTABLE AS $f$
DECLARE s text := substr(t, 2, 8); n numeric := 0; ch text; i int;
BEGIN
  IF t !~ '^c[0-9a-z]{24}$' THEN RETURN NULL; END IF;
  FOR i IN 1..8 LOOP ch := substr(s, i, 1); n := n * 36 + (CASE WHEN ch ~ '[0-9]' THEN ascii(ch) - 48 ELSE ascii(ch) - 87 END); END LOOP;
  RETURN to_timestamp(n / 1000.0) AT TIME ZONE 'UTC';
END $f$;
COMMENT ON FUNCTION tz_cuid_instante(text) IS 'TZ-01: instante real (UTC) de creación codificado en un id cuid de Prisma';

CREATE TABLE tz_rectificacion (
  id BIGSERIAL PRIMARY KEY,
  lote VARCHAR(40) NOT NULL,
  tabla VARCHAR(80) NOT NULL,
  columna VARCHAR(80) NOT NULL,
  fila_id TEXT NOT NULL,
  valor_original TEXT NOT NULL,
  zona_aplicada VARCHAR(40) NOT NULL,
  criterio VARCHAR(40) NOT NULL,
  certeza VARCHAR(10) NOT NULL,
  registrado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (lote, tabla, columna, fila_id)
);
COMMENT ON TABLE tz_rectificacion IS 'TZ-01: interpretación horaria aplicada a cada fila convertida a TIMESTAMPTZ (valor original intacto, criterio y certeza)';
CREATE FUNCTION tz_rectificacion_inmutable() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'TZ-01: el registro de rectificación horaria no se modifica ni elimina'; END $f$;
CREATE TRIGGER tz_rectificacion_inmutable BEFORE UPDATE OR DELETE ON tz_rectificacion FOR EACH ROW EXECUTE FUNCTION tz_rectificacion_inmutable();
CREATE FUNCTION tz_zona_registrada(t text, c text, fid text) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT zona_aplicada FROM tz_rectificacion WHERE lote = 'TZ-01' AND tabla = t AND columna = c AND fila_id = fid
$f$;

-- PositionCatalogItem.createdAt (MIXTO)
INSERT INTO tz_rectificacion (lote, tabla, columna, fila_id, valor_original, zona_aplicada, criterio, certeza)
  SELECT 'TZ-01', 'PositionCatalogItem', 'createdAt', x.id::text, x."createdAt"::text, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'America/Santiago' WHEN abs(extract(epoch from (x."createdAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'UTC' WHEN abs(extract(epoch from (x."createdAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'America/Santiago' ELSE 'UTC' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'ID_FUNCION_SQL' WHEN abs(extract(epoch from (x."createdAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'CUID_CREACION_UTC' WHEN abs(extract(epoch from (x."createdAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'CUID_CREACION_LOCAL' ELSE 'SIN_EVIDENCIA_SUPUESTO_PRISMA' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') OR abs(extract(epoch from (x."createdAt" - tz_cuid_instante(x.id::text)))) <= 900 OR abs(extract(epoch from (x."createdAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'ALTA' ELSE 'MEDIA' END
  FROM "PositionCatalogItem" x WHERE x."createdAt" IS NOT NULL;
ALTER TABLE "PositionCatalogItem" ALTER COLUMN "createdAt" TYPE TIMESTAMPTZ(3) USING (CASE WHEN tz_zona_registrada('PositionCatalogItem', 'createdAt', id::text) = 'America/Santiago' THEN "createdAt" AT TIME ZONE 'America/Santiago' ELSE "createdAt" AT TIME ZONE 'UTC' END);

-- PositionCatalogItem.updatedAt (MIXTO_HIST)
INSERT INTO tz_rectificacion (lote, tabla, columna, fila_id, valor_original, zona_aplicada, criterio, certeza)
  SELECT 'TZ-01', 'PositionCatalogItem', 'updatedAt', x.id::text, x."updatedAt"::text, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'America/Santiago' WHEN abs(extract(epoch from (x."updatedAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'UTC' WHEN abs(extract(epoch from (x."updatedAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'America/Santiago' WHEN EXISTS (SELECT 1 FROM "MasterDataHistory" h WHERE h.id LIKE 'mdh\_%' AND h."entityId" = x.id::text AND abs(extract(epoch from (h."performedAt" - x."updatedAt"))) <= 2) THEN 'America/Santiago' ELSE 'UTC' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'ID_FUNCION_SQL' WHEN abs(extract(epoch from (x."updatedAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'CUID_CREACION_UTC' WHEN abs(extract(epoch from (x."updatedAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'CUID_CREACION_LOCAL' WHEN EXISTS (SELECT 1 FROM "MasterDataHistory" h WHERE h.id LIKE 'mdh\_%' AND h."entityId" = x.id::text AND abs(extract(epoch from (h."performedAt" - x."updatedAt"))) <= 2) THEN 'HISTORIAL_MISMA_SESION_SQL' ELSE 'SIN_EVIDENCIA_SUPUESTO_PRISMA' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') OR abs(extract(epoch from (x."updatedAt" - tz_cuid_instante(x.id::text)))) <= 900 OR abs(extract(epoch from (x."updatedAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 OR EXISTS (SELECT 1 FROM "MasterDataHistory" h WHERE h.id LIKE 'mdh\_%' AND h."entityId" = x.id::text AND abs(extract(epoch from (h."performedAt" - x."updatedAt"))) <= 2) THEN 'ALTA' ELSE 'MEDIA' END
  FROM "PositionCatalogItem" x WHERE x."updatedAt" IS NOT NULL;
ALTER TABLE "PositionCatalogItem" ALTER COLUMN "updatedAt" TYPE TIMESTAMPTZ(3) USING (CASE WHEN tz_zona_registrada('PositionCatalogItem', 'updatedAt', id::text) = 'America/Santiago' THEN "updatedAt" AT TIME ZONE 'America/Santiago' ELSE "updatedAt" AT TIME ZONE 'UTC' END);

-- ProfessionSpecialty.createdAt (MIXTO)
INSERT INTO tz_rectificacion (lote, tabla, columna, fila_id, valor_original, zona_aplicada, criterio, certeza)
  SELECT 'TZ-01', 'ProfessionSpecialty', 'createdAt', x.id::text, x."createdAt"::text, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'America/Santiago' WHEN abs(extract(epoch from (x."createdAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'UTC' WHEN abs(extract(epoch from (x."createdAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'America/Santiago' ELSE 'UTC' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'ID_FUNCION_SQL' WHEN abs(extract(epoch from (x."createdAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'CUID_CREACION_UTC' WHEN abs(extract(epoch from (x."createdAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'CUID_CREACION_LOCAL' ELSE 'SIN_EVIDENCIA_SUPUESTO_PRISMA' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') OR abs(extract(epoch from (x."createdAt" - tz_cuid_instante(x.id::text)))) <= 900 OR abs(extract(epoch from (x."createdAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'ALTA' ELSE 'MEDIA' END
  FROM "ProfessionSpecialty" x WHERE x."createdAt" IS NOT NULL;
ALTER TABLE "ProfessionSpecialty" ALTER COLUMN "createdAt" TYPE TIMESTAMPTZ(3) USING (CASE WHEN tz_zona_registrada('ProfessionSpecialty', 'createdAt', id::text) = 'America/Santiago' THEN "createdAt" AT TIME ZONE 'America/Santiago' ELSE "createdAt" AT TIME ZONE 'UTC' END);

-- ProfessionSpecialty.updatedAt (MIXTO_HIST)
INSERT INTO tz_rectificacion (lote, tabla, columna, fila_id, valor_original, zona_aplicada, criterio, certeza)
  SELECT 'TZ-01', 'ProfessionSpecialty', 'updatedAt', x.id::text, x."updatedAt"::text, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'America/Santiago' WHEN abs(extract(epoch from (x."updatedAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'UTC' WHEN abs(extract(epoch from (x."updatedAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'America/Santiago' WHEN EXISTS (SELECT 1 FROM "MasterDataHistory" h WHERE h.id LIKE 'mdh\_%' AND h."entityId" = x.id::text AND abs(extract(epoch from (h."performedAt" - x."updatedAt"))) <= 2) THEN 'America/Santiago' ELSE 'UTC' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'ID_FUNCION_SQL' WHEN abs(extract(epoch from (x."updatedAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'CUID_CREACION_UTC' WHEN abs(extract(epoch from (x."updatedAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'CUID_CREACION_LOCAL' WHEN EXISTS (SELECT 1 FROM "MasterDataHistory" h WHERE h.id LIKE 'mdh\_%' AND h."entityId" = x.id::text AND abs(extract(epoch from (h."performedAt" - x."updatedAt"))) <= 2) THEN 'HISTORIAL_MISMA_SESION_SQL' ELSE 'SIN_EVIDENCIA_SUPUESTO_PRISMA' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') OR abs(extract(epoch from (x."updatedAt" - tz_cuid_instante(x.id::text)))) <= 900 OR abs(extract(epoch from (x."updatedAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 OR EXISTS (SELECT 1 FROM "MasterDataHistory" h WHERE h.id LIKE 'mdh\_%' AND h."entityId" = x.id::text AND abs(extract(epoch from (h."performedAt" - x."updatedAt"))) <= 2) THEN 'ALTA' ELSE 'MEDIA' END
  FROM "ProfessionSpecialty" x WHERE x."updatedAt" IS NOT NULL;
ALTER TABLE "ProfessionSpecialty" ALTER COLUMN "updatedAt" TYPE TIMESTAMPTZ(3) USING (CASE WHEN tz_zona_registrada('ProfessionSpecialty', 'updatedAt', id::text) = 'America/Santiago' THEN "updatedAt" AT TIME ZONE 'America/Santiago' ELSE "updatedAt" AT TIME ZONE 'UTC' END);

-- PayrollConcept.createdAt (MIXTO)
INSERT INTO tz_rectificacion (lote, tabla, columna, fila_id, valor_original, zona_aplicada, criterio, certeza)
  SELECT 'TZ-01', 'PayrollConcept', 'createdAt', x.id::text, x."createdAt"::text, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'America/Santiago' WHEN abs(extract(epoch from (x."createdAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'UTC' WHEN abs(extract(epoch from (x."createdAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'America/Santiago' ELSE 'UTC' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'ID_FUNCION_SQL' WHEN abs(extract(epoch from (x."createdAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'CUID_CREACION_UTC' WHEN abs(extract(epoch from (x."createdAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'CUID_CREACION_LOCAL' ELSE 'SIN_EVIDENCIA_SUPUESTO_PRISMA' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') OR abs(extract(epoch from (x."createdAt" - tz_cuid_instante(x.id::text)))) <= 900 OR abs(extract(epoch from (x."createdAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'ALTA' ELSE 'MEDIA' END
  FROM "PayrollConcept" x WHERE x."createdAt" IS NOT NULL;
ALTER TABLE "PayrollConcept" ALTER COLUMN "createdAt" TYPE TIMESTAMPTZ(3) USING (CASE WHEN tz_zona_registrada('PayrollConcept', 'createdAt', id::text) = 'America/Santiago' THEN "createdAt" AT TIME ZONE 'America/Santiago' ELSE "createdAt" AT TIME ZONE 'UTC' END);

-- PayrollConcept.updatedAt (MIXTO_HIST)
INSERT INTO tz_rectificacion (lote, tabla, columna, fila_id, valor_original, zona_aplicada, criterio, certeza)
  SELECT 'TZ-01', 'PayrollConcept', 'updatedAt', x.id::text, x."updatedAt"::text, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'America/Santiago' WHEN abs(extract(epoch from (x."updatedAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'UTC' WHEN abs(extract(epoch from (x."updatedAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'America/Santiago' WHEN EXISTS (SELECT 1 FROM "MasterDataHistory" h WHERE h.id LIKE 'mdh\_%' AND h."entityId" = x.id::text AND abs(extract(epoch from (h."performedAt" - x."updatedAt"))) <= 2) THEN 'America/Santiago' ELSE 'UTC' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'ID_FUNCION_SQL' WHEN abs(extract(epoch from (x."updatedAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'CUID_CREACION_UTC' WHEN abs(extract(epoch from (x."updatedAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'CUID_CREACION_LOCAL' WHEN EXISTS (SELECT 1 FROM "MasterDataHistory" h WHERE h.id LIKE 'mdh\_%' AND h."entityId" = x.id::text AND abs(extract(epoch from (h."performedAt" - x."updatedAt"))) <= 2) THEN 'HISTORIAL_MISMA_SESION_SQL' ELSE 'SIN_EVIDENCIA_SUPUESTO_PRISMA' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') OR abs(extract(epoch from (x."updatedAt" - tz_cuid_instante(x.id::text)))) <= 900 OR abs(extract(epoch from (x."updatedAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 OR EXISTS (SELECT 1 FROM "MasterDataHistory" h WHERE h.id LIKE 'mdh\_%' AND h."entityId" = x.id::text AND abs(extract(epoch from (h."performedAt" - x."updatedAt"))) <= 2) THEN 'ALTA' ELSE 'MEDIA' END
  FROM "PayrollConcept" x WHERE x."updatedAt" IS NOT NULL;
ALTER TABLE "PayrollConcept" ALTER COLUMN "updatedAt" TYPE TIMESTAMPTZ(3) USING (CASE WHEN tz_zona_registrada('PayrollConcept', 'updatedAt', id::text) = 'America/Santiago' THEN "updatedAt" AT TIME ZONE 'America/Santiago' ELSE "updatedAt" AT TIME ZONE 'UTC' END);

-- PayrollDataItem.createdAt (MIXTO)
INSERT INTO tz_rectificacion (lote, tabla, columna, fila_id, valor_original, zona_aplicada, criterio, certeza)
  SELECT 'TZ-01', 'PayrollDataItem', 'createdAt', x.id::text, x."createdAt"::text, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'America/Santiago' WHEN abs(extract(epoch from (x."createdAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'UTC' WHEN abs(extract(epoch from (x."createdAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'America/Santiago' ELSE 'UTC' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'ID_FUNCION_SQL' WHEN abs(extract(epoch from (x."createdAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'CUID_CREACION_UTC' WHEN abs(extract(epoch from (x."createdAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'CUID_CREACION_LOCAL' ELSE 'SIN_EVIDENCIA_SUPUESTO_PRISMA' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') OR abs(extract(epoch from (x."createdAt" - tz_cuid_instante(x.id::text)))) <= 900 OR abs(extract(epoch from (x."createdAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'ALTA' ELSE 'MEDIA' END
  FROM "PayrollDataItem" x WHERE x."createdAt" IS NOT NULL;
ALTER TABLE "PayrollDataItem" ALTER COLUMN "createdAt" TYPE TIMESTAMPTZ(3) USING (CASE WHEN tz_zona_registrada('PayrollDataItem', 'createdAt', id::text) = 'America/Santiago' THEN "createdAt" AT TIME ZONE 'America/Santiago' ELSE "createdAt" AT TIME ZONE 'UTC' END);

-- PayrollFormula.createdAt (MIXTO)
INSERT INTO tz_rectificacion (lote, tabla, columna, fila_id, valor_original, zona_aplicada, criterio, certeza)
  SELECT 'TZ-01', 'PayrollFormula', 'createdAt', x.id::text, x."createdAt"::text, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'America/Santiago' WHEN abs(extract(epoch from (x."createdAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'UTC' WHEN abs(extract(epoch from (x."createdAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'America/Santiago' ELSE 'UTC' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'ID_FUNCION_SQL' WHEN abs(extract(epoch from (x."createdAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'CUID_CREACION_UTC' WHEN abs(extract(epoch from (x."createdAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'CUID_CREACION_LOCAL' ELSE 'SIN_EVIDENCIA_SUPUESTO_PRISMA' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') OR abs(extract(epoch from (x."createdAt" - tz_cuid_instante(x.id::text)))) <= 900 OR abs(extract(epoch from (x."createdAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'ALTA' ELSE 'MEDIA' END
  FROM "PayrollFormula" x WHERE x."createdAt" IS NOT NULL;
ALTER TABLE "PayrollFormula" ALTER COLUMN "createdAt" TYPE TIMESTAMPTZ(3) USING (CASE WHEN tz_zona_registrada('PayrollFormula', 'createdAt', id::text) = 'America/Santiago' THEN "createdAt" AT TIME ZONE 'America/Santiago' ELSE "createdAt" AT TIME ZONE 'UTC' END);

-- PayrollParameter.createdAt (MIXTO)
INSERT INTO tz_rectificacion (lote, tabla, columna, fila_id, valor_original, zona_aplicada, criterio, certeza)
  SELECT 'TZ-01', 'PayrollParameter', 'createdAt', x.id::text, x."createdAt"::text, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'America/Santiago' WHEN abs(extract(epoch from (x."createdAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'UTC' WHEN abs(extract(epoch from (x."createdAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'America/Santiago' ELSE 'UTC' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'ID_FUNCION_SQL' WHEN abs(extract(epoch from (x."createdAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'CUID_CREACION_UTC' WHEN abs(extract(epoch from (x."createdAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'CUID_CREACION_LOCAL' ELSE 'SIN_EVIDENCIA_SUPUESTO_PRISMA' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') OR abs(extract(epoch from (x."createdAt" - tz_cuid_instante(x.id::text)))) <= 900 OR abs(extract(epoch from (x."createdAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'ALTA' ELSE 'MEDIA' END
  FROM "PayrollParameter" x WHERE x."createdAt" IS NOT NULL;
ALTER TABLE "PayrollParameter" ALTER COLUMN "createdAt" TYPE TIMESTAMPTZ(3) USING (CASE WHEN tz_zona_registrada('PayrollParameter', 'createdAt', id::text) = 'America/Santiago' THEN "createdAt" AT TIME ZONE 'America/Santiago' ELSE "createdAt" AT TIME ZONE 'UTC' END);

-- PayrollParameterValue.createdAt (MIXTO)
INSERT INTO tz_rectificacion (lote, tabla, columna, fila_id, valor_original, zona_aplicada, criterio, certeza)
  SELECT 'TZ-01', 'PayrollParameterValue', 'createdAt', x.id::text, x."createdAt"::text, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'America/Santiago' WHEN abs(extract(epoch from (x."createdAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'UTC' WHEN abs(extract(epoch from (x."createdAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'America/Santiago' ELSE 'UTC' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'ID_FUNCION_SQL' WHEN abs(extract(epoch from (x."createdAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'CUID_CREACION_UTC' WHEN abs(extract(epoch from (x."createdAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'CUID_CREACION_LOCAL' ELSE 'SIN_EVIDENCIA_SUPUESTO_PRISMA' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') OR abs(extract(epoch from (x."createdAt" - tz_cuid_instante(x.id::text)))) <= 900 OR abs(extract(epoch from (x."createdAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'ALTA' ELSE 'MEDIA' END
  FROM "PayrollParameterValue" x WHERE x."createdAt" IS NOT NULL;
ALTER TABLE "PayrollParameterValue" ALTER COLUMN "createdAt" TYPE TIMESTAMPTZ(3) USING (CASE WHEN tz_zona_registrada('PayrollParameterValue', 'createdAt', id::text) = 'America/Santiago' THEN "createdAt" AT TIME ZONE 'America/Santiago' ELSE "createdAt" AT TIME ZONE 'UTC' END);

-- PayrollTable.createdAt (MIXTO)
INSERT INTO tz_rectificacion (lote, tabla, columna, fila_id, valor_original, zona_aplicada, criterio, certeza)
  SELECT 'TZ-01', 'PayrollTable', 'createdAt', x.id::text, x."createdAt"::text, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'America/Santiago' WHEN abs(extract(epoch from (x."createdAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'UTC' WHEN abs(extract(epoch from (x."createdAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'America/Santiago' ELSE 'UTC' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'ID_FUNCION_SQL' WHEN abs(extract(epoch from (x."createdAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'CUID_CREACION_UTC' WHEN abs(extract(epoch from (x."createdAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'CUID_CREACION_LOCAL' ELSE 'SIN_EVIDENCIA_SUPUESTO_PRISMA' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') OR abs(extract(epoch from (x."createdAt" - tz_cuid_instante(x.id::text)))) <= 900 OR abs(extract(epoch from (x."createdAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'ALTA' ELSE 'MEDIA' END
  FROM "PayrollTable" x WHERE x."createdAt" IS NOT NULL;
ALTER TABLE "PayrollTable" ALTER COLUMN "createdAt" TYPE TIMESTAMPTZ(3) USING (CASE WHEN tz_zona_registrada('PayrollTable', 'createdAt', id::text) = 'America/Santiago' THEN "createdAt" AT TIME ZONE 'America/Santiago' ELSE "createdAt" AT TIME ZONE 'UTC' END);

-- LegalParameterChange.changedAt (MIXTO)
INSERT INTO tz_rectificacion (lote, tabla, columna, fila_id, valor_original, zona_aplicada, criterio, certeza)
  SELECT 'TZ-01', 'LegalParameterChange', 'changedAt', x.id::text, x."changedAt"::text, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'America/Santiago' WHEN abs(extract(epoch from (x."changedAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'UTC' WHEN abs(extract(epoch from (x."changedAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'America/Santiago' ELSE 'UTC' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'ID_FUNCION_SQL' WHEN abs(extract(epoch from (x."changedAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'CUID_CREACION_UTC' WHEN abs(extract(epoch from (x."changedAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'CUID_CREACION_LOCAL' ELSE 'SIN_EVIDENCIA_SUPUESTO_PRISMA' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') OR abs(extract(epoch from (x."changedAt" - tz_cuid_instante(x.id::text)))) <= 900 OR abs(extract(epoch from (x."changedAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'ALTA' ELSE 'MEDIA' END
  FROM "LegalParameterChange" x WHERE x."changedAt" IS NOT NULL;
ALTER TABLE "LegalParameterChange" ALTER COLUMN "changedAt" TYPE TIMESTAMPTZ(3) USING (CASE WHEN tz_zona_registrada('LegalParameterChange', 'changedAt', id::text) = 'America/Santiago' THEN "changedAt" AT TIME ZONE 'America/Santiago' ELSE "changedAt" AT TIME ZONE 'UTC' END);

-- BienniumPolicyVersion.recordedAt (MIXTO)
INSERT INTO tz_rectificacion (lote, tabla, columna, fila_id, valor_original, zona_aplicada, criterio, certeza)
  SELECT 'TZ-01', 'BienniumPolicyVersion', 'recordedAt', x.id::text, x."recordedAt"::text, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'America/Santiago' WHEN abs(extract(epoch from (x."recordedAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'UTC' WHEN abs(extract(epoch from (x."recordedAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'America/Santiago' ELSE 'UTC' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'ID_FUNCION_SQL' WHEN abs(extract(epoch from (x."recordedAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'CUID_CREACION_UTC' WHEN abs(extract(epoch from (x."recordedAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'CUID_CREACION_LOCAL' ELSE 'SIN_EVIDENCIA_SUPUESTO_PRISMA' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') OR abs(extract(epoch from (x."recordedAt" - tz_cuid_instante(x.id::text)))) <= 900 OR abs(extract(epoch from (x."recordedAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'ALTA' ELSE 'MEDIA' END
  FROM "BienniumPolicyVersion" x WHERE x."recordedAt" IS NOT NULL;
ALTER TABLE "BienniumPolicyVersion" ALTER COLUMN "recordedAt" TYPE TIMESTAMPTZ(3) USING (CASE WHEN tz_zona_registrada('BienniumPolicyVersion', 'recordedAt', id::text) = 'America/Santiago' THEN "recordedAt" AT TIME ZONE 'America/Santiago' ELSE "recordedAt" AT TIME ZONE 'UTC' END);

-- SecurityAuditLog.createdAt (MIXTO)
INSERT INTO tz_rectificacion (lote, tabla, columna, fila_id, valor_original, zona_aplicada, criterio, certeza)
  SELECT 'TZ-01', 'SecurityAuditLog', 'createdAt', x.id::text, x."createdAt"::text, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'America/Santiago' WHEN abs(extract(epoch from (x."createdAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'UTC' WHEN abs(extract(epoch from (x."createdAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'America/Santiago' ELSE 'UTC' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'ID_FUNCION_SQL' WHEN abs(extract(epoch from (x."createdAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'CUID_CREACION_UTC' WHEN abs(extract(epoch from (x."createdAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'CUID_CREACION_LOCAL' ELSE 'SIN_EVIDENCIA_SUPUESTO_PRISMA' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') OR abs(extract(epoch from (x."createdAt" - tz_cuid_instante(x.id::text)))) <= 900 OR abs(extract(epoch from (x."createdAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'ALTA' ELSE 'MEDIA' END
  FROM "SecurityAuditLog" x WHERE x."createdAt" IS NOT NULL;
ALTER TABLE "SecurityAuditLog" ALTER COLUMN "createdAt" TYPE TIMESTAMPTZ(3) USING (CASE WHEN tz_zona_registrada('SecurityAuditLog', 'createdAt', id::text) = 'America/Santiago' THEN "createdAt" AT TIME ZONE 'America/Santiago' ELSE "createdAt" AT TIME ZONE 'UTC' END);

-- gd_auditoria.performedAt (MIXTO)
INSERT INTO tz_rectificacion (lote, tabla, columna, fila_id, valor_original, zona_aplicada, criterio, certeza)
  SELECT 'TZ-01', 'gd_auditoria', 'performedAt', x.id::text, x."performedAt"::text, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'America/Santiago' WHEN abs(extract(epoch from (x."performedAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'UTC' WHEN abs(extract(epoch from (x."performedAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'America/Santiago' ELSE 'UTC' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'ID_FUNCION_SQL' WHEN abs(extract(epoch from (x."performedAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'CUID_CREACION_UTC' WHEN abs(extract(epoch from (x."performedAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'CUID_CREACION_LOCAL' ELSE 'SIN_EVIDENCIA_SUPUESTO_PRISMA' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') OR abs(extract(epoch from (x."performedAt" - tz_cuid_instante(x.id::text)))) <= 900 OR abs(extract(epoch from (x."performedAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'ALTA' ELSE 'MEDIA' END
  FROM "gd_auditoria" x WHERE x."performedAt" IS NOT NULL;
ALTER TABLE "gd_auditoria" ALTER COLUMN "performedAt" TYPE TIMESTAMPTZ(3) USING (CASE WHEN tz_zona_registrada('gd_auditoria', 'performedAt', id::text) = 'America/Santiago' THEN "performedAt" AT TIME ZONE 'America/Santiago' ELSE "performedAt" AT TIME ZONE 'UTC' END);

-- OrgUnitVersion.performedAt (MIXTO)
INSERT INTO tz_rectificacion (lote, tabla, columna, fila_id, valor_original, zona_aplicada, criterio, certeza)
  SELECT 'TZ-01', 'OrgUnitVersion', 'performedAt', x.id::text, x."performedAt"::text, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'America/Santiago' WHEN abs(extract(epoch from (x."performedAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'UTC' WHEN abs(extract(epoch from (x."performedAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'America/Santiago' ELSE 'UTC' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'ID_FUNCION_SQL' WHEN abs(extract(epoch from (x."performedAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'CUID_CREACION_UTC' WHEN abs(extract(epoch from (x."performedAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'CUID_CREACION_LOCAL' ELSE 'SIN_EVIDENCIA_SUPUESTO_PRISMA' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') OR abs(extract(epoch from (x."performedAt" - tz_cuid_instante(x.id::text)))) <= 900 OR abs(extract(epoch from (x."performedAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'ALTA' ELSE 'MEDIA' END
  FROM "OrgUnitVersion" x WHERE x."performedAt" IS NOT NULL;
ALTER TABLE "OrgUnitVersion" ALTER COLUMN "performedAt" TYPE TIMESTAMPTZ(3) USING (CASE WHEN tz_zona_registrada('OrgUnitVersion', 'performedAt', id::text) = 'America/Santiago' THEN "performedAt" AT TIME ZONE 'America/Santiago' ELSE "performedAt" AT TIME ZONE 'UTC' END);

-- PositionVersion.performedAt (MIXTO)
INSERT INTO tz_rectificacion (lote, tabla, columna, fila_id, valor_original, zona_aplicada, criterio, certeza)
  SELECT 'TZ-01', 'PositionVersion', 'performedAt', x.id::text, x."performedAt"::text, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'America/Santiago' WHEN abs(extract(epoch from (x."performedAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'UTC' WHEN abs(extract(epoch from (x."performedAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'America/Santiago' ELSE 'UTC' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'ID_FUNCION_SQL' WHEN abs(extract(epoch from (x."performedAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'CUID_CREACION_UTC' WHEN abs(extract(epoch from (x."performedAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'CUID_CREACION_LOCAL' ELSE 'SIN_EVIDENCIA_SUPUESTO_PRISMA' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') OR abs(extract(epoch from (x."performedAt" - tz_cuid_instante(x.id::text)))) <= 900 OR abs(extract(epoch from (x."performedAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'ALTA' ELSE 'MEDIA' END
  FROM "PositionVersion" x WHERE x."performedAt" IS NOT NULL;
ALTER TABLE "PositionVersion" ALTER COLUMN "performedAt" TYPE TIMESTAMPTZ(3) USING (CASE WHEN tz_zona_registrada('PositionVersion', 'performedAt', id::text) = 'America/Santiago' THEN "performedAt" AT TIME ZONE 'America/Santiago' ELSE "performedAt" AT TIME ZONE 'UTC' END);

-- ApsCareerMatrix.updatedAt (DISPARADOR)
INSERT INTO tz_rectificacion (lote, tabla, columna, fila_id, valor_original, zona_aplicada, criterio, certeza)
  SELECT 'TZ-01', 'ApsCareerMatrix', 'updatedAt', x.id::text, x."updatedAt"::text, 'America/Santiago', 'DISPARADOR_RELOJ_BASE', 'ALTA'
  FROM "ApsCareerMatrix" x WHERE x."updatedAt" IS NOT NULL;
ALTER TABLE "ApsCareerMatrix" ALTER COLUMN "updatedAt" TYPE TIMESTAMPTZ(3) USING (CASE WHEN tz_zona_registrada('ApsCareerMatrix', 'updatedAt', id::text) = 'America/Santiago' THEN "updatedAt" AT TIME ZONE 'America/Santiago' ELSE "updatedAt" AT TIME ZONE 'UTC' END);

-- ApsSalaryScale.updatedAt (DISPARADOR)
INSERT INTO tz_rectificacion (lote, tabla, columna, fila_id, valor_original, zona_aplicada, criterio, certeza)
  SELECT 'TZ-01', 'ApsSalaryScale', 'updatedAt', x.id::text, x."updatedAt"::text, 'America/Santiago', 'DISPARADOR_RELOJ_BASE', 'ALTA'
  FROM "ApsSalaryScale" x WHERE x."updatedAt" IS NOT NULL;
ALTER TABLE "ApsSalaryScale" ALTER COLUMN "updatedAt" TYPE TIMESTAMPTZ(3) USING (CASE WHEN tz_zona_registrada('ApsSalaryScale', 'updatedAt', id::text) = 'America/Santiago' THEN "updatedAt" AT TIME ZONE 'America/Santiago' ELSE "updatedAt" AT TIME ZONE 'UTC' END);

-- PayrollConceptAccountRule.updatedAt (DISPARADOR)
INSERT INTO tz_rectificacion (lote, tabla, columna, fila_id, valor_original, zona_aplicada, criterio, certeza)
  SELECT 'TZ-01', 'PayrollConceptAccountRule', 'updatedAt', x.id::text, x."updatedAt"::text, 'America/Santiago', 'DISPARADOR_RELOJ_BASE', 'ALTA'
  FROM "PayrollConceptAccountRule" x WHERE x."updatedAt" IS NOT NULL;
ALTER TABLE "PayrollConceptAccountRule" ALTER COLUMN "updatedAt" TYPE TIMESTAMPTZ(3) USING (CASE WHEN tz_zona_registrada('PayrollConceptAccountRule', 'updatedAt', id::text) = 'America/Santiago' THEN "updatedAt" AT TIME ZONE 'America/Santiago' ELSE "updatedAt" AT TIME ZONE 'UTC' END);

-- TransitAccountMapping.updatedAt (DISPARADOR)
INSERT INTO tz_rectificacion (lote, tabla, columna, fila_id, valor_original, zona_aplicada, criterio, certeza)
  SELECT 'TZ-01', 'TransitAccountMapping', 'updatedAt', x.id::text, x."updatedAt"::text, 'America/Santiago', 'DISPARADOR_RELOJ_BASE', 'ALTA'
  FROM "TransitAccountMapping" x WHERE x."updatedAt" IS NOT NULL;
ALTER TABLE "TransitAccountMapping" ALTER COLUMN "updatedAt" TYPE TIMESTAMPTZ(3) USING (CASE WHEN tz_zona_registrada('TransitAccountMapping', 'updatedAt', id::text) = 'America/Santiago' THEN "updatedAt" AT TIME ZONE 'America/Santiago' ELSE "updatedAt" AT TIME ZONE 'UTC' END);

-- aus_solicitud.updatedAt (CUID_O_LOCAL)
INSERT INTO tz_rectificacion (lote, tabla, columna, fila_id, valor_original, zona_aplicada, criterio, certeza)
  SELECT 'TZ-01', 'aus_solicitud', 'updatedAt', x.id::text, x."updatedAt"::text, CASE WHEN (x.id::text ~ '^c[0-9a-z]{24}$') AND abs(extract(epoch from (x."updatedAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'UTC' ELSE 'America/Santiago' END, CASE WHEN (x.id::text ~ '^c[0-9a-z]{24}$') AND abs(extract(epoch from (x."updatedAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'CUID_CREACION_UTC' ELSE 'DISPARADOR_RELOJ_BASE' END, 'ALTA'
  FROM "aus_solicitud" x WHERE x."updatedAt" IS NOT NULL;
ALTER TABLE "aus_solicitud" ALTER COLUMN "updatedAt" TYPE TIMESTAMPTZ(3) USING (CASE WHEN tz_zona_registrada('aus_solicitud', 'updatedAt', id::text) = 'America/Santiago' THEN "updatedAt" AT TIME ZONE 'America/Santiago' ELSE "updatedAt" AT TIME ZONE 'UTC' END);

-- FinancialAccount.updatedAt (CUID_O_LOCAL)
INSERT INTO tz_rectificacion (lote, tabla, columna, fila_id, valor_original, zona_aplicada, criterio, certeza)
  SELECT 'TZ-01', 'FinancialAccount', 'updatedAt', x.id::text, x."updatedAt"::text, CASE WHEN (x.id::text ~ '^c[0-9a-z]{24}$') AND abs(extract(epoch from (x."updatedAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'UTC' ELSE 'America/Santiago' END, CASE WHEN (x.id::text ~ '^c[0-9a-z]{24}$') AND abs(extract(epoch from (x."updatedAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'CUID_CREACION_UTC' ELSE 'DISPARADOR_RELOJ_BASE' END, 'ALTA'
  FROM "FinancialAccount" x WHERE x."updatedAt" IS NOT NULL;
ALTER TABLE "FinancialAccount" ALTER COLUMN "updatedAt" TYPE TIMESTAMPTZ(3) USING (CASE WHEN tz_zona_registrada('FinancialAccount', 'updatedAt', id::text) = 'America/Santiago' THEN "updatedAt" AT TIME ZONE 'America/Santiago' ELSE "updatedAt" AT TIME ZONE 'UTC' END);

-- TransitAccount.updatedAt (CUID_O_LOCAL)
INSERT INTO tz_rectificacion (lote, tabla, columna, fila_id, valor_original, zona_aplicada, criterio, certeza)
  SELECT 'TZ-01', 'TransitAccount', 'updatedAt', x.id::text, x."updatedAt"::text, CASE WHEN (x.id::text ~ '^c[0-9a-z]{24}$') AND abs(extract(epoch from (x."updatedAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'UTC' ELSE 'America/Santiago' END, CASE WHEN (x.id::text ~ '^c[0-9a-z]{24}$') AND abs(extract(epoch from (x."updatedAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'CUID_CREACION_UTC' ELSE 'DISPARADOR_RELOJ_BASE' END, 'ALTA'
  FROM "TransitAccount" x WHERE x."updatedAt" IS NOT NULL;
ALTER TABLE "TransitAccount" ALTER COLUMN "updatedAt" TYPE TIMESTAMPTZ(3) USING (CASE WHEN tz_zona_registrada('TransitAccount', 'updatedAt', id::text) = 'America/Santiago' THEN "updatedAt" AT TIME ZONE 'America/Santiago' ELSE "updatedAt" AT TIME ZONE 'UTC' END);

-- MasterDataHistory.performedAt (MIXTO)
INSERT INTO tz_rectificacion (lote, tabla, columna, fila_id, valor_original, zona_aplicada, criterio, certeza)
  SELECT 'TZ-01', 'MasterDataHistory', 'performedAt', x.id::text, x."performedAt"::text, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'America/Santiago' WHEN abs(extract(epoch from (x."performedAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'UTC' WHEN abs(extract(epoch from (x."performedAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'America/Santiago' ELSE 'UTC' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') THEN 'ID_FUNCION_SQL' WHEN abs(extract(epoch from (x."performedAt" - tz_cuid_instante(x.id::text)))) <= 900 THEN 'CUID_CREACION_UTC' WHEN abs(extract(epoch from (x."performedAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'CUID_CREACION_LOCAL' ELSE 'SIN_EVIDENCIA_SUPUESTO_PRISMA' END, CASE WHEN NOT (x.id::text ~ '^c[0-9a-z]{24}$') OR abs(extract(epoch from (x."performedAt" - tz_cuid_instante(x.id::text)))) <= 900 OR abs(extract(epoch from (x."performedAt" - ((tz_cuid_instante(x.id::text) at time zone 'UTC') at time zone 'America/Santiago')))) <= 900 THEN 'ALTA' ELSE 'MEDIA' END
  FROM "MasterDataHistory" x WHERE x."performedAt" IS NOT NULL;
ALTER TABLE "MasterDataHistory" ALTER COLUMN "performedAt" TYPE TIMESTAMPTZ(3) USING (CASE WHEN tz_zona_registrada('MasterDataHistory', 'performedAt', id::text) = 'America/Santiago' THEN "performedAt" AT TIME ZONE 'America/Santiago' ELSE "performedAt" AT TIME ZONE 'UTC' END);

