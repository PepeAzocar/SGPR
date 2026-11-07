-- AFP: historial íntegro y auditable (no modifica ni borra registros existentes).
-- 1) Anulación lógica (nunca eliminación física) de afiliaciones erróneas.
ALTER TYPE "AffiliationStatus" ADD VALUE IF NOT EXISTS 'ANNULLED';

-- 2) La tasa obligatoria es una instantánea del parámetro versionado a la fecha de vigencia:
--    sin parámetro vigente queda vacía (no se asume un 10 % fijo). Los valores existentes no cambian.
ALTER TABLE "EmployeeAfp" ALTER COLUMN "mandatoryContributionPct" DROP DEFAULT;
ALTER TABLE "EmployeeAfp" ALTER COLUMN "mandatoryContributionPct" DROP NOT NULL;

-- 3) Coherencia de vigencias y una sola afiliación válida por colaborador en cada fecha.
ALTER TABLE "EmployeeAfp" ADD CONSTRAINT "EmployeeAfp_vigencia_ordenada" CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom");
CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE "EmployeeAfp" ADD CONSTRAINT "EmployeeAfp_sin_traslape" EXCLUDE USING gist (
  "employeeId" WITH =,
  daterange("effectiveFrom"::date, COALESCE(("effectiveTo"::date + 1), 'infinity'::date), '[)') WITH &&
) WHERE ("status" IN ('ACTIVE', 'FINISHED'));

-- 4) Bitácora inmutable de altas, cierres automáticos, correcciones y anulaciones.
CREATE TABLE "afp_auditoria" (
  "id"            TEXT PRIMARY KEY,
  "employeeAfpId" TEXT NOT NULL REFERENCES "EmployeeAfp"("id") ON DELETE RESTRICT,
  "employeeId"    TEXT NOT NULL,
  "action"        VARCHAR(20) NOT NULL CHECK ("action" IN ('ALTA', 'CIERRE_AUTOMATICO', 'CORRECCION', 'ANULACION')),
  "before"        JSONB,
  "after"         JSONB,
  "reason"        VARCHAR(500),
  "performedBy"   VARCHAR(150) NOT NULL,
  "performedAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "afp_auditoria_afiliacion_idx" ON "afp_auditoria" ("employeeAfpId", "performedAt");
CREATE INDEX "afp_auditoria_colaborador_idx" ON "afp_auditoria" ("employeeId", "performedAt");
CREATE TRIGGER afp_auditoria_inmutable BEFORE UPDATE OR DELETE ON "afp_auditoria" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();
