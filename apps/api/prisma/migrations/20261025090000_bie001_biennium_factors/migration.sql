-- BIE-001: tabla de factores de bienios por régimen jurídico, versionada y con vigencias.
-- Migración aditiva. Los factores los ingresa el operador (no hay valores precargados).

CREATE TABLE "BienniumFactorTable" (
    "id" TEXT NOT NULL,
    "laborRegimeId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3),
    "status" VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
    "source" VARCHAR(300),
    "notes" VARCHAR(500),
    "createdBy" VARCHAR(150),
    "activatedBy" VARCHAR(150),
    "activatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "BienniumFactorTable_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BienniumFactorTable_status_check" CHECK ("status" IN ('DRAFT', 'ACTIVE', 'INACTIVE')),
    CONSTRAINT "BienniumFactorTable_dates_check" CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom")
);
CREATE UNIQUE INDEX "BienniumFactorTable_laborRegimeId_version_key" ON "BienniumFactorTable"("laborRegimeId", "version");
ALTER TABLE "BienniumFactorTable" ADD CONSTRAINT "BienniumFactorTable_laborRegimeId_fkey" FOREIGN KEY ("laborRegimeId") REFERENCES "LaborRegime"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- Sin vigencias superpuestas entre versiones activas del mismo régimen.
ALTER TABLE "BienniumFactorTable" ADD CONSTRAINT "BienniumFactorTable_no_overlap"
  EXCLUDE USING gist ("laborRegimeId" WITH =, daterange("effectiveFrom"::date, "effectiveTo"::date, '[]') WITH &&) WHERE ("status" = 'ACTIVE');

CREATE TABLE "BienniumFactor" (
    "id" TEXT NOT NULL,
    "tableId" TEXT NOT NULL,
    "bienniumNumber" INTEGER NOT NULL,
    "factor" DECIMAL(7,4) NOT NULL,
    CONSTRAINT "BienniumFactor_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BienniumFactor_number_check" CHECK ("bienniumNumber" BETWEEN 0 AND 15),
    CONSTRAINT "BienniumFactor_factor_check" CHECK ("factor" >= 0)
);
CREATE UNIQUE INDEX "BienniumFactor_tableId_bienniumNumber_key" ON "BienniumFactor"("tableId", "bienniumNumber");
ALTER TABLE "BienniumFactor" ADD CONSTRAINT "BienniumFactor_tableId_fkey" FOREIGN KEY ("tableId") REFERENCES "BienniumFactorTable"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Una versión activa o inactiva (historia) no se modifica: sus factores tampoco.
CREATE OR REPLACE FUNCTION biennium_factor_guard() RETURNS trigger AS $$
DECLARE st VARCHAR(20);
BEGIN
  IF TG_TABLE_NAME = 'BienniumFactor' THEN
    SELECT "status" INTO st FROM "BienniumFactorTable" WHERE "id" = COALESCE(NEW."tableId", OLD."tableId");
    IF st <> 'DRAFT' THEN RAISE EXCEPTION 'BIENNIUM_GUARD: los factores de una versión activa o histórica no se modifican'; END IF;
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'DRAFT' THEN RAISE EXCEPTION 'BIENNIUM_GUARD: una versión activa o histórica no se elimina'; END IF;
    RETURN OLD;
  END IF;
  IF OLD."status" <> 'DRAFT' AND (NEW."laborRegimeId", NEW."version", NEW."effectiveFrom") IS DISTINCT FROM (OLD."laborRegimeId", OLD."version", OLD."effectiveFrom") THEN
    RAISE EXCEPTION 'BIENNIUM_GUARD: una versión activa o histórica solo admite su cierre de vigencia';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "BienniumFactorTable_guard" BEFORE UPDATE OR DELETE ON "BienniumFactorTable" FOR EACH ROW EXECUTE FUNCTION biennium_factor_guard();
CREATE TRIGGER "BienniumFactor_guard" BEFORE INSERT OR UPDATE OR DELETE ON "BienniumFactor" FOR EACH ROW EXECUTE FUNCTION biennium_factor_guard();
