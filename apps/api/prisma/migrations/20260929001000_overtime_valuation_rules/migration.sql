-- Fase 10: reglas versionadas y parametrizables para valorización de horas extra.
CREATE TABLE "OvertimeValuationRule" (
  "id" TEXT NOT NULL,
  "name" VARCHAR(150) NOT NULL,
  "laborRegimeId" TEXT,
  "legalEntityId" TEXT,
  "weeklyHours" INTEGER,
  "monthlyDivisor" DECIMAL(12,4) NOT NULL,
  "surchargePercent" DECIMAL(8,4) NOT NULL,
  "effectiveFrom" TIMESTAMP(3) NOT NULL,
  "effectiveTo" TIMESTAMP(3),
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdBy" VARCHAR(150),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "OvertimeValuationRule_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "OvertimeValuationRule_scope_effective_idx" ON "OvertimeValuationRule"("laborRegimeId","legalEntityId","weeklyHours","effectiveFrom");
ALTER TABLE "OvertimeValuationRule" ADD CONSTRAINT "OvertimeValuationRule_laborRegimeId_fkey" FOREIGN KEY ("laborRegimeId") REFERENCES "LaborRegime"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "OvertimeValuationRule" ADD CONSTRAINT "OvertimeValuationRule_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE SET NULL ON UPDATE CASCADE;
