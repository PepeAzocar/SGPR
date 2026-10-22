-- Fase 14 Hito 7: simulaciones de conceptos configurables (append-only). Migración aditiva.
CREATE TABLE "PayrollConceptSimulation" (
    "id" TEXT NOT NULL,
    "formulaId" TEXT NOT NULL,
    "conceptId" TEXT NOT NULL,
    "formulaVersion" INTEGER NOT NULL,
    "processId" TEXT NOT NULL,
    "period" VARCHAR(7) NOT NULL,
    "scopeLabel" VARCHAR(200) NOT NULL,
    "summary" JSONB NOT NULL,
    "results" JSONB NOT NULL,
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PayrollConceptSimulation_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PayrollConceptSimulation_conceptId_createdAt_idx" ON "PayrollConceptSimulation"("conceptId", "createdAt");
ALTER TABLE "PayrollConceptSimulation" ADD CONSTRAINT "PayrollConceptSimulation_formulaId_fkey" FOREIGN KEY ("formulaId") REFERENCES "PayrollFormula"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PayrollConceptSimulation" ADD CONSTRAINT "PayrollConceptSimulation_processId_fkey" FOREIGN KEY ("processId") REFERENCES "PayrollProcess"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION concept_simulation_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'SIMULATION_GUARD: una simulación registrada no se modifica ni se elimina';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "PayrollConceptSimulation_guard" BEFORE UPDATE OR DELETE ON "PayrollConceptSimulation" FOR EACH ROW EXECUTE FUNCTION concept_simulation_guard();
