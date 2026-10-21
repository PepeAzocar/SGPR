-- INT-001 — Motivo de resolución de incidencias de integración. Migración aditiva.
-- AlterTable
ALTER TABLE "IntegrationException" ADD COLUMN     "resolutionReason" VARCHAR(500);

