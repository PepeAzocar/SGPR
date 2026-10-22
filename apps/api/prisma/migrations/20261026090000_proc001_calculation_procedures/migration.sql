-- PROC-001: administración de procedimientos de cálculo (primera etapa). Aditiva.
-- Versiones de aplicabilidad de los procedimientos legales del motor (p. ej. CT-06 Seguro
-- de cesantía): cobertura por régimen jurídico, tipo de contrato, estamento… y condiciones,
-- con el mismo ciclo de vida de los conceptos configurables, vigencias sin superposición y
-- definición inmutable una vez fuera de borrador. Sin versión activa, el procedimiento
-- se ejecuta como hasta ahora (los cálculos y definiciones históricos no cambian).

CREATE TABLE "CalculationProcedureVersion" (
    "id" TEXT NOT NULL,
    "procedureCode" VARCHAR(40) NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "PayrollFormulaStatus" NOT NULL DEFAULT 'DRAFT',
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3),
    "coverage" JSONB NOT NULL DEFAULT '{}',
    "conditions" JSONB NOT NULL DEFAULT '[]',
    "exclusionNote" VARCHAR(500),
    "notes" VARCHAR(500),
    "createdBy" VARCHAR(150),
    "approvedBy" VARCHAR(150),
    "approvedAt" TIMESTAMP(3),
    "activatedBy" VARCHAR(150),
    "activatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CalculationProcedureVersion_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CalculationProcedureVersion_dates_check" CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom")
);
CREATE UNIQUE INDEX "CalculationProcedureVersion_procedureCode_version_key" ON "CalculationProcedureVersion"("procedureCode", "version");
ALTER TABLE "CalculationProcedureVersion" ADD CONSTRAINT "CalculationProcedureVersion_active_no_overlap"
  EXCLUDE USING gist ("procedureCode" WITH =, daterange("effectiveFrom"::date, "effectiveTo"::date, '[]') WITH &&) WHERE ("status" = 'ACTIVE');

-- Fuera de BORRADOR la definición es inmutable (solo cambian estado, aprobación y cierre de vigencia).
CREATE FUNCTION calculation_procedure_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'DRAFT' THEN RAISE EXCEPTION 'PROCEDURE_GUARD: solo se elimina una versión en borrador'; END IF;
    RETURN OLD;
  END IF;
  IF OLD."status" <> 'DRAFT' AND (NEW."procedureCode" IS DISTINCT FROM OLD."procedureCode" OR NEW."version" IS DISTINCT FROM OLD."version"
     OR NEW."effectiveFrom" IS DISTINCT FROM OLD."effectiveFrom" OR NEW."coverage" IS DISTINCT FROM OLD."coverage"
     OR NEW."conditions" IS DISTINCT FROM OLD."conditions" OR NEW."exclusionNote" IS DISTINCT FROM OLD."exclusionNote") THEN
    RAISE EXCEPTION 'PROCEDURE_GUARD: la definición de una versión fuera de borrador es inmutable; cree una nueva versión';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER calculation_procedure_guard BEFORE UPDATE OR DELETE ON "CalculationProcedureVersion" FOR EACH ROW EXECUTE FUNCTION calculation_procedure_guard();

-- Simulaciones registradas (append-only), con la comparación frente al comportamiento vigente.
CREATE TABLE "CalculationProcedureSimulation" (
    "id" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "procedureCode" VARCHAR(40) NOT NULL,
    "processId" TEXT NOT NULL,
    "period" VARCHAR(7) NOT NULL,
    "scopeLabel" VARCHAR(200) NOT NULL,
    "summary" JSONB NOT NULL,
    "results" JSONB NOT NULL,
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CalculationProcedureSimulation_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "CalculationProcedureSimulation_versionId_createdAt_idx" ON "CalculationProcedureSimulation"("versionId", "createdAt");
ALTER TABLE "CalculationProcedureSimulation" ADD CONSTRAINT "CalculationProcedureSimulation_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "CalculationProcedureVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE FUNCTION calculation_procedure_simulation_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'PROCEDURE_SIMULATION_GUARD: las simulaciones de procedimientos son append-only';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER calculation_procedure_simulation_guard BEFORE UPDATE OR DELETE ON "CalculationProcedureSimulation" FOR EACH ROW EXECUTE FUNCTION calculation_procedure_simulation_guard();
