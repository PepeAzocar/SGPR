-- GPR · Procedimiento de recuperación de la migración 20261218090000_ct02_conceptos_representativos (CT-02).
-- Validado sobre una restauración aislada de la base oficial: deja el esquema idéntico al previo y los datos sin cambios.
--
-- Úsese SOLO si la migración presenta una inconsistencia y ANTES de operar con lo que creó:
--  - se detiene si los conceptos representativos o los legales nuevos ya tienen versiones nuevas, simulaciones, novedades
--    o resultados, si hay conceptos que propongan código LRE o integren la semana corrida fuera de lo que dejó la
--    migración, si hay declaraciones ASI.DIAS_TRABAJADOS o antecedentes Previred registrados (en esos casos: restaurar el
--    respaldo previo completo);
--  - elimina solo lo que creó la migración y su registro en _prisma_migrations. No toca registros de negocio.
-- Ejecutar con la API detenida:  psql -d gpr -v ON_ERROR_STOP=1 -f revertir_20261218090000_ct02_conceptos_representativos.sql

BEGIN;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "PayrollFormula" WHERE "conceptId" IN (SELECT "id" FROM "PayrollConcept" WHERE "id" LIKE 'ct02-%') AND "id" NOT LIKE 'ct02-frm-%') THEN RAISE EXCEPTION 'Los conceptos CT-02 tienen versiones nuevas: use el respaldo previo completo'; END IF;
  IF EXISTS (SELECT 1 FROM "PayrollConceptSimulation" WHERE "conceptId" LIKE 'ct02-%') OR EXISTS (SELECT 1 FROM "PayrollResultDetail" WHERE "conceptId" LIKE 'ct02-%') OR EXISTS (SELECT 1 FROM "PayrollInput" WHERE "conceptId" LIKE 'ct02-%') THEN RAISE EXCEPTION 'Los conceptos CT-02 ya registran simulaciones, novedades o resultados: use el respaldo previo completo'; END IF;
  IF EXISTS (SELECT 1 FROM "PayrollConcept" WHERE "duplicatedFromId" LIKE 'ct02-%') THEN RAISE EXCEPTION 'Hay copias de los conceptos representativos: use el respaldo previo completo'; END IF;
  IF EXISTS (SELECT 1 FROM "PayrollConcept" WHERE "id" NOT LIKE 'ct02-%' AND "weeklyRestBase" AND "code" NOT IN ('MOD_F04_BONO_UNIDAD_PRODUCIDA', 'MOD_F06_COMISION_VENTAS', 'MOD_F08_BONO_DIARIO_FAENA')) THEN RAISE EXCEPTION 'Otros conceptos ya integran la semana corrida: use el respaldo previo completo'; END IF;
  IF EXISTS (SELECT 1 FROM "PayrollDataRecord" r JOIN "PayrollDataItem" i ON i."id" = r."dataItemId" WHERE i."code" = 'ASI.DIAS_TRABAJADOS') THEN RAISE EXCEPTION 'Ya hay declaraciones de días trabajados: use el respaldo previo completo'; END IF;
  IF EXISTS (SELECT 1 FROM "prev_trabajador") THEN RAISE EXCEPTION 'Ya hay antecedentes Previred registrados: use el respaldo previo completo'; END IF;
  IF EXISTS (SELECT 1 FROM "PayrollParameterValue" WHERE "parameterId" = 'ct02-par-f06' AND "id" <> 'ct02-par-f06-v1') OR EXISTS (SELECT 1 FROM "PayrollTableRow" WHERE "tableId" = 'ct02-tab-f07' AND "id" NOT LIKE 'ct02-tab-f07-_') THEN RAISE EXCEPTION 'El parámetro F06 o la tabla F07 tienen valores nuevos: use el respaldo previo completo'; END IF;
END $$;

-- Las tablas con historial maestro registran el borrado por trigger: se omiten solo en esta transacción.
SET LOCAL session_replication_role = replica;
DELETE FROM "PayrollFormula" WHERE "id" LIKE 'ct02-frm-%';
DELETE FROM "PayrollConceptLaborRegime" WHERE "id" LIKE 'ct02-reg-%';
DELETE FROM "PayrollConcept" WHERE "id" LIKE 'ct02-%';
DELETE FROM "PayrollTableRow" WHERE "tableId" = 'ct02-tab-f07';
DELETE FROM "PayrollTable" WHERE "id" = 'ct02-tab-f07';
DELETE FROM "PayrollParameterValue" WHERE "parameterId" = 'ct02-par-f06';
DELETE FROM "PayrollParameter" WHERE "id" = 'ct02-par-f06';
DELETE FROM "PayrollDataItem" WHERE "id" = 'pdi-asi-trabajados';
SET LOCAL session_replication_role = origin;
DROP FUNCTION ct02_crear_representativos();
DROP TABLE "prev_trabajador";
ALTER TABLE "PayrollConcept" DROP CONSTRAINT "PayrollConcept_weeklyRest_check";
ALTER TABLE "PayrollConcept" DROP COLUMN "weeklyRestBase", DROP COLUMN "lreProposedCode";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261218090000_ct02_conceptos_representativos';
COMMIT;
