CREATE TYPE "PayrollConceptInputMode" AS ENUM ('NONE', 'AMOUNT', 'QUANTITY', 'HOURS_MINUTES');
CREATE TYPE "PayrollConceptCalculationMode" AS ENUM ('MANUAL', 'FORMULA', 'FIXED_AMOUNT');
CREATE TYPE "PayrollInputStatus" AS ENUM ('DRAFT', 'APPROVED', 'CANCELLED');

ALTER TABLE "PayrollConcept"
  ADD COLUMN "description" VARCHAR(300),
  ADD COLUMN "isActive" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "inputMode" "PayrollConceptInputMode" NOT NULL DEFAULT 'NONE',
  ADD COLUMN "calculationMode" "PayrollConceptCalculationMode" NOT NULL DEFAULT 'FORMULA',
  ADD COLUMN "allowsManualInput" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "allowsInstallments" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "requiresValidity" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "pensionTaxable" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "healthTaxable" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "afcTaxable" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "incomeTaxable" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "debitAccount" VARCHAR(50),
  ADD COLUMN "creditAccount" VARCHAR(50),
  ADD COLUMN "clearingAccount" VARCHAR(50),
  ADD COLUMN "requiresCostCenter" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "budgetControlled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "budgetAmount" DECIMAL(14,2),
  ADD COLUMN "budgetCommitted" DECIMAL(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN "effectiveFrom" TIMESTAMP(3),
  ADD COLUMN "effectiveTo" TIMESTAMP(3);

CREATE TABLE "PayrollConceptLaborRegime" (
  "id" TEXT NOT NULL, "conceptId" TEXT NOT NULL, "laborRegimeId" TEXT NOT NULL,
  "effectiveFrom" TIMESTAMP(3), "effectiveTo" TIMESTAMP(3), "isActive" BOOLEAN NOT NULL DEFAULT true,
  CONSTRAINT "PayrollConceptLaborRegime_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PayrollConceptLaborRegime_conceptId_laborRegimeId_key" ON "PayrollConceptLaborRegime"("conceptId","laborRegimeId");
ALTER TABLE "PayrollConceptLaborRegime" ADD CONSTRAINT "PayrollConceptLaborRegime_conceptId_fkey" FOREIGN KEY ("conceptId") REFERENCES "PayrollConcept"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PayrollConceptLaborRegime" ADD CONSTRAINT "PayrollConceptLaborRegime_laborRegimeId_fkey" FOREIGN KEY ("laborRegimeId") REFERENCES "LaborRegime"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "PayrollInput" (
  "id" TEXT NOT NULL, "payrollPeriodId" TEXT NOT NULL, "employeeId" TEXT NOT NULL, "contractId" TEXT NOT NULL, "conceptId" TEXT NOT NULL,
  "hours" INTEGER, "minutes" INTEGER, "quantity" DECIMAL(14,4), "amount" DECIMAL(14,2), "unitAmount" DECIMAL(14,4),
  "effectiveFrom" TIMESTAMP(3) NOT NULL, "effectiveTo" TIMESTAMP(3), "installmentCount" INTEGER, "installmentNumber" INTEGER,
  "documentReference" VARCHAR(100), "notes" VARCHAR(500), "source" VARCHAR(30) NOT NULL DEFAULT 'MANUAL',
  "status" "PayrollInputStatus" NOT NULL DEFAULT 'DRAFT', "createdBy" VARCHAR(150), "approvedBy" VARCHAR(150), "approvedAt" TIMESTAMP(3), "cancelledAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PayrollInput_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PayrollInput_payrollPeriodId_employeeId_idx" ON "PayrollInput"("payrollPeriodId","employeeId");
CREATE INDEX "PayrollInput_contractId_conceptId_idx" ON "PayrollInput"("contractId","conceptId");
ALTER TABLE "PayrollInput" ADD CONSTRAINT "PayrollInput_payrollPeriodId_fkey" FOREIGN KEY ("payrollPeriodId") REFERENCES "PayrollPeriod"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PayrollInput" ADD CONSTRAINT "PayrollInput_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PayrollInput" ADD CONSTRAINT "PayrollInput_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "Contract"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PayrollInput" ADD CONSTRAINT "PayrollInput_conceptId_fkey" FOREIGN KEY ("conceptId") REFERENCES "PayrollConcept"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
