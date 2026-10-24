-- LM-7: brecha remuneracional por licencias médicas. Cobertura del complemento según el instrumento
-- (base: diferencia por tope o brecha total; porcentaje) y validación del tratamiento previsional y
-- tributario de los conceptos configurables antes de su aplicación automática en Nómina.

ALTER TABLE "MedicalLeaveEmployerPolicy" ADD COLUMN "coverageBase" VARCHAR(10), ADD COLUMN "coveragePct" DECIMAL(5,2);
ALTER TABLE "MedicalLeaveEmployerPolicy" ADD CONSTRAINT "MLP_coverage_check" CHECK (
  ("benefit" = 'COMPLEMENTO_TOPE' OR ("coverageBase" IS NULL AND "coveragePct" IS NULL))
  AND ("coverageBase" IS NULL OR "coverageBase" IN ('TOPE','TOTAL'))
  AND ("coveragePct" IS NULL OR ("coveragePct" > 0 AND "coveragePct" <= 100)));

-- Validación documentada del tratamiento (cotizaciones e impuesto) de un concepto configurable.
ALTER TABLE "PayrollConcept" ADD COLUMN "treatmentValidatedAt" TIMESTAMP(3), ADD COLUMN "treatmentValidatedBy" VARCHAR(150), ADD COLUMN "treatmentValidationRef" VARCHAR(300);
