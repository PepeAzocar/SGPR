-- Trazabilidad por concepto calculado y ajustes de integración (consistencia). Migración aditiva.
-- AlterTable
ALTER TABLE "PayrollResultDetail" ADD COLUMN     "algorithmCode" VARCHAR(40),
ADD COLUMN     "algorithmVersion" INTEGER,
ADD COLUMN     "calculationParameters" JSONB,
ADD COLUMN     "dataItemCode" VARCHAR(40),
ADD COLUMN     "dataRecordIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "formula" VARCHAR(300);

