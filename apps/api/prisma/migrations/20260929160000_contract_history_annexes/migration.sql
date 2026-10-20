-- Servicio de Contratos: centro de costo, matriz y motivo en el contrato; anexos de contrato.
-- Migración aditiva. Las columnas nuevas de "Contract" son NULL para no inventar
-- valores en los contratos existentes; la obligatoriedad de Centro de Costo y
-- Matriz Contractual para contratos NUEVOS se valida en el backend.

-- CreateEnum
CREATE TYPE "AnnexManagementMode" AS ENUM ('ANNEX_MAINTAINER', 'READ_ONLY', 'EXTERNAL_MODULE');

-- AlterTable
ALTER TABLE "Contract" ADD COLUMN     "costCenterId" TEXT,
ADD COLUMN     "eventReasonId" TEXT,
ADD COLUMN     "matrixId" TEXT;

-- CreateTable
CREATE TABLE "ContractAnnexType" (
    "id" TEXT NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "managementMode" "AnnexManagementMode" NOT NULL DEFAULT 'ANNEX_MAINTAINER',
    "managingModule" VARCHAR(50),
    "requiresCostCenter" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ContractAnnexType_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContractAnnex" (
    "id" TEXT NOT NULL,
    "contractId" TEXT NOT NULL,
    "annexTypeId" TEXT NOT NULL,
    "matrixId" TEXT,
    "generatedDocumentId" TEXT,
    "costCenterId" TEXT,
    "eventReasonId" TEXT,
    "description" VARCHAR(500),
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3),
    "status" "OrgUnitStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdBy" VARCHAR(150),
    "updatedBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ContractAnnex_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ContractAnnexType_code_key" ON "ContractAnnexType"("code");

-- CreateIndex
CREATE UNIQUE INDEX "ContractAnnex_generatedDocumentId_key" ON "ContractAnnex"("generatedDocumentId");

-- CreateIndex
CREATE INDEX "ContractAnnex_contractId_effectiveFrom_idx" ON "ContractAnnex"("contractId", "effectiveFrom");

-- AddForeignKey
ALTER TABLE "Contract" ADD CONSTRAINT "Contract_costCenterId_fkey" FOREIGN KEY ("costCenterId") REFERENCES "CostCenter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Contract" ADD CONSTRAINT "Contract_matrixId_fkey" FOREIGN KEY ("matrixId") REFERENCES "ContractMatrix"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Contract" ADD CONSTRAINT "Contract_eventReasonId_fkey" FOREIGN KEY ("eventReasonId") REFERENCES "EventReason"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractAnnex" ADD CONSTRAINT "ContractAnnex_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "Contract"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractAnnex" ADD CONSTRAINT "ContractAnnex_annexTypeId_fkey" FOREIGN KEY ("annexTypeId") REFERENCES "ContractAnnexType"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractAnnex" ADD CONSTRAINT "ContractAnnex_matrixId_fkey" FOREIGN KEY ("matrixId") REFERENCES "ContractMatrix"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractAnnex" ADD CONSTRAINT "ContractAnnex_generatedDocumentId_fkey" FOREIGN KEY ("generatedDocumentId") REFERENCES "GeneratedDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractAnnex" ADD CONSTRAINT "ContractAnnex_costCenterId_fkey" FOREIGN KEY ("costCenterId") REFERENCES "CostCenter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractAnnex" ADD CONSTRAINT "ContractAnnex_eventReasonId_fkey" FOREIGN KEY ("eventReasonId") REFERENCES "EventReason"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Vigencia coherente del anexo (también validada en el backend).
ALTER TABLE "ContractAnnex" ADD CONSTRAINT "ContractAnnex_effective_range_check" CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom");

-- Tipos de anexo iniciales (administrables en Utilidades > Catálogos).
-- EXTENSION_HORARIA queda reservado al futuro módulo Extensión Horaria: desde
-- el mantenedor de Anexos solo se visualiza.
INSERT INTO "ContractAnnexType" (id, code, name, "managementMode", "managingModule", "requiresCostCenter", "isActive", "createdAt", "updatedAt") VALUES
('annextype_general','GENERAL','Anexo de contrato','ANNEX_MAINTAINER',NULL,false,true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
('annextype_extension_horaria','EXTENSION_HORARIA','Extensión horaria','EXTERNAL_MODULE','EXTENSION_HORARIA',false,true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;
