-- Amplía las formas de ingreso definidas para el maestro de conceptos.
ALTER TYPE "PayrollConceptInputMode" ADD VALUE IF NOT EXISTS 'LOGICAL';
ALTER TYPE "PayrollConceptInputMode" ADD VALUE IF NOT EXISTS 'DATE';
ALTER TYPE "PayrollConceptInputMode" ADD VALUE IF NOT EXISTS 'EXTERNAL';

-- Datos específicos para imputaciones lógicas, por fecha y de mantenimiento/origen externo.
ALTER TABLE "PayrollInput"
  ADD COLUMN IF NOT EXISTS "logicalValue" BOOLEAN,
  ADD COLUMN IF NOT EXISTS "dateValue" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "externalReference" VARCHAR(150);
