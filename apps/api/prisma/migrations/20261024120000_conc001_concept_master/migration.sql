-- CONC-001: maestro integral de conceptos. Migración aditiva: definición administrativa del
-- concepto y, por versión de fórmula, cobertura, condiciones, reajustabilidad, redondeo y
-- dependencias (las versiones, su aprobación y la protección histórica ya existen).

ALTER TABLE "PayrollConcept"
  ADD COLUMN "periodicity" VARCHAR(20),
  ADD COLUMN "benefitOrigin" VARCHAR(30),
  ADD COLUMN "legalInstrument" VARCHAR(300),
  ADD COLUMN "responsible" VARCHAR(150),
  ADD COLUMN "projectedAmount" DECIMAL(14,2),
  ADD COLUMN "fundingSource" VARCHAR(150),
  ADD COLUMN "budgetCostCenterId" TEXT,
  ADD COLUMN "isEmployerContribution" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "PayrollConcept" ADD CONSTRAINT "PayrollConcept_benefitOrigin_check"
  CHECK ("benefitOrigin" IS NULL OR "benefitOrigin" IN ('LEGAL', 'CONTRACTUAL', 'CONVENIO_COLECTIVO', 'POLITICA_INSTITUCIONAL'));
ALTER TABLE "PayrollConcept" ADD CONSTRAINT "PayrollConcept_periodicity_check"
  CHECK ("periodicity" IS NULL OR "periodicity" IN ('MENSUAL', 'TRIMESTRAL', 'SEMESTRAL', 'ANUAL', 'EVENTUAL'));
ALTER TABLE "PayrollConcept" ADD CONSTRAINT "PayrollConcept_budgetCostCenterId_fkey"
  FOREIGN KEY ("budgetCostCenterId") REFERENCES "CostCenter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "PayrollFormula"
  ADD COLUMN "conditions" JSONB,
  ADD COLUMN "coverage" JSONB,
  ADD COLUMN "adjustment" JSONB,
  ADD COLUMN "rounding" VARCHAR(20) NOT NULL DEFAULT 'PESO',
  ADD COLUMN "dependsOn" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "notes" VARCHAR(500);

ALTER TABLE "PayrollFormula" ADD CONSTRAINT "PayrollFormula_rounding_check"
  CHECK ("rounding" IN ('PESO', 'NINGUNO', 'DECENA', 'CENTENA'));
