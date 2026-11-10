-- GPR · Procedimiento de recuperación de la migración 20261215090000_cthab01_biblioteca_formatos (CT-HAB-01).
-- Validado sobre una restauración aislada de la base oficial: deja el esquema idéntico al previo y los datos sin cambios.
--
-- Úsese SOLO si la migración presenta una inconsistencia y ANTES de usar la biblioteca:
--  - se detiene si ya hay conceptos duplicados, conceptos propios con formato o documento exigido, nuevas versiones o
--    valores de los modelos, simulaciones o resultados que los usen (en ese caso: restaurar el respaldo previo completo);
--  - elimina solo lo que creó la migración (10 modelos y sus versiones, el parámetro F06, la tabla F07, candados,
--    columnas y la función de la biblioteca) y su registro en _prisma_migrations. No toca registros de negocio.
-- Ejecutar con la API detenida:  psql -d gpr -v ON_ERROR_STOP=1 -f revertir_20261215090000_cthab01_biblioteca_formatos.sql

BEGIN;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "PayrollConcept" WHERE "duplicatedFromId" IS NOT NULL) THEN RAISE EXCEPTION 'Ya existen conceptos duplicados: use el respaldo previo completo'; END IF;
  IF EXISTS (SELECT 1 FROM "PayrollConcept" WHERE NOT "isLibraryModel" AND ("calcFormat" IS NOT NULL OR "calcFamily" IS NOT NULL OR "requiresDocument")) THEN RAISE EXCEPTION 'Hay conceptos propios con formato o documento exigido: use el respaldo previo completo'; END IF;
  IF EXISTS (SELECT 1 FROM "PayrollFormula" WHERE "conceptId" LIKE 'cthab-mod-%' AND "id" NOT LIKE 'cthab-frm-%') THEN RAISE EXCEPTION 'Los modelos tienen versiones nuevas: use el respaldo previo completo'; END IF;
  IF EXISTS (SELECT 1 FROM "PayrollConceptSimulation" WHERE "conceptId" LIKE 'cthab-mod-%') OR EXISTS (SELECT 1 FROM "PayrollResultDetail" WHERE "conceptId" LIKE 'cthab-mod-%') OR EXISTS (SELECT 1 FROM "PayrollInput" WHERE "conceptId" LIKE 'cthab-mod-%') THEN RAISE EXCEPTION 'Los modelos ya registran simulaciones, novedades o resultados: use el respaldo previo completo'; END IF;
  IF EXISTS (SELECT 1 FROM "PayrollParameterValue" WHERE "parameterId" = 'cthab-par-f06' AND "id" <> 'cthab-par-f06-v1') OR EXISTS (SELECT 1 FROM "PayrollTableRow" WHERE "tableId" = 'cthab-tab-f07' AND "id" NOT LIKE 'cthab-tab-f07-_') THEN RAISE EXCEPTION 'El parámetro F06 o la tabla F07 tienen valores nuevos: use el respaldo previo completo'; END IF;
END $$;

DROP TRIGGER cthab_novedad_documento_guard ON "PayrollInput";  DROP FUNCTION cthab_novedad_documento_guard();
DROP TRIGGER cthab_concepto_modelo_guard ON "PayrollConcept";  DROP FUNCTION cthab_concepto_modelo_guard();
DROP TRIGGER cthab_formula_modelo_guard ON "PayrollFormula";   DROP FUNCTION cthab_formula_modelo_guard();

DELETE FROM "PayrollFormula" WHERE "conceptId" LIKE 'cthab-mod-%';
DELETE FROM "PayrollConceptLaborRegime" WHERE "conceptId" LIKE 'cthab-mod-%';
DELETE FROM "PayrollConcept" WHERE "id" LIKE 'cthab-mod-%';
DELETE FROM "PayrollTableRow" WHERE "tableId" = 'cthab-tab-f07';
DELETE FROM "PayrollTable" WHERE "id" = 'cthab-tab-f07';
DELETE FROM "PayrollParameterValue" WHERE "parameterId" = 'cthab-par-f06';
DELETE FROM "PayrollParameter" WHERE "id" = 'cthab-par-f06';
DROP FUNCTION cthab_crear_biblioteca();

ALTER TABLE "PayrollConcept" DROP CONSTRAINT "PayrollConcept_model_format_check";
ALTER TABLE "PayrollConcept" DROP CONSTRAINT "PayrollConcept_calcFamily_check";
ALTER TABLE "PayrollConcept" DROP CONSTRAINT "PayrollConcept_calcFormat_check";
DROP INDEX "PayrollConcept_duplicatedFrom_idx";
ALTER TABLE "PayrollConcept"
  DROP COLUMN "duplicatedFromVersion", DROP COLUMN "duplicatedFromId", DROP COLUMN "requiresDocument",
  DROP COLUMN "isLibraryModel", DROP COLUMN "calcFormat", DROP COLUMN "calcFamily";

DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261215090000_cthab01_biblioteca_formatos';
COMMIT;
