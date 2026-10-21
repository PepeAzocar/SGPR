-- C4 — Reemisión controlada de pagos rechazados. No modifica ni elimina datos existentes.
-- La unicidad "una instrucción por liquidación" pasa a "una instrucción NO rechazada por
-- liquidación": una rechazada puede reemitirse una sola vez, sin duplicar el pago.

-- DropIndex
DROP INDEX "PaymentInstruction_payrollResultId_key";

-- AlterTable
ALTER TABLE "PaymentInstruction" ADD COLUMN     "reissueOfId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "PaymentInstruction_reissueOfId_key" ON "PaymentInstruction"("reissueOfId");

-- CreateIndex
CREATE INDEX "PaymentInstruction_payrollResultId_idx" ON "PaymentInstruction"("payrollResultId");

-- AddForeignKey
ALTER TABLE "PaymentInstruction" ADD CONSTRAINT "PaymentInstruction_reissueOfId_fkey" FOREIGN KEY ("reissueOfId") REFERENCES "PaymentInstruction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A lo más una instrucción vigente (no rechazada) por liquidación: nunca dos pagos.
CREATE UNIQUE INDEX "PaymentInstruction_one_active_per_result_key"
  ON "PaymentInstruction" ("payrollResultId") WHERE "status" <> 'REJECTED';

-- Reemisión: solo de una instrucción RECHAZADA de la misma liquidación; la primera
-- instrucción de una liquidación no declara reemisión.
CREATE OR REPLACE FUNCTION payment_instruction_reissue_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  prev "PaymentInstruction"%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."reissueOfId" IS DISTINCT FROM OLD."reissueOfId" THEN
      RAISE EXCEPTION 'PAYMENT_GUARD: el origen de una reemisión no se modifica';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."reissueOfId" IS NULL THEN
    IF EXISTS (SELECT 1 FROM "PaymentInstruction" i WHERE i."payrollResultId" = NEW."payrollResultId") THEN
      RAISE EXCEPTION 'PAYMENT_GUARD: la liquidación ya tiene instrucción de pago; un rechazo se reemite explícitamente';
    END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO prev FROM "PaymentInstruction" WHERE "id" = NEW."reissueOfId";
  IF prev."id" IS NULL OR prev."status" <> 'REJECTED' OR prev."payrollResultId" <> NEW."payrollResultId" OR prev."amount" <> NEW."amount" THEN
    RAISE EXCEPTION 'PAYMENT_GUARD: solo se reemite una instrucción RECHAZADA de la misma liquidación y por el mismo monto';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "PaymentInstruction_reissue_guard"
  BEFORE INSERT OR UPDATE ON "PaymentInstruction"
  FOR EACH ROW EXECUTE FUNCTION payment_instruction_reissue_guard();
