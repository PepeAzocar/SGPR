-- POS-04 — Corrección integral de Posiciones, Cargos y Catálogos auxiliares (aditiva y reversible).
-- 1) Descripción de la posición sin truncar (texto libre multilínea).
-- 2) Ubicación física de la posición: independiente de la unidad, el centro de costo y la dependencia;
--    reutiliza el catálogo «Establecimientos y lugares de trabajo» (PositionCatalogItem tipo WORKPLACE).
-- 3) Justificación de la excepción a la clasificación heredada del cargo (familia ocupacional y nivel de
--    responsabilidad); la trazabilidad la da el historial de versiones (snapshot to_jsonb del trigger).
-- Reversión: ver docs/posiciones/POS-04_reversion.sql (elimina solo lo agregado aquí).

ALTER TABLE "Position" ALTER COLUMN "description" TYPE TEXT;

ALTER TABLE "Position" ADD COLUMN "physicalLocationId" TEXT;
ALTER TABLE "Position" ADD COLUMN "classificationOverrideReason" VARCHAR(500);

ALTER TABLE "Position" ADD CONSTRAINT "Position_physicalLocationId_fkey"
  FOREIGN KEY ("physicalLocationId") REFERENCES "PositionCatalogItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "Position_physicalLocationId_idx" ON "Position"("physicalLocationId");
