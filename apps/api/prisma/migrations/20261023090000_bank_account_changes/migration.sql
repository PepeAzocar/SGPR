-- Registro bancario: bitácora de cambios (alta por cambio de cuenta, cierre y correcciones). Migración aditiva.
-- CreateEnum
CREATE TYPE "EmployeeBankAccountChangeType" AS ENUM ('ACCOUNT_CHANGE', 'CLOSED_BY_NEW_ACCOUNT', 'CORRECTION');

-- CreateTable
CREATE TABLE "EmployeeBankAccountChange" (
    "id" TEXT NOT NULL,
    "bankAccountId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "changeType" "EmployeeBankAccountChangeType" NOT NULL,
    "reason" VARCHAR(500),
    "previousValues" JSONB,
    "newValues" JSONB NOT NULL,
    "changedBy" VARCHAR(150),
    "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmployeeBankAccountChange_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EmployeeBankAccountChange_employeeId_changedAt_idx" ON "EmployeeBankAccountChange"("employeeId", "changedAt");

-- CreateIndex
CREATE INDEX "EmployeeBankAccountChange_bankAccountId_idx" ON "EmployeeBankAccountChange"("bankAccountId");

-- AddForeignKey
ALTER TABLE "EmployeeBankAccountChange" ADD CONSTRAINT "EmployeeBankAccountChange_bankAccountId_fkey" FOREIGN KEY ("bankAccountId") REFERENCES "EmployeeBankAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Bitácora append-only: no se modifica ni se elimina.
CREATE OR REPLACE FUNCTION bank_account_change_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'BANK_ACCOUNT_GUARD: la bitácora del registro bancario no se modifica ni se elimina';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "EmployeeBankAccountChange_guard"
  BEFORE UPDATE OR DELETE ON "EmployeeBankAccountChange"
  FOR EACH ROW EXECUTE FUNCTION bank_account_change_guard();
