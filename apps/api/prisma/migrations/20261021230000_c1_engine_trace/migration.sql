-- C1 — Motor de cálculo: versión y traza de algoritmos por liquidación. Migración aditiva.
-- AlterTable
ALTER TABLE "PayrollResult" ADD COLUMN     "engineTrace" JSONB,
ADD COLUMN     "engineVersion" VARCHAR(40);

