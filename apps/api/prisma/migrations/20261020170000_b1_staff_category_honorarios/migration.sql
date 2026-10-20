-- GPR Fase 13 / B1: estamentos (D10), régimen Honorarios (D2) y familia del motor (D1).
-- Migración aditiva: no elimina filas ni columnas. El tipo de contrato
-- CODIGO_TRABAJO/HONORARIOS se conserva (solo se cierra) por compatibilidad histórica.

-- CreateEnum
CREATE TYPE "PayrollEngineRegime" AS ENUM ('CODIGO_TRABAJO', 'ESTATUTO_DOCENTE', 'ASISTENTES_EDUCACION', 'APS_19378', 'HONORARIOS');

-- AlterTable
ALTER TABLE "LaborRegime" ADD COLUMN     "engineRegime" "PayrollEngineRegime";

-- CreateTable
CREATE TABLE "StaffCategory" (
    "id" TEXT NOT NULL,
    "code" VARCHAR(30) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "description" VARCHAR(500),
    "laborRegimeId" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "effectiveFrom" TIMESTAMP(3),
    "effectiveTo" TIMESTAMP(3),
    "createdBy" VARCHAR(150),
    "updatedBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StaffCategory_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "StaffCategory_laborRegimeId_code_key" ON "StaffCategory"("laborRegimeId", "code");

-- AddForeignKey
ALTER TABLE "StaffCategory" ADD CONSTRAINT "StaffCategory_laborRegimeId_fkey" FOREIGN KEY ("laborRegimeId") REFERENCES "LaborRegime"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "StaffCategory" ADD CONSTRAINT "StaffCategory_effective_range_check" CHECK ("effectiveTo" IS NULL OR "effectiveFrom" IS NULL OR "effectiveTo" >= "effectiveFrom");

-- ---------------------------------------------------------------------------
-- D2: Honorarios como régimen jurídico independiente del Código del Trabajo.
-- ---------------------------------------------------------------------------
INSERT INTO "LaborRegime" ("id", "code", "name", "mainNorm", "isActive", "createdAt", "updatedAt")
VALUES ('regime-honorarios', 'HONORARIOS', 'Honorarios', NULL, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "ContractType" ("id", "code", "name", "laborRegimeId", "requiresEndDate", "allowsExtension", "allowsIndefiniteConversion", "payrollRelevant", "isActive", "createdAt", "updatedAt")
SELECT 'contract-type-honorarios', 'HONORARIOS', 'Honorarios', lr."id", true, true, false, false, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "LaborRegime" lr WHERE lr."code" = 'HONORARIOS'
ON CONFLICT ("laborRegimeId", "code") DO NOTHING;

-- El tipo antiguo CODIGO_TRABAJO/HONORARIOS deja de admitir contratos nuevos.
-- No se elimina: los contratos históricos que lo usen siguen siendo legibles y
-- el motor los clasifica como HONORARIOS (resolveEngineRegime).
UPDATE "ContractType" ct
SET "isActive" = false,
    "effectiveTo" = COALESCE(ct."effectiveTo", CURRENT_DATE::timestamp),
    "updatedAt" = CURRENT_TIMESTAMP
FROM "LaborRegime" lr
WHERE lr."id" = ct."laborRegimeId" AND lr."code" = 'CODIGO_TRABAJO' AND ct."code" = 'HONORARIOS';

-- D1: familia del motor por régimen. Los regímenes sin familia (Ley 21.109,
-- Estatutos Administrativo y Municipal, Otro) quedan en NULL: no calculables.
UPDATE "LaborRegime" SET "engineRegime" = 'CODIGO_TRABAJO'       WHERE "code" = 'CODIGO_TRABAJO';
UPDATE "LaborRegime" SET "engineRegime" = 'ESTATUTO_DOCENTE'     WHERE "code" = 'LEY_19070';
UPDATE "LaborRegime" SET "engineRegime" = 'ASISTENTES_EDUCACION' WHERE "code" = 'LEY_19464';
UPDATE "LaborRegime" SET "engineRegime" = 'APS_19378'            WHERE "code" = 'LEY_19378';
UPDATE "LaborRegime" SET "engineRegime" = 'HONORARIOS'           WHERE "code" = 'HONORARIOS';

-- ---------------------------------------------------------------------------
-- D10: estamento obligatorio en el contrato.
-- ---------------------------------------------------------------------------
-- Estamento GENERAL para Código del Trabajo y Honorarios (el resto se define
-- en el mantenedor), y para todo régimen que ya tenga contratos registrados.
INSERT INTO "StaffCategory" ("id", "code", "name", "description", "laborRegimeId", "isActive", "createdAt", "updatedAt")
SELECT 'staff-' || lower(lr."code") || '-general', 'GENERAL', 'General',
       'Estamento por defecto del régimen', lr."id", true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "LaborRegime" lr
WHERE lr."code" IN ('CODIGO_TRABAJO', 'HONORARIOS')
   OR EXISTS (SELECT 1 FROM "Contract" c WHERE c."laborRegimeId" = lr."id")
ON CONFLICT ("laborRegimeId", "code") DO NOTHING;

ALTER TABLE "Contract" ADD COLUMN     "staffCategoryId" TEXT;

UPDATE "Contract" c
SET "staffCategoryId" = sc."id"
FROM "StaffCategory" sc
WHERE sc."laborRegimeId" = c."laborRegimeId" AND sc."code" = 'GENERAL' AND c."staffCategoryId" IS NULL;

ALTER TABLE "Contract" ALTER COLUMN "staffCategoryId" SET NOT NULL;

-- AddForeignKey
ALTER TABLE "Contract" ADD CONSTRAINT "Contract_staffCategoryId_fkey" FOREIGN KEY ("staffCategoryId") REFERENCES "StaffCategory"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Coherencia de fechas del contrato.
ALTER TABLE "Contract" ADD CONSTRAINT "Contract_date_range_check" CHECK ("endDate" IS NULL OR "endDate" >= "startDate");

-- Sin traslapes entre contratos activos del mismo colaborador y estamento.
-- Las fechas son días calendario; ambos extremos son inclusivos y un término
-- NULL es vigencia abierta. Contratos de estamentos distintos pueden coexistir.
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE "Contract" ADD CONSTRAINT "Contract_no_overlap_same_staff_category"
  EXCLUDE USING gist (
    "employeeId" WITH =,
    "staffCategoryId" WITH =,
    daterange(("startDate")::date, ("endDate")::date, '[]') WITH &&
  ) WHERE ("isActive");
