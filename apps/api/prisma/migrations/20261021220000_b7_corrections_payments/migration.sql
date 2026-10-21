-- B7 — Nóminas de corrección, saldos por cobrar y pagos. Migración aditiva: no modifica ni elimina datos existentes.
-- CreateEnum
CREATE TYPE "PaymentBatchStatus" AS ENUM ('AUTHORIZED', 'SENT', 'RECONCILED');

-- CreateEnum
CREATE TYPE "PaymentInstructionStatus" AS ENUM ('AUTHORIZED', 'SENT', 'PAID', 'REJECTED', 'DISCREPANCY');

-- CreateEnum
CREATE TYPE "ReceivableStatus" AS ENUM ('PENDING', 'SETTLED', 'CANCELLED');

-- CreateTable
CREATE TABLE "IntegrationRetroactivityApplication" (
    "id" TEXT NOT NULL,
    "retroactivityId" TEXT NOT NULL,
    "correctionProcessId" TEXT NOT NULL,
    "payrollResultId" TEXT,
    "appliedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "appliedBy" VARCHAR(150),

    CONSTRAINT "IntegrationRetroactivityApplication_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayrollReceivable" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "correctionProcessId" TEXT NOT NULL,
    "payrollResultId" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "status" "ReceivableStatus" NOT NULL DEFAULT 'PENDING',
    "notes" VARCHAR(500),
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayrollReceivable_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentBatch" (
    "id" TEXT NOT NULL,
    "processId" TEXT NOT NULL,
    "batchNumber" INTEGER NOT NULL,
    "status" "PaymentBatchStatus" NOT NULL DEFAULT 'AUTHORIZED',
    "totalAmount" DECIMAL(18,2) NOT NULL,
    "instructionCount" INTEGER NOT NULL,
    "excluded" JSONB,
    "authorizedBy" VARCHAR(150) NOT NULL,
    "authorizedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fileName" VARCHAR(120),
    "fileHash" VARCHAR(64),
    "fileGeneratedAt" TIMESTAMP(3),
    "fileGeneratedBy" VARCHAR(150),
    "reconciledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentInstruction" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "payrollResultId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "bankAccountId" TEXT NOT NULL,
    "bankId" TEXT NOT NULL,
    "bankCode" VARCHAR(20) NOT NULL,
    "accountTypeName" VARCHAR(100) NOT NULL,
    "accountNumber" VARCHAR(30) NOT NULL,
    "holderName" VARCHAR(150) NOT NULL,
    "holderRut" VARCHAR(12) NOT NULL,
    "status" "PaymentInstructionStatus" NOT NULL DEFAULT 'AUTHORIZED',
    "confirmedAmount" DECIMAL(18,2),
    "bankReference" VARCHAR(100),
    "confirmedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentInstruction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "IntegrationRetroactivityApplication_retroactivityId_key" ON "IntegrationRetroactivityApplication"("retroactivityId");

-- CreateIndex
CREATE UNIQUE INDEX "PayrollReceivable_payrollResultId_key" ON "PayrollReceivable"("payrollResultId");

-- CreateIndex
CREATE INDEX "PayrollReceivable_employeeId_status_idx" ON "PayrollReceivable"("employeeId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentBatch_processId_batchNumber_key" ON "PaymentBatch"("processId", "batchNumber");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentInstruction_payrollResultId_key" ON "PaymentInstruction"("payrollResultId");

-- CreateIndex
CREATE INDEX "PaymentInstruction_batchId_status_idx" ON "PaymentInstruction"("batchId", "status");

-- AddForeignKey
ALTER TABLE "IntegrationRetroactivityApplication" ADD CONSTRAINT "IntegrationRetroactivityApplication_retroactivityId_fkey" FOREIGN KEY ("retroactivityId") REFERENCES "IntegrationRetroactivity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IntegrationRetroactivityApplication" ADD CONSTRAINT "IntegrationRetroactivityApplication_correctionProcessId_fkey" FOREIGN KEY ("correctionProcessId") REFERENCES "PayrollProcess"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IntegrationRetroactivityApplication" ADD CONSTRAINT "IntegrationRetroactivityApplication_payrollResultId_fkey" FOREIGN KEY ("payrollResultId") REFERENCES "PayrollResult"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollReceivable" ADD CONSTRAINT "PayrollReceivable_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollReceivable" ADD CONSTRAINT "PayrollReceivable_correctionProcessId_fkey" FOREIGN KEY ("correctionProcessId") REFERENCES "PayrollProcess"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollReceivable" ADD CONSTRAINT "PayrollReceivable_payrollResultId_fkey" FOREIGN KEY ("payrollResultId") REFERENCES "PayrollResult"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentBatch" ADD CONSTRAINT "PaymentBatch_processId_fkey" FOREIGN KEY ("processId") REFERENCES "PayrollProcess"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentInstruction" ADD CONSTRAINT "PaymentInstruction_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "PaymentBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentInstruction" ADD CONSTRAINT "PaymentInstruction_payrollResultId_fkey" FOREIGN KEY ("payrollResultId") REFERENCES "PayrollResult"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentInstruction" ADD CONSTRAINT "PaymentInstruction_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ============================================================================
-- B7 — Reglas de pagos, saldos y retroactivas en PostgreSQL.
-- ============================================================================
ALTER TABLE "PaymentInstruction" ADD CONSTRAINT "PaymentInstruction_amount_check" CHECK ("amount" > 0);
ALTER TABLE "PaymentBatch" ADD CONSTRAINT "PaymentBatch_totals_check" CHECK ("totalAmount" > 0 AND "instructionCount" > 0);
ALTER TABLE "PayrollReceivable" ADD CONSTRAINT "PayrollReceivable_amount_check" CHECK ("amount" > 0);

-- Fidelidad: la instrucción paga exactamente el líquido autorizado de una liquidación
-- vigente, positiva, del mismo proceso del lote, y solo con el proceso bloqueado por pago.
CREATE OR REPLACE FUNCTION payment_instruction_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r "PayrollResult"%ROWTYPE;
  b "PaymentBatch"%ROWTYPE;
  locked timestamp;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'PAYMENT_GUARD: las instrucciones de pago no se eliminan';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW."batchId", NEW."payrollResultId", NEW."employeeId", NEW."amount", NEW."bankAccountId", NEW."bankId", NEW."bankCode", NEW."accountTypeName", NEW."accountNumber", NEW."holderName", NEW."holderRut")
       IS DISTINCT FROM (OLD."batchId", OLD."payrollResultId", OLD."employeeId", OLD."amount", OLD."bankAccountId", OLD."bankId", OLD."bankCode", OLD."accountTypeName", OLD."accountNumber", OLD."holderName", OLD."holderRut") THEN
      RAISE EXCEPTION 'PAYMENT_GUARD: el monto y la cuenta de una instrucción autorizada no se modifican';
    END IF;
    IF OLD."status" IN ('PAID', 'REJECTED', 'DISCREPANCY') AND NEW."status" IS DISTINCT FROM OLD."status" THEN
      RAISE EXCEPTION 'PAYMENT_GUARD: una instrucción conciliada es definitiva';
    END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO b FROM "PaymentBatch" WHERE "id" = NEW."batchId";
  SELECT * INTO r FROM "PayrollResult" WHERE "id" = NEW."payrollResultId";
  SELECT p."paymentLockedAt" INTO locked FROM "PayrollProcess" p WHERE p."id" = b."processId";
  IF r."id" IS NULL OR r."processId" IS DISTINCT FROM b."processId" OR NOT r."isCurrent" OR r."status" NOT IN ('CALCULATED', 'FINAL') THEN
    RAISE EXCEPTION 'PAYMENT_GUARD: la instrucción debe referir a una liquidación vigente del proceso del lote';
  END IF;
  IF r."employeeId" <> NEW."employeeId" THEN
    RAISE EXCEPTION 'PAYMENT_GUARD: la instrucción no corresponde al colaborador de la liquidación';
  END IF;
  IF NEW."amount" <> r."netAmount" THEN
    RAISE EXCEPTION 'PAYMENT_GUARD: el monto informado al banco (%) difiere del líquido autorizado (%)', NEW."amount", r."netAmount";
  END IF;
  IF locked IS NULL THEN
    RAISE EXCEPTION 'PAYMENT_GUARD: el proceso no tiene pagos autorizados';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "PaymentInstruction_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "PaymentInstruction"
  FOR EACH ROW EXECUTE FUNCTION payment_instruction_guard();

-- El total y la cantidad del lote coinciden con sus instrucciones (verificado al confirmar).
CREATE OR REPLACE FUNCTION payment_batch_totals_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  bid text;
  total numeric;
  n integer;
  b "PaymentBatch"%ROWTYPE;
BEGIN
  -- Cada rama accede solo a columnas de su tabla (PL/pgSQL resuelve los campos al evaluar).
  IF TG_TABLE_NAME = 'PaymentBatch' THEN
    bid := NEW."id";
  ELSE
    bid := NEW."batchId";
  END IF;
  SELECT * INTO b FROM "PaymentBatch" WHERE "id" = bid;
  SELECT COALESCE(sum("amount"), 0), count(*) INTO total, n FROM "PaymentInstruction" WHERE "batchId" = bid;
  IF total <> b."totalAmount" OR n <> b."instructionCount" THEN
    RAISE EXCEPTION 'PAYMENT_GUARD: el total del lote (%) no coincide con sus instrucciones (%)', b."totalAmount", total;
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER "PaymentBatch_totals"
  AFTER INSERT OR UPDATE ON "PaymentBatch" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION payment_batch_totals_check();
CREATE CONSTRAINT TRIGGER "PaymentInstruction_batch_totals"
  AFTER INSERT ON "PaymentInstruction" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION payment_batch_totals_check();

CREATE OR REPLACE FUNCTION payment_batch_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'PAYMENT_GUARD: los lotes de pago no se eliminan';
  END IF;
  IF (NEW."processId", NEW."batchNumber", NEW."totalAmount", NEW."instructionCount", NEW."authorizedBy", NEW."authorizedAt")
     IS DISTINCT FROM (OLD."processId", OLD."batchNumber", OLD."totalAmount", OLD."instructionCount", OLD."authorizedBy", OLD."authorizedAt") THEN
    RAISE EXCEPTION 'PAYMENT_GUARD: la autorización de un lote no se modifica';
  END IF;
  IF OLD."fileHash" IS NOT NULL AND NEW."fileHash" IS DISTINCT FROM OLD."fileHash" THEN
    RAISE EXCEPTION 'PAYMENT_GUARD: el archivo bancario emitido no se reemplaza';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "PaymentBatch_guard"
  BEFORE UPDATE OR DELETE ON "PaymentBatch"
  FOR EACH ROW EXECUTE FUNCTION payment_batch_guard();

-- Saldos por cobrar (D9) y aplicaciones de retroactivas: no se eliminan.
CREATE OR REPLACE FUNCTION payroll_b7_no_delete_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'PAYMENT_GUARD: % no se elimina; se conserva su historia', TG_TABLE_NAME;
END $$;

CREATE TRIGGER "PayrollReceivable_no_delete"
  BEFORE DELETE ON "PayrollReceivable" FOR EACH ROW EXECUTE FUNCTION payroll_b7_no_delete_guard();
CREATE TRIGGER "IntegrationRetroactivityApplication_no_delete"
  BEFORE DELETE OR UPDATE ON "IntegrationRetroactivityApplication" FOR EACH ROW EXECUTE FUNCTION payroll_b7_no_delete_guard();
