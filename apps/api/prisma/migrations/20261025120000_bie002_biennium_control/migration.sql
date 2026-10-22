-- BIE-002: Control de Bienios (Gestión de Personas). Migración aditiva: antecedentes de
-- experiencia con documentos y eliminación lógica, política configurable y la Clase de Datos
-- BIE alimentada por la consolidación (alcance del colaborador: la experiencia abarca empleadores).

ALTER TYPE "PayrollDataOrigin" ADD VALUE IF NOT EXISTS 'BIENNIUM';

CREATE TABLE "EmployeeExperienceRecord" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "institutionId" TEXT NOT NULL,
    "positionName" VARCHAR(150),
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "days" INTEGER NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'REGISTERED',
    "certifiedBy" VARCHAR(150),
    "certifiedAt" TIMESTAMP(3),
    "approvedBy" VARCHAR(150),
    "approvedAt" TIMESTAMP(3),
    "resolutionNumber" VARCHAR(60),
    "notes" VARCHAR(500),
    "deletedAt" TIMESTAMP(3),
    "deletedBy" VARCHAR(150),
    "deleteReason" VARCHAR(300),
    "createdBy" VARCHAR(150),
    "updatedBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "EmployeeExperienceRecord_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "EmployeeExperienceRecord_status_check" CHECK ("status" IN ('REGISTERED', 'CERTIFIED', 'APPROVED')),
    CONSTRAINT "EmployeeExperienceRecord_dates_check" CHECK ("endDate" >= "startDate"),
    CONSTRAINT "EmployeeExperienceRecord_days_check" CHECK ("days" > 0)
);
CREATE INDEX "EmployeeExperienceRecord_employeeId_idx" ON "EmployeeExperienceRecord"("employeeId");
ALTER TABLE "EmployeeExperienceRecord" ADD CONSTRAINT "EmployeeExperienceRecord_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EmployeeExperienceRecord" ADD CONSTRAINT "EmployeeExperienceRecord_institutionId_fkey" FOREIGN KEY ("institutionId") REFERENCES "ApsLaborInstitution"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "EmployeeExperienceDocument" (
    "id" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "documentType" VARCHAR(30) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "number" VARCHAR(60),
    "issueDate" TIMESTAMP(3),
    "reference" VARCHAR(500),
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EmployeeExperienceDocument_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "EmployeeExperienceDocument_type_check" CHECK ("documentType" IN ('CERTIFICADO', 'CONTRATO', 'RESOLUCION', 'FINIQUITO', 'OTRO'))
);
ALTER TABLE "EmployeeExperienceDocument" ADD CONSTRAINT "EmployeeExperienceDocument_recordId_fkey" FOREIGN KEY ("recordId") REFERENCES "EmployeeExperienceRecord"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Política de bienios: máximo (hasta 15) y días que completan un bienio, general o por régimen.
CREATE TABLE "BienniumPolicy" (
    "id" TEXT NOT NULL,
    "laborRegimeId" TEXT,
    "maxBienniums" INTEGER NOT NULL DEFAULT 15,
    "daysPerBiennium" INTEGER NOT NULL DEFAULT 730,
    "notes" VARCHAR(300),
    "updatedBy" VARCHAR(150),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "BienniumPolicy_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BienniumPolicy_max_check" CHECK ("maxBienniums" BETWEEN 1 AND 15),
    CONSTRAINT "BienniumPolicy_days_check" CHECK ("daysPerBiennium" > 0)
);
CREATE UNIQUE INDEX "BienniumPolicy_laborRegimeId_key" ON "BienniumPolicy"("laborRegimeId");
CREATE UNIQUE INDEX "BienniumPolicy_general_key" ON "BienniumPolicy"((1)) WHERE "laborRegimeId" IS NULL;
ALTER TABLE "BienniumPolicy" ADD CONSTRAINT "BienniumPolicy_laborRegimeId_fkey" FOREIGN KEY ("laborRegimeId") REFERENCES "LaborRegime"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- Política general: 15 bienios como máximo; 730 días (2 × 365) por bienio, ambos configurables.
INSERT INTO "BienniumPolicy" ("id", "laborRegimeId", "maxBienniums", "daysPerBiennium", "notes", "updatedAt")
VALUES ('biennium-policy-general', NULL, 15, 730, 'Política general inicial (configurable)', now());

-- Clase BIE: alimentada por el Control de Bienios (antes, antecedente complementario sin uso).
UPDATE "PayrollDataClass" SET "source" = 'Control de Bienios (Gestión de Personas): consolidación de experiencia reconocida' WHERE "code" = 'BIE';
UPDATE "PayrollDataItem" SET "scope" = 'EMPLOYEE', "description" = 'Bienios completos reconocidos por consolidación de la experiencia (todas las instituciones)'
  WHERE "code" = 'BIE.BIENIOS' AND NOT EXISTS (SELECT 1 FROM "PayrollDataRecord" r WHERE r."dataItemId" = "PayrollDataItem"."id")
    AND NOT EXISTS (SELECT 1 FROM "HrSupplementalRecord" s WHERE s."dataItemId" = "PayrollDataItem"."id");
UPDATE "PayrollDataItem" SET "scope" = 'EMPLOYEE', "name" = 'Fecha de cumplimiento del bienio', "description" = 'Fecha en que se completó el último bienio reconocido'
  WHERE "code" = 'BIE.FECHA_RECONOCIMIENTO' AND NOT EXISTS (SELECT 1 FROM "PayrollDataRecord" r WHERE r."dataItemId" = "PayrollDataItem"."id")
    AND NOT EXISTS (SELECT 1 FROM "HrSupplementalRecord" s WHERE s."dataItemId" = "PayrollDataItem"."id");
INSERT INTO "PayrollDataItem" ("id", "code", "classId", "name", "description", "valueType", "scope", "storage", "nature", "minValue", "allowedValues", "multiInstance", "effectiveFrom", "updatedAt")
VALUES ('pdi-bie-dias', 'BIE.DIAS_RECONOCIDOS', 'pdc-bie', 'Días de experiencia reconocidos al cumplir el bienio', 'Días consolidados (sin superposición) a la fecha de cumplimiento', 'INTEGER', 'EMPLOYEE', 'COMMON', 'ANTIGUEDAD', 0, '{}', false, '1900-01-01', now());
