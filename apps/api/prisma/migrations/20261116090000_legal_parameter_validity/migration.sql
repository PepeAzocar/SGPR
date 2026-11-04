-- PARAM-VIG-01: vigencias prolongadas de parámetros legales.
-- 1) Bitácora append-only de cambios de vigencia y estado (historial de modificaciones).
-- 2) Consolidación de datos: términos artificiales abiertos, UF mal digitada anulada y tabla
--    normativa del Impuesto Único permanente desde 2026-12-01 (sin más registros mensuales).
-- Ningún valor, inicio ni fuente aprobada se modifica; las liquidaciones no se tocan.

CREATE TABLE "LegalParameterChange" (
  "id"               TEXT         NOT NULL DEFAULT gen_random_uuid()::text,
  "legalParameterId" TEXT         NOT NULL,
  "parameterCode"    VARCHAR(80)  NOT NULL,
  "scopeKey"         VARCHAR(80)  NOT NULL,
  "version"          INTEGER      NOT NULL,
  "field"            VARCHAR(40)  NOT NULL,
  "oldValue"         VARCHAR(100),
  "newValue"         VARCHAR(100),
  "reason"           VARCHAR(500),
  "changedBy"        VARCHAR(150),
  "changedAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LegalParameterChange_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "LegalParameterChange_legalParameterId_fkey" FOREIGN KEY ("legalParameterId") REFERENCES "LegalParameter"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "LegalParameterChange_legalParameterId_changedAt_idx" ON "LegalParameterChange"("legalParameterId", "changedAt");

CREATE OR REPLACE FUNCTION legal_parameter_change_log() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  why text := NULLIF(current_setting('gpr.legal_parameter_reason', true), '');
BEGIN
  IF NEW."effectiveTo" IS DISTINCT FROM OLD."effectiveTo" THEN
    INSERT INTO "LegalParameterChange"("legalParameterId", "parameterCode", "scopeKey", "version", "field", "oldValue", "newValue", "reason", "changedBy")
    VALUES (NEW.id, NEW."parameterCode", NEW."scopeKey", NEW.version, 'effectiveTo',
            COALESCE(to_char(OLD."effectiveTo", 'YYYY-MM-DD'), 'abierta'), COALESCE(to_char(NEW."effectiveTo", 'YYYY-MM-DD'), 'abierta'), why, NEW."updatedBy");
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO "LegalParameterChange"("legalParameterId", "parameterCode", "scopeKey", "version", "field", "oldValue", "newValue", "reason", "changedBy")
    VALUES (NEW.id, NEW."parameterCode", NEW."scopeKey", NEW.version, 'status', OLD.status::text, NEW.status::text, COALESCE(why, NEW."annulReason"), NEW."updatedBy");
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER legal_parameter_change_log AFTER UPDATE ON "LegalParameter" FOR EACH ROW EXECUTE FUNCTION legal_parameter_change_log();

CREATE OR REPLACE FUNCTION legal_parameter_change_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'LEGAL_PARAMETER_GUARD: la bitácora de cambios de parámetros legales es de solo agregado';
END $$;
CREATE TRIGGER legal_parameter_change_guard BEFORE UPDATE OR DELETE ON "LegalParameterChange" FOR EACH ROW EXECUTE FUNCTION legal_parameter_change_guard();

-- ---------------------------------------------------------------------------
-- Consolidación de datos (solo filas que calzan exactamente; en bases nuevas no hace nada).
-- ---------------------------------------------------------------------------

-- SIS 1,78 % y CEV 0,72 % (Ley 21.735, desde 2026-08-01): el término 2026-10-31 era artificial.
-- Rigen hasta que se apruebe la tasa que los reemplace (SIS + CEV = 2,5 %; total 3,5 %).
SELECT set_config('gpr.legal_parameter_reason', 'PARAM-VIG-01: término artificial retirado; la tasa rige hasta que una nueva versión aprobada la reemplace', true);
UPDATE "LegalParameter" SET "effectiveTo" = NULL, "updatedBy" = 'migracion-20261116-param-vigencias'
 WHERE status = 'APPROVED' AND "isExample" = false AND "scopeKey" = 'GLOBAL' AND "effectiveFrom" = '2026-08-01' AND "effectiveTo" = '2026-10-31'
   AND (("parameterCode" = 'SIS_TASA_PCT' AND "numericValue" = 1.78) OR ("parameterCode" = 'APORTE_EMPLEADOR_21735_CEV_PCT' AND "numericValue" = 0.72));

-- Topes imponibles 90 UF y 135,2 UF: reajustes anuales que rigen hasta la resolución siguiente.
SELECT set_config('gpr.legal_parameter_reason', 'PARAM-VIG-01: tope anual con vigencia abierta hasta el reajuste siguiente (aviso de revisión anual)', true);
UPDATE "LegalParameter" SET "effectiveTo" = NULL, "updatedBy" = 'migracion-20261116-param-vigencias'
 WHERE status = 'APPROVED' AND "isExample" = false AND "scopeKey" = 'GLOBAL' AND "effectiveFrom" = '2026-02-01' AND "effectiveTo" = '2026-12-31'
   AND (("parameterCode" = 'TOPE_IMPONIBLE_AFP_SALUD_UF' AND "numericValue" = 90) OR ("parameterCode" = 'TOPE_IMPONIBLE_AFC_UF' AND "numericValue" = 135.2));

-- UF del 2026-11-01 registrada con el valor de la UTM de noviembre ($72.440): se anula (no se borra).
SELECT set_config('gpr.legal_parameter_reason', '', true);
UPDATE "LegalParameter" SET status = 'ANNULLED', "annulledBy" = 'migracion-20261116-param-vigencias', "annulledAt" = now(),
       "annulReason" = 'PARAM-VIG-01: el valor 72.440 es la UTM de noviembre 2026, no la UF (UF del 31-10-2026: 41.247,63); registre la UF oficial del día',
       "updatedBy" = 'migracion-20261116-param-vigencias'
 WHERE "parameterCode" = 'UF' AND status = 'APPROVED' AND "effectiveFrom" = '2026-11-01' AND "numericValue" = 72440 AND "lockedAt" IS NULL;

-- Tabla normativa permanente del IUSC desde 2026-12-01 (tramos idénticos a la versión de noviembre,
-- verificada): ya no se registra una versión por mes; CT-08 v2 genera la tabla en pesos con la UTM.
DO $$
DECLARE src "LegalParameter"%ROWTYPE; newid text := gen_random_uuid()::text; nextv int;
BEGIN
  SELECT * INTO src FROM "LegalParameter" WHERE "parameterCode" = 'IUSC_TABLA_MENSUAL' AND status = 'APPROVED' AND "effectiveFrom" = '2026-11-01' AND "effectiveTo" = '2026-11-30';
  IF NOT FOUND THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM "LegalParameter" WHERE "parameterCode" = 'IUSC_TABLA_MENSUAL' AND status <> 'ANNULLED' AND ("effectiveTo" IS NULL OR "effectiveTo" >= '2026-12-01')) THEN RETURN; END IF;
  SELECT max(version) + 1 INTO nextv FROM "LegalParameter" WHERE "parameterCode" = 'IUSC_TABLA_MENSUAL' AND "scopeKey" = 'GLOBAL';
  INSERT INTO "LegalParameter"(id, "parameterCode", "parameterName", category, "effectiveFrom", "effectiveTo", "legalReference", "articleNumber", version, "isActive", "scopeKey", unit,
    periodicity, status, "isExample", "sourceName", "sourceUrl", "sourceDocument", "sourcePublishedAt", "verifiedAt", "verificationNotes", "normativeStatus", "verifiedBy", "loadBatch", "createdBy", "updatedBy", "updatedAt")
  VALUES (newid, src."parameterCode", src."parameterName", src.category, '2026-12-01', NULL, src."legalReference", src."articleNumber", nextv, true, 'GLOBAL', src.unit,
    'RANGE', 'DRAFT', false, src."sourceName", src."sourceUrl", src."sourceDocument", src."sourcePublishedAt", now(),
    'PARAM-VIG-01: tramos copiados de v' || src.version || ' (tabla normativa 2026, art. 43 N°1 LIR); sin cambio normativo conocido', 'VERIFIED', 'migracion-20261116-param-vigencias',
    'PARAM-VIG-01-2026-11-04', 'migracion-20261116-param-vigencias', 'migracion-20261116-param-vigencias', now());
  INSERT INTO "TaxBracket"(id, "validFrom", "fromUtm", "toUtm", factor, "deductionUtm", "legalParameterId")
    SELECT gen_random_uuid()::text, '2026-12-01', "fromUtm", "toUtm", factor, "deductionUtm", newid FROM "TaxBracket" WHERE "legalParameterId" = src.id;
  PERFORM set_config('gpr.legal_parameter_reason', 'PARAM-VIG-01: tabla normativa permanente (vigencia abierta); pendiente de ratificación', true);
  UPDATE "LegalParameter" SET status = 'APPROVED', "approvedBy" = 'migracion-20261116-param-vigencias', "approvedAt" = now(), "approvalOrigin" = 'IMPLEMENTATION_LOAD' WHERE id = newid;
  PERFORM set_config('gpr.legal_parameter_reason', '', true);
END $$;
