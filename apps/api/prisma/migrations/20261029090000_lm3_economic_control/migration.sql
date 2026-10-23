-- LM-3: valorización económica de licencias médicas (versiones con trazabilidad) y control
-- económico (reconocimientos, recuperaciones, ajustes, rechazos, regularizaciones y costos).
-- Aditiva: no altera liquidaciones ni reglas de cálculo de Nómina.

CREATE TABLE "MedicalLeaveValuation" (
    "id" TEXT NOT NULL,
    "leaveId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    -- VIGENTE | REEMPLAZADA (la versión original se conserva).
    "status" VARCHAR(12) NOT NULL DEFAULT 'VIGENTE',
    "ruleset" VARCHAR(30) NOT NULL,
    -- LEGAL: determinación según la norma con antecedentes completos. ESTIMADA: proyección administrativa.
    "method" VARCHAR(10) NOT NULL,
    -- LIQUIDACIONES | ULTIMA_LIQUIDACION | CONTRATO | NINGUNA
    "source" VARCHAR(20) NOT NULL,
    "completeness" VARCHAR(40) NOT NULL,
    "monthlyBase" DECIMAL(18,2),
    "dailyBase" DECIMAL(18,4),
    "totalDays" INTEGER NOT NULL,
    "carenciaDays" INTEGER NOT NULL,
    "subsidizedDays" INTEGER NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    -- Monto que el empleador recupera (continuidad remuneracional); NULL si no corresponde o no está determinado.
    "recoverableAmount" DECIMAL(18,2),
    -- Días de carencia pagados por el empleador por continuidad remuneracional (no reembolsables).
    "employerContinuityCost" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "detail" JSONB NOT NULL,
    "reason" VARCHAR(500),
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MedicalLeaveValuation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MLV_status_check" CHECK ("status" IN ('VIGENTE','REEMPLAZADA')),
    CONSTRAINT "MLV_method_check" CHECK ("method" IN ('LEGAL','ESTIMADA')),
    CONSTRAINT "MLV_source_check" CHECK ("source" IN ('LIQUIDACIONES','ULTIMA_LIQUIDACION','CONTRATO','NINGUNA')),
    CONSTRAINT "MLV_days_check" CHECK ("subsidizedDays" = "totalDays" - "carenciaDays" AND "carenciaDays" >= 0 AND "amount" >= 0)
);
CREATE UNIQUE INDEX "MedicalLeaveValuation_leaveId_version_key" ON "MedicalLeaveValuation"("leaveId", "version");
CREATE UNIQUE INDEX "MedicalLeaveValuation_current_key" ON "MedicalLeaveValuation"("leaveId") WHERE "status" = 'VIGENTE';
ALTER TABLE "MedicalLeaveValuation" ADD CONSTRAINT "MedicalLeaveValuation_leaveId_fkey" FOREIGN KEY ("leaveId") REFERENCES "MedicalLeave"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE FUNCTION medical_leave_valuation_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Las valorizaciones no se eliminan'; END IF;
  IF OLD."status" <> 'VIGENTE' OR NEW."status" <> 'REEMPLAZADA'
     OR (to_jsonb(NEW) - 'status') <> (to_jsonb(OLD) - 'status') THEN
    RAISE EXCEPTION 'Una valorización es inmutable: solo puede quedar reemplazada por una nueva versión';
  END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;
CREATE TRIGGER medical_leave_valuation_guard BEFORE UPDATE OR DELETE ON "MedicalLeaveValuation" FOR EACH ROW EXECUTE FUNCTION medical_leave_valuation_guard();

CREATE TABLE "MedicalLeaveEconomicEntry" (
    "id" TEXT NOT NULL,
    "leaveId" TEXT NOT NULL,
    -- RECONOCIMIENTO (+ reconocido) | RECHAZO (- reconocido) | AJUSTE (± reconocido)
    -- RECUPERACION (+ recuperado) | REGULARIZACION (± recuperado) | COSTO_EMPLEADOR (+ costo)
    "type" VARCHAR(16) NOT NULL,
    "entryDate" DATE NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "institutionName" VARCHAR(200),
    "reference" VARCHAR(120),
    "documentId" TEXT,
    -- COSTO_EMPLEADOR: CARENCIA | OTRO
    "category" VARCHAR(12),
    "basis" VARCHAR(500),
    -- Referencia a la liquidación o concepto de Nómina que pagó el costo (evita duplicarlo).
    "payrollReference" VARCHAR(120),
    "notes" VARCHAR(500),
    -- Reverso: anula el efecto del movimiento indicado (append-only).
    "reversesId" TEXT,
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MedicalLeaveEconomicEntry_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MLE_type_check" CHECK ("type" IN ('RECONOCIMIENTO','RECHAZO','AJUSTE','RECUPERACION','REGULARIZACION','COSTO_EMPLEADOR')),
    CONSTRAINT "MLE_amount_check" CHECK ("amount" <> 0 AND ("type" IN ('AJUSTE','REGULARIZACION') OR "amount" > 0 OR "reversesId" IS NOT NULL)),
    CONSTRAINT "MLE_recovery_check" CHECK ("type" <> 'RECUPERACION' OR "reversesId" IS NOT NULL OR ("institutionName" IS NOT NULL AND "reference" IS NOT NULL AND "documentId" IS NOT NULL)),
    CONSTRAINT "MLE_cost_check" CHECK ("type" <> 'COSTO_EMPLEADOR' OR "reversesId" IS NOT NULL OR ("basis" IS NOT NULL AND "category" IN ('CARENCIA','OTRO')))
);
CREATE UNIQUE INDEX "MedicalLeaveEconomicEntry_reversesId_key" ON "MedicalLeaveEconomicEntry"("reversesId");
CREATE INDEX "MedicalLeaveEconomicEntry_leaveId_idx" ON "MedicalLeaveEconomicEntry"("leaveId");
ALTER TABLE "MedicalLeaveEconomicEntry" ADD CONSTRAINT "MLE_leaveId_fkey" FOREIGN KEY ("leaveId") REFERENCES "MedicalLeave"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MedicalLeaveEconomicEntry" ADD CONSTRAINT "MLE_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "MedicalLeaveDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MedicalLeaveEconomicEntry" ADD CONSTRAINT "MLE_reversesId_fkey" FOREIGN KEY ("reversesId") REFERENCES "MedicalLeaveEconomicEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE FUNCTION medical_leave_economic_entry_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Los movimientos económicos no se modifican ni eliminan: registre un reverso o un ajuste';
END; $$ LANGUAGE plpgsql;
CREATE TRIGGER medical_leave_economic_entry_guard BEFORE UPDATE OR DELETE ON "MedicalLeaveEconomicEntry" FOR EACH ROW EXECUTE FUNCTION medical_leave_economic_entry_guard();
