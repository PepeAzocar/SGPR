-- TZ-01 — Reversión de la conversión horaria (solo si fuese necesario; el respaldo previo es la recuperación completa).
-- Devuelve cada columna convertida a timestamp sin zona con su valor ORIGINAL exacto: la zona aplicada a cada fila
-- está registrada en tz_rectificacion (America/Santiago → hora local original; UTC → UTC original).
-- Uso: psql -v ON_ERROR_STOP=1 -d <base> -f scripts/tz-revertir.sql   (luego: prisma migrate resolve --rolled-back 20270108090000_tz01_zona_horaria)
BEGIN;
SET LOCAL timezone = 'UTC';
DO $$ DECLARE r record; BEGIN
  -- Las 25 columnas convertidas por TZ-01 (incluidas las que no tenían filas).
  FOR r IN SELECT * FROM (VALUES ('PositionCatalogItem','createdAt'),('PositionCatalogItem','updatedAt'),('ProfessionSpecialty','createdAt'),('ProfessionSpecialty','updatedAt'),('PayrollConcept','createdAt'),('PayrollConcept','updatedAt'),('PayrollDataItem','createdAt'),('PayrollFormula','createdAt'),('PayrollParameter','createdAt'),('PayrollParameterValue','createdAt'),('PayrollTable','createdAt'),('LegalParameterChange','changedAt'),('BienniumPolicyVersion','recordedAt'),('SecurityAuditLog','createdAt'),('gd_auditoria','performedAt'),('OrgUnitVersion','performedAt'),('PositionVersion','performedAt'),('ApsCareerMatrix','updatedAt'),('ApsSalaryScale','updatedAt'),('PayrollConceptAccountRule','updatedAt'),('TransitAccountMapping','updatedAt'),('aus_solicitud','updatedAt'),('FinancialAccount','updatedAt'),('TransitAccount','updatedAt'),('MasterDataHistory','performedAt')) AS c(tabla, columna) LOOP
    EXECUTE format('ALTER TABLE %I ALTER COLUMN %I TYPE timestamp(3) USING (CASE WHEN tz_zona_registrada(%L, %L, id::text) = %L THEN %I AT TIME ZONE %L ELSE %I AT TIME ZONE %L END)',
      r.tabla, r.columna, r.tabla, r.columna, 'America/Santiago', r.columna, 'America/Santiago', r.columna, 'UTC');
  END LOOP;
END $$;
-- Comprobación: cada valor revertido es idéntico al original registrado.
DO $$ DECLARE r record; n int; BEGIN
  FOR r IN SELECT DISTINCT tabla, columna FROM tz_rectificacion WHERE lote = 'TZ-01' LOOP
    EXECUTE format('SELECT count(*) FROM tz_rectificacion t JOIN %I x ON x.id::text = t.fila_id WHERE t.lote = %L AND t.tabla = %L AND t.columna = %L AND x.%I::text IS DISTINCT FROM t.valor_original', r.tabla, 'TZ-01', r.tabla, r.columna, r.columna) INTO n;
    IF n > 0 THEN RAISE EXCEPTION 'TZ-01: % filas de %.% no recuperan su valor original', n, r.tabla, r.columna; END IF;
  END LOOP;
END $$;
COMMIT;
