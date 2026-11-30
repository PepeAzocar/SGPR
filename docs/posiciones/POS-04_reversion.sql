-- POS-04 — Reversión de la migración 20270104090000_pos04_posiciones_ubicacion (ejecutar con respaldo previo).
-- Advertencia: volver la descripción a VARCHAR(500) falla si hay descripciones más largas (no se trunca sin aviso).
BEGIN;
DROP INDEX IF EXISTS "Position_physicalLocationId_idx";
ALTER TABLE "Position" DROP CONSTRAINT IF EXISTS "Position_physicalLocationId_fkey";
ALTER TABLE "Position" DROP COLUMN IF EXISTS "physicalLocationId";
ALTER TABLE "Position" DROP COLUMN IF EXISTS "classificationOverrideReason";
ALTER TABLE "Position" ALTER COLUMN "description" TYPE VARCHAR(500);
DELETE FROM "_prisma_migrations" WHERE migration_name = '20270104090000_pos04_posiciones_ubicacion';
COMMIT;
