-- B6 — Recálculo y cierre de nómina regular. Migración aditiva: no modifica ni elimina datos existentes.
-- AlterEnum
ALTER TYPE "PayrollRunItemStatus" ADD VALUE 'NOT_CALCULATED';

-- AlterEnum
ALTER TYPE "PayrollRunScope" ADD VALUE 'STAFF_CATEGORY';

-- AlterTable
ALTER TABLE "PayrollResult" ADD COLUMN     "dataAsOf" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "PayrollResultDetail" ADD COLUMN     "contractId" TEXT;

-- AlterTable
ALTER TABLE "PayrollRun" ADD COLUMN     "dataAsOf" TIMESTAMP(3),
ADD COLUMN     "processId" TEXT;

-- CreateTable
CREATE TABLE "PayrollResultContract" (
    "id" TEXT NOT NULL,
    "payrollResultId" TEXT NOT NULL,
    "contractId" TEXT NOT NULL,
    "staffCategoryId" TEXT,
    "costCenterId" TEXT,
    "departmentId" TEXT,
    "positionId" TEXT,
    "contractTypeId" TEXT,
    "baseSalary" DECIMAL(18,2) NOT NULL,
    "weeklyHours" DECIMAL(8,2),
    "validFrom" TIMESTAMP(3) NOT NULL,
    "validTo" TIMESTAMP(3),
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayrollResultContract_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PayrollResultContract_contractId_idx" ON "PayrollResultContract"("contractId");

-- CreateIndex
CREATE UNIQUE INDEX "PayrollResultContract_payrollResultId_contractId_key" ON "PayrollResultContract"("payrollResultId", "contractId");

-- AddForeignKey
ALTER TABLE "PayrollRun" ADD CONSTRAINT "PayrollRun_processId_fkey" FOREIGN KEY ("processId") REFERENCES "PayrollProcess"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollResultContract" ADD CONSTRAINT "PayrollResultContract_payrollResultId_fkey" FOREIGN KEY ("payrollResultId") REFERENCES "PayrollResult"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollResultContract" ADD CONSTRAINT "PayrollResultContract_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "Contract"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Una única liquidación vigente por proceso y colaborador (consolida sus contratos
-- de estamentos distintos del mismo proceso; nunca dos liquidaciones vigentes).
CREATE UNIQUE INDEX "PayrollResult_current_per_process_key"
  ON "PayrollResult" ("processId", "employeeId") WHERE "isCurrent" AND "processId" IS NOT NULL;

-- Los contratos consolidados de una liquidación protegida (proceso cerrado o con pagos
-- autorizados) tampoco se modifican: misma guardia que detalles y empleo (B3).
CREATE TRIGGER "PayrollResultContract_process_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "PayrollResultContract"
  FOR EACH ROW EXECUTE FUNCTION payroll_result_child_guard();
