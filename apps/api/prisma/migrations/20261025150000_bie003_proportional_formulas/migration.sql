-- BIE-003: proporcionalidad por versión de concepto configurable. La fórmula calcula el
-- monto teórico (mensual completo) y el motor aplica una sola vez DIAS_TRABAJADOS / 30.
-- Aditiva: las versiones existentes quedan no proporcionales (comportamiento actual).
ALTER TABLE "PayrollFormula" ADD COLUMN "proportional" BOOLEAN NOT NULL DEFAULT false;
COMMENT ON COLUMN "PayrollFormula"."proportional" IS 'BIE-003: monto calculado = teórico × DIAS_TRABAJADOS / 30 (una sola vez)';
