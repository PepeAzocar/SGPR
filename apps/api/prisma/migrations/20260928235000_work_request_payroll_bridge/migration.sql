-- Fase 9: puente controlado entre solicitudes de jornada aprobadas y Nómina.
-- No valoriza ni calcula el haber: sólo genera un antecedente DRAFT trazable.
ALTER TABLE "WorkRequest"
  ADD COLUMN "payrollInputId" TEXT,
  ADD COLUMN "payrollTransferredAt" TIMESTAMP(3),
  ADD COLUMN "payrollTransferredBy" VARCHAR(150);

CREATE UNIQUE INDEX "WorkRequest_payrollInputId_key" ON "WorkRequest"("payrollInputId");
ALTER TABLE "WorkRequest"
  ADD CONSTRAINT "WorkRequest_payrollInputId_fkey"
  FOREIGN KEY ("payrollInputId") REFERENCES "PayrollInput"("id") ON DELETE SET NULL ON UPDATE CASCADE;
