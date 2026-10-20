-- Motor configurable de Motivos de Eventos (UTILIDADES → Crear Motivos de Eventos).
-- Evoluciona EventReason (el Motivo) de forma compatible y agrega versiones de
-- configuración, campos y valores estructurados de acuerdos. No modifica ni
-- elimina datos existentes de EventType, EventReason, EmployeeEvent,
-- EmployeeEventChange, Contract, ContractAnnex, documentos ni matrices.

-- CreateEnum
CREATE TYPE "EventReasonScope" AS ENUM ('CONTRACT', 'ANNEX', 'CONTRACT_AND_ANNEX', 'SPECIAL_MODULE');

-- CreateEnum
CREATE TYPE "AgreementManagementMode" AS ENUM ('GENERAL', 'READ_ONLY', 'SPECIAL_MODULE');

-- CreateEnum
CREATE TYPE "EventFieldDataType" AS ENUM ('TEXT', 'LONG_TEXT', 'INTEGER', 'DECIMAL', 'MONEY', 'PERCENTAGE', 'DATE', 'BOOLEAN', 'CATALOG', 'ENTITY_REFERENCE');

-- AlterTable
ALTER TABLE "Contract" ADD COLUMN     "eventReasonVersionId" TEXT;

-- AlterTable
ALTER TABLE "ContractAnnex" ADD COLUMN     "eventReasonVersionId" TEXT;

-- AlterTable
ALTER TABLE "EventReason" ADD COLUMN     "createdBy" VARCHAR(150),
ADD COLUMN     "description" VARCHAR(500),
ADD COLUMN     "effectiveFrom" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "effectiveTo" TIMESTAMP(3),
ADD COLUMN     "managementMode" "AgreementManagementMode" NOT NULL DEFAULT 'GENERAL',
ADD COLUMN     "managingModule" VARCHAR(50),
ADD COLUMN     "scope" "EventReasonScope" NOT NULL DEFAULT 'CONTRACT_AND_ANNEX',
ADD COLUMN     "updatedBy" VARCHAR(150);

-- CreateTable
CREATE TABLE "EventReasonVersion" (
    "id" TEXT NOT NULL,
    "eventReasonId" TEXT NOT NULL,
    "versionNumber" INTEGER NOT NULL,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3),
    "matrixId" TEXT,
    "notes" VARCHAR(500),
    "createdBy" VARCHAR(150),
    "updatedBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventReasonVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventReasonField" (
    "id" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "label" VARCHAR(150) NOT NULL,
    "dataType" "EventFieldDataType" NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "visible" BOOLEAN NOT NULL DEFAULT true,
    "required" BOOLEAN NOT NULL DEFAULT false,
    "editable" BOOLEAN NOT NULL DEFAULT true,
    "showPrevious" BOOLEAN NOT NULL DEFAULT false,
    "captureNew" BOOLEAN NOT NULL DEFAULT true,
    "helpText" VARCHAR(300),
    "dataSource" VARCHAR(40),
    "documentVariable" VARCHAR(60) NOT NULL,
    "impactsContract" BOOLEAN NOT NULL DEFAULT false,
    "imputationTarget" VARCHAR(40),

    CONSTRAINT "EventReasonField_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgreementEventValue" (
    "id" TEXT NOT NULL,
    "contractId" TEXT,
    "contractAnnexId" TEXT,
    "versionId" TEXT NOT NULL,
    "fieldId" TEXT NOT NULL,
    "fieldCode" VARCHAR(40) NOT NULL,
    "dataType" "EventFieldDataType" NOT NULL,
    "documentVariable" VARCHAR(60) NOT NULL,
    "imputationTarget" VARCHAR(40),
    "previousValue" TEXT,
    "previousReferenceId" TEXT,
    "previousLabel" VARCHAR(300),
    "newValue" TEXT,
    "newReferenceId" TEXT,
    "newLabel" VARCHAR(300),
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3),
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgreementEventValue_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EventReasonVersion_eventReasonId_effectiveFrom_idx" ON "EventReasonVersion"("eventReasonId", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "EventReasonVersion_eventReasonId_versionNumber_key" ON "EventReasonVersion"("eventReasonId", "versionNumber");

-- CreateIndex
CREATE UNIQUE INDEX "EventReasonField_versionId_code_key" ON "EventReasonField"("versionId", "code");

-- CreateIndex
CREATE INDEX "AgreementEventValue_contractId_idx" ON "AgreementEventValue"("contractId");

-- CreateIndex
CREATE INDEX "AgreementEventValue_contractAnnexId_idx" ON "AgreementEventValue"("contractAnnexId");

-- CreateIndex
CREATE INDEX "AgreementEventValue_imputationTarget_effectiveFrom_idx" ON "AgreementEventValue"("imputationTarget", "effectiveFrom");

-- AddForeignKey
ALTER TABLE "Contract" ADD CONSTRAINT "Contract_eventReasonVersionId_fkey" FOREIGN KEY ("eventReasonVersionId") REFERENCES "EventReasonVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractAnnex" ADD CONSTRAINT "ContractAnnex_eventReasonVersionId_fkey" FOREIGN KEY ("eventReasonVersionId") REFERENCES "EventReasonVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventReasonVersion" ADD CONSTRAINT "EventReasonVersion_eventReasonId_fkey" FOREIGN KEY ("eventReasonId") REFERENCES "EventReason"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventReasonVersion" ADD CONSTRAINT "EventReasonVersion_matrixId_fkey" FOREIGN KEY ("matrixId") REFERENCES "ContractMatrix"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventReasonField" ADD CONSTRAINT "EventReasonField_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "EventReasonVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgreementEventValue" ADD CONSTRAINT "AgreementEventValue_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "Contract"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgreementEventValue" ADD CONSTRAINT "AgreementEventValue_contractAnnexId_fkey" FOREIGN KEY ("contractAnnexId") REFERENCES "ContractAnnex"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgreementEventValue" ADD CONSTRAINT "AgreementEventValue_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "EventReasonVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgreementEventValue" ADD CONSTRAINT "AgreementEventValue_fieldId_fkey" FOREIGN KEY ("fieldId") REFERENCES "EventReasonField"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Los 97 motivos preexistentes no tienen fecha de inicio conocida: vigencia
-- abierta hacia atrás (1900-01-01) para no invalidar contratos/anexos ya
-- registrados. Los motivos nuevos toman la fecha que defina el administrador.
UPDATE "EventReason" SET "effectiveFrom" = TIMESTAMP '1900-01-01 00:00:00';

-- Coherencia temporal y estructural (también validada en el backend).
ALTER TABLE "EventReason" ADD CONSTRAINT "EventReason_effective_range_check" CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom");
ALTER TABLE "EventReasonVersion" ADD CONSTRAINT "EventReasonVersion_effective_range_check" CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom");
ALTER TABLE "EventReasonField" ADD CONSTRAINT "EventReasonField_code_format_check" CHECK ("code" ~ '^[A-Z][A-Z0-9_]{1,39}$');
ALTER TABLE "AgreementEventValue" ADD CONSTRAINT "AgreementEventValue_single_agreement_check" CHECK (("contractId" IS NULL) <> ("contractAnnexId" IS NULL));
