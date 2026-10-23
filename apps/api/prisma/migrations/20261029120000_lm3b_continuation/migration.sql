-- LM-3b: licencia continuada (sin interrupción y por el mismo diagnóstico, declarada por el
-- operador: GPR no registra diagnósticos). Conserva la base de cálculo de la licencia inicial
-- y suma los días de la serie para la carencia (SUSESO). Aditiva.
ALTER TABLE "MedicalLeave" ADD COLUMN "continuationOfId" TEXT;
CREATE UNIQUE INDEX "MedicalLeave_continuationOfId_key" ON "MedicalLeave"("continuationOfId");
ALTER TABLE "MedicalLeave" ADD CONSTRAINT "MedicalLeave_continuationOfId_fkey" FOREIGN KEY ("continuationOfId") REFERENCES "MedicalLeave"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MedicalLeave" ADD CONSTRAINT "MedicalLeave_continuation_self_check" CHECK ("continuationOfId" IS NULL OR "continuationOfId" <> "id");

-- Aportes empresariales proyectados (devengados con obligación legal o pactada) y diferencia potencial de tope.
ALTER TABLE "MedicalLeaveValuation"
  ADD COLUMN "carenciaContribution" DECIMAL(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN "topeContribution" DECIMAL(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN "topeDifference" DECIMAL(18,2) NOT NULL DEFAULT 0;

-- Aporte efectivo: carencia, diferencia de tope u otro complemento, con respaldo (Nómina o documento).
ALTER TABLE "MedicalLeaveEconomicEntry" DROP CONSTRAINT "MLE_cost_check";
ALTER TABLE "MedicalLeaveEconomicEntry" ALTER COLUMN "category" TYPE VARCHAR(20);
ALTER TABLE "MedicalLeaveEconomicEntry" ADD COLUMN "payrollResultId" TEXT,
  ADD CONSTRAINT "MLE_cost_check" CHECK ("type" <> 'COSTO_EMPLEADOR' OR "reversesId" IS NOT NULL OR ("category" IN ('CARENCIA','DIFERENCIA_TOPE','OTRO') AND ("payrollResultId" IS NOT NULL OR "documentId" IS NOT NULL))),
  ADD CONSTRAINT "MLE_payrollResultId_fkey" FOREIGN KEY ("payrollResultId") REFERENCES "PayrollResult"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Políticas del empleador (contrato individual, convenio colectivo, reglamento o política) que
-- obligan a pagar la carencia o complementar el tope. Sin registro = sin obligación pactada.
CREATE TABLE "MedicalLeaveEmployerPolicy" (
    "id" TEXT NOT NULL,
    "legalEntityId" TEXT NOT NULL,
    "laborRegimeId" TEXT,
    "employeeId" TEXT,
    -- CARENCIA | COMPLEMENTO_TOPE
    "benefit" VARCHAR(20) NOT NULL,
    -- PAGA | NO_PAGA
    "mode" VARCHAR(10) NOT NULL,
    -- CONTRATO | CONVENIO_COLECTIVO | REGLAMENTO_INTERNO | POLITICA
    "basisType" VARCHAR(20) NOT NULL,
    "reference" VARCHAR(200) NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "effectiveTo" DATE,
    "notes" VARCHAR(500),
    "createdBy" VARCHAR(150),
    "updatedBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MedicalLeaveEmployerPolicy_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MLP_benefit_check" CHECK ("benefit" IN ('CARENCIA','COMPLEMENTO_TOPE')),
    CONSTRAINT "MLP_mode_check" CHECK ("mode" IN ('PAGA','NO_PAGA')),
    CONSTRAINT "MLP_basis_check" CHECK ("basisType" IN ('CONTRATO','CONVENIO_COLECTIVO','REGLAMENTO_INTERNO','POLITICA')),
    CONSTRAINT "MLP_dates_check" CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom")
);
ALTER TABLE "MedicalLeaveEmployerPolicy" ADD CONSTRAINT "MLP_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MedicalLeaveEmployerPolicy" ADD CONSTRAINT "MLP_laborRegimeId_fkey" FOREIGN KEY ("laborRegimeId") REFERENCES "LaborRegime"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MedicalLeaveEmployerPolicy" ADD CONSTRAINT "MLP_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MedicalLeaveEmployerPolicy" ADD CONSTRAINT "MLP_no_overlap"
  EXCLUDE USING gist ("legalEntityId" WITH =, (coalesce("laborRegimeId", '')) WITH =, (coalesce("employeeId", '')) WITH =, "benefit" WITH =, daterange("effectiveFrom", "effectiveTo", '[]') WITH &&);
CREATE FUNCTION medical_leave_policy_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Las políticas de aportes no se eliminan: cierre su vigencia';
END; $$ LANGUAGE plpgsql;
CREATE TRIGGER medical_leave_policy_guard BEFORE DELETE ON "MedicalLeaveEmployerPolicy" FOR EACH ROW EXECUTE FUNCTION medical_leave_policy_guard();
