-- Mantenedores integrales: APV y Salud con historial íntegro y bitácora común.
-- No modifica ni borra registros existentes.

-- 1) Anulación lógica de productos de ahorro erróneos (AFP y Salud ya usan AffiliationStatus.ANNULLED).
ALTER TYPE "PensionSavingStatus" ADD VALUE IF NOT EXISTS 'ANNULLED';

-- 2) Coherencia de vigencias y sin traslapes. Los reemplazos del mismo día ya existentes ([D, D] FINISHED,
--    ver withoutSameDayReplaced) quedan fuera de la exclusión: son historia válida y no se tocan.
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE "HealthAffiliation" ADD CONSTRAINT "HealthAffiliation_vigencia_ordenada" CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom");
ALTER TABLE "HealthAffiliation" ADD CONSTRAINT "HealthAffiliation_sin_traslape" EXCLUDE USING gist (
  "employeeId" WITH =,
  daterange("effectiveFrom"::date, COALESCE(("effectiveTo"::date + 1), 'infinity'::date), '[)') WITH &&
) WHERE ("status" IN ('ACTIVE', 'FINISHED') AND NOT ("status" = 'FINISHED' AND "effectiveTo" = "effectiveFrom"));

ALTER TABLE "EmployeePensionSaving" ADD CONSTRAINT "EmployeePensionSaving_vigencia_ordenada" CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom");
ALTER TABLE "EmployeePensionSaving" ADD CONSTRAINT "EmployeePensionSaving_sin_traslape" EXCLUDE USING gist (
  "employeeId" WITH =,
  "productType" WITH =,
  daterange("effectiveFrom"::date, COALESCE(("effectiveTo"::date + 1), 'infinity'::date), '[)') WITH &&
) WHERE ("status" IN ('ACTIVE', 'SUSPENDED', 'FINISHED') AND NOT ("status" = 'FINISHED' AND "effectiveTo" = "effectiveFrom"));

-- 3) Vigencia ordenada en los catálogos previsionales. NOT VALID: rige para lo nuevo sin reescribir lo existente.
ALTER TABLE "AfpEntity" ADD CONSTRAINT "AfpEntity_vigencia_ordenada" CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom") NOT VALID;
ALTER TABLE "HealthInstitution" ADD CONSTRAINT "HealthInstitution_vigencia_ordenada" CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom") NOT VALID;

-- 4) Bitácora común e inmutable: usuario, fecha, operación, valores anteriores y nuevos, motivo.
--    Sin llave foránea: debe sobrevivir a la eliminación física permitida del registro auditado.
CREATE TABLE "mantenedor_auditoria" (
  "id"          TEXT PRIMARY KEY,
  "entity"      VARCHAR(60) NOT NULL,
  "entityId"    TEXT NOT NULL,
  "employeeId"  TEXT,
  "action"      VARCHAR(30) NOT NULL,
  "before"      JSONB,
  "after"       JSONB,
  "reason"      VARCHAR(500),
  "performedBy" VARCHAR(150) NOT NULL,
  "performedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "mantenedor_auditoria_registro_idx" ON "mantenedor_auditoria" ("entity", "entityId", "performedAt");
CREATE INDEX "mantenedor_auditoria_colaborador_idx" ON "mantenedor_auditoria" ("employeeId", "performedAt");
CREATE TRIGGER mantenedor_auditoria_inmutable BEFORE UPDATE OR DELETE ON "mantenedor_auditoria" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();
