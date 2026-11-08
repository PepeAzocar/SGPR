-- Correcciones masivas por concepto y pagos extraordinarios o anticipos. No crea movimientos ni asigna permisos.

INSERT INTO "AccessPermission" (id, code, name, module, description, "createdAt") VALUES
('perm_mass_request', 'payroll.mass.request', 'Solicitar correcciones masivas', 'PAYROLL', 'Crear, simular y confirmar correcciones masivas', CURRENT_TIMESTAMP),
('perm_extra_request', 'payroll.extra.request', 'Solicitar pagos extraordinarios', 'PAYROLL', 'Crear pagos extraordinarios y anticipos', CURRENT_TIMESTAMP),
('perm_extra_review', 'payroll.extra.review', 'Revisar pagos extraordinarios (nivel 1)', 'PAYROLL', 'Primer nivel de aprobación', CURRENT_TIMESTAMP),
('perm_extra_approve', 'payroll.extra.approve', 'Aprobar pagos extraordinarios (nivel 2)', 'PAYROLL', 'Segundo nivel de aprobación', CURRENT_TIMESTAMP),
('perm_extra_impute', 'payroll.extra.impute', 'Imputar anticipos en nómina', 'PAYROLL', 'Reflejar devengo y anticipo en la nómina de imputación', CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE "correccion_masiva" (
  "id"              TEXT PRIMARY KEY,
  "number"          SERIAL UNIQUE,
  "legalEntityId"   TEXT NOT NULL REFERENCES "LegalEntity"("id") ON DELETE RESTRICT,
  "payrollPeriodId" TEXT NOT NULL REFERENCES "PayrollPeriod"("id") ON DELETE RESTRICT,
  "conceptId"       TEXT NOT NULL REFERENCES "PayrollConcept"("id") ON DELETE RESTRICT,
  "mode"            VARCHAR(12) NOT NULL CHECK ("mode" IN ('FIJO','PORCENTAJE','DIFERENCIADO')),
  "value"           DECIMAL(18,4),
  "baseConceptCode" VARCHAR(50),
  "reason"          VARCHAR(500) NOT NULL,
  "criteria"        JSONB NOT NULL,
  "status"          VARCHAR(12) NOT NULL DEFAULT 'BORRADOR' CHECK ("status" IN ('BORRADOR','SIMULADA','CONFIRMADA','ANULADA')),
  "simulation"      JSONB,
  "simulationHash"  CHAR(64),
  "simulatedAt"     TIMESTAMP(3),
  "createdBy"       VARCHAR(150) NOT NULL,
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "confirmedBy"     VARCHAR(150),
  "confirmedAt"     TIMESTAMP(3)
);
CREATE TABLE "correccion_masiva_linea" (
  "id"                  TEXT PRIMARY KEY,
  "massId"              TEXT NOT NULL REFERENCES "correccion_masiva"("id") ON DELETE RESTRICT,
  "employeeId"          TEXT NOT NULL REFERENCES "Employee"("id") ON DELETE RESTRICT,
  "contractId"          TEXT REFERENCES "Contract"("id") ON DELETE RESTRICT,
  "laborRegimeId"       TEXT,
  "amount"              DECIMAL(18,2),
  "included"            BOOLEAN NOT NULL,
  "exclusionReason"     VARCHAR(300),
  "importRow"           INTEGER,
  "correctionProcessId" TEXT REFERENCES "PayrollProcess"("id") ON DELETE RESTRICT,
  "inputId"             TEXT UNIQUE REFERENCES "PayrollInput"("id") ON DELETE RESTRICT,
  CONSTRAINT "correccion_masiva_linea_uq" UNIQUE ("massId", "employeeId")
);

CREATE TABLE "pago_extra" (
  "id"                 TEXT PRIMARY KEY,
  "number"             SERIAL UNIQUE,
  "legalEntityId"      TEXT NOT NULL REFERENCES "LegalEntity"("id") ON DELETE RESTRICT,
  "conceptId"          TEXT NOT NULL REFERENCES "PayrollConcept"("id") ON DELETE RESTRICT,
  "advanceConceptId"   TEXT REFERENCES "PayrollConcept"("id") ON DELETE RESTRICT,
  "accrualDate"        DATE NOT NULL,
  "imputationPeriodId" TEXT NOT NULL REFERENCES "PayrollPeriod"("id") ON DELETE RESTRICT,
  "description"        VARCHAR(300) NOT NULL,
  "legalBasis"         VARCHAR(300) NOT NULL,
  "status"             VARCHAR(14) NOT NULL DEFAULT 'BORRADOR' CHECK ("status" IN ('BORRADOR','PENDIENTE_N1','PENDIENTE_N2','APROBADO','IMPUTADO','RECHAZADO','ANULADO')),
  "cycle"              INTEGER NOT NULL DEFAULT 1,
  "createdBy"          VARCHAR(150) NOT NULL,
  "createdByUserId"    TEXT NOT NULL,
  "createdAt"          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "imputedBy"          VARCHAR(150),
  "imputedAt"          TIMESTAMP(3)
);
CREATE FUNCTION pago_extra_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'EXTRA_GUARD: un pago extraordinario no se elimina'; END IF;
  IF NEW."status" = OLD."status" THEN RETURN NEW; END IF;
  IF (OLD."status", NEW."status") NOT IN (('BORRADOR','PENDIENTE_N1'),('BORRADOR','ANULADO'),('PENDIENTE_N1','PENDIENTE_N2'),('PENDIENTE_N1','RECHAZADO'),('PENDIENTE_N1','ANULADO'),('PENDIENTE_N2','APROBADO'),('PENDIENTE_N2','RECHAZADO'),('PENDIENTE_N2','ANULADO'),('APROBADO','IMPUTADO'),('APROBADO','ANULADO')) THEN
    RAISE EXCEPTION 'EXTRA_GUARD: transición no permitida de % a %', OLD."status", NEW."status";
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pago_extra_guard BEFORE UPDATE OR DELETE ON "pago_extra" FOR EACH ROW EXECUTE FUNCTION pago_extra_guard();

CREATE TABLE "pago_extra_beneficiario" (
  "id"             TEXT PRIMARY KEY,
  "paymentId"      TEXT NOT NULL REFERENCES "pago_extra"("id") ON DELETE RESTRICT,
  "employeeId"     TEXT NOT NULL REFERENCES "Employee"("id") ON DELETE RESTRICT,
  "contractId"     TEXT NOT NULL REFERENCES "Contract"("id") ON DELETE RESTRICT,
  "accruedAmount"  DECIMAL(18,2) NOT NULL CHECK ("accruedAmount" > 0),
  "advanceAmount"  DECIMAL(18,2) NOT NULL CHECK ("advanceAmount" >= 0),
  "earningInputId" TEXT UNIQUE REFERENCES "PayrollInput"("id") ON DELETE RESTRICT,
  "advanceInputId" TEXT UNIQUE REFERENCES "PayrollInput"("id") ON DELETE RESTRICT,
  CONSTRAINT "pago_extra_beneficiario_uq" UNIQUE ("paymentId", "employeeId"),
  CONSTRAINT "pago_extra_anticipo_ck" CHECK ("advanceAmount" <= "accruedAmount")
);
