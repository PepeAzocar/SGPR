-- C2 — Algoritmos del Código del Trabajo: modalidad de gratificación, costo empleador y bloqueo de definitivos. Migración aditiva.
-- CreateEnum
CREATE TYPE "GratificationMode" AS ENUM ('ART_47', 'ART_50');

-- AlterTable
ALTER TABLE "Contract" ADD COLUMN     "gratificationMode" "GratificationMode";

-- AlterTable
ALTER TABLE "PayrollResult" ADD COLUMN     "calculationBlocks" JSONB,
ADD COLUMN     "isBlocked" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "totalEmployerCost" DECIMAL(18,2) NOT NULL DEFAULT 0;


-- Una liquidación con parámetros obligatorios faltantes (bloqueada) nunca se paga.
CREATE OR REPLACE FUNCTION payment_instruction_blocked_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "PayrollResult" r WHERE r."id" = NEW."payrollResultId" AND r."isBlocked") THEN
    RAISE EXCEPTION 'PAYMENT_GUARD: la liquidación está bloqueada por antecedentes o parámetros obligatorios faltantes; no se paga';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "PaymentInstruction_blocked_guard"
  BEFORE INSERT ON "PaymentInstruction"
  FOR EACH ROW EXECUTE FUNCTION payment_instruction_blocked_guard();
