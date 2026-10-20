CREATE TYPE "PayrollRunScope" AS ENUM ('GLOBAL', 'AREA', 'COST_CENTER', 'EMPLOYEE');
CREATE TYPE "PayrollRunItemStatus" AS ENUM ('PENDING', 'CALCULATED', 'INCONSISTENT');
ALTER TYPE "PayrollRunStatus" ADD VALUE IF NOT EXISTS 'COMPLETED_WITH_ERRORS';

ALTER TABLE "PayrollRun"
  ADD COLUMN "finishedAt" TIMESTAMP(3),
  ADD COLUMN "scope" "PayrollRunScope" NOT NULL DEFAULT 'GLOBAL',
  ADD COLUMN "scopeReferenceId" VARCHAR(191),
  ADD COLUMN "scopeLabel" VARCHAR(200),
  ADD COLUMN "selectedCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "calculatedCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "inconsistentCount" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "PayrollRunItem" (
  "id" TEXT NOT NULL,
  "payrollRunId" TEXT NOT NULL,
  "employeeId" TEXT NOT NULL,
  "contractId" TEXT NOT NULL,
  "status" "PayrollRunItemStatus" NOT NULL DEFAULT 'PENDING',
  "errorCode" VARCHAR(80),
  "errorMessage" VARCHAR(1000),
  "payrollResultId" VARCHAR(191),
  "processedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PayrollRunItem_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PayrollRunItem_payrollRunId_contractId_key" ON "PayrollRunItem"("payrollRunId", "contractId");
CREATE INDEX "PayrollRunItem_payrollRunId_status_idx" ON "PayrollRunItem"("payrollRunId", "status");
CREATE INDEX "PayrollRunItem_employeeId_idx" ON "PayrollRunItem"("employeeId");
CREATE INDEX "PayrollRun_payrollPeriodId_status_idx" ON "PayrollRun"("payrollPeriodId", "status");
ALTER TABLE "PayrollRunItem" ADD CONSTRAINT "PayrollRunItem_payrollRunId_fkey" FOREIGN KEY ("payrollRunId") REFERENCES "PayrollRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PayrollRunItem" ADD CONSTRAINT "PayrollRunItem_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PayrollRunItem" ADD CONSTRAINT "PayrollRunItem_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "Contract"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
