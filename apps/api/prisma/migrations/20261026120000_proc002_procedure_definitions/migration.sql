-- PROC-002: definición configurable de procedimientos legales (primera etapa). Aditiva.
-- Una versión es de APLICABILIDAD (PROC-001) o de DEFINICIÓN: operaciones (variables y
-- líneas) en el lenguaje de CORE-FORMULAS. Una definición se evalúa EN PARALELO al
-- algoritmo legal y se compara línea a línea en la traza: los montos oficiales siguen
-- siendo los del algoritmo legal hasta demostrar equivalencia.

ALTER TABLE "CalculationProcedureVersion" ADD COLUMN "kind" VARCHAR(20) NOT NULL DEFAULT 'APPLICABILITY';
ALTER TABLE "CalculationProcedureVersion" ADD COLUMN "definition" JSONB;
ALTER TABLE "CalculationProcedureVersion" ADD CONSTRAINT "CalculationProcedureVersion_kind_check" CHECK ("kind" IN ('APPLICABILITY', 'DEFINITION'));
ALTER TABLE "CalculationProcedureVersion" ADD CONSTRAINT "CalculationProcedureVersion_definition_check" CHECK (("kind" = 'DEFINITION') = ("definition" IS NOT NULL));

-- Vigencias sin superposición por procedimiento y tipo de versión.
ALTER TABLE "CalculationProcedureVersion" DROP CONSTRAINT "CalculationProcedureVersion_active_no_overlap";
ALTER TABLE "CalculationProcedureVersion" ADD CONSTRAINT "CalculationProcedureVersion_active_no_overlap"
  EXCLUDE USING gist ("procedureCode" WITH =, "kind" WITH =, daterange("effectiveFrom"::date, "effectiveTo"::date, '[]') WITH &&) WHERE ("status" = 'ACTIVE');

-- Inmutabilidad fuera de borrador: también el tipo y la definición.
CREATE OR REPLACE FUNCTION calculation_procedure_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'DRAFT' THEN RAISE EXCEPTION 'PROCEDURE_GUARD: solo se elimina una versión en borrador'; END IF;
    RETURN OLD;
  END IF;
  IF OLD."status" <> 'DRAFT' AND (NEW."procedureCode" IS DISTINCT FROM OLD."procedureCode" OR NEW."version" IS DISTINCT FROM OLD."version"
     OR NEW."effectiveFrom" IS DISTINCT FROM OLD."effectiveFrom" OR NEW."coverage" IS DISTINCT FROM OLD."coverage"
     OR NEW."conditions" IS DISTINCT FROM OLD."conditions" OR NEW."exclusionNote" IS DISTINCT FROM OLD."exclusionNote"
     OR NEW."kind" IS DISTINCT FROM OLD."kind" OR NEW."definition" IS DISTINCT FROM OLD."definition") THEN
    RAISE EXCEPTION 'PROCEDURE_GUARD: la definición de una versión fuera de borrador es inmutable; cree una nueva versión';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
