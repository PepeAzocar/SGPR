-- Honorarios integral: ministro de fe, imputación a centros de costo y vínculo con el Expediente Digital. No asigna permisos ni habilita pagos.
INSERT INTO "AccessPermission" (id, code, name, module, description, "createdAt") VALUES
('perm_hon_minister', 'honorarios.minister.manage', 'Autorizar ministros de fe', 'PAYROLL', 'Autorizar y revocar fiscalizadores o ministros de fe', CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;
INSERT INTO "gd_categoria" ("id", "code", "name", "description", "documentKind", "isOfficial", "signaturePolicy", "deliveryRequired", "allowUpload", "sensitive", "active", "createdBy", "updatedAt") VALUES
('gdcat_hon_entregable', 'HONORARIOS_ENTREGABLE', 'Entregable de honorarios', 'Entregable del servicio', 'OTRO', false, 'NO_REQUIERE', false, true, false, true, 'migracion', CURRENT_TIMESTAMP),
('gdcat_hon_autorizacion', 'HONORARIOS_AUTORIZACION', 'Antecedente de autorización o pago', 'Antecedentes de autorización y pago', 'OTRO', false, 'NO_REQUIERE', false, true, false, true, 'migracion', CURRENT_TIMESTAMP)
ON CONFLICT DO NOTHING;

ALTER TABLE "hon_configuracion" ADD COLUMN "multiCostCenter" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "multiCostRule" VARCHAR(300);
ALTER TABLE "hon_contrato" ADD COLUMN "ministerEmployeeId" TEXT REFERENCES "Employee"("id") ON DELETE RESTRICT;
ALTER TABLE "hon_contrato" DROP CONSTRAINT "hon_contrato_completo_ck";
ALTER TABLE "hon_contrato" ADD CONSTRAINT "hon_contrato_completo_ck" CHECK ("status" IN ('BORRADOR','ANULADO') OR ("departmentId" IS NOT NULL AND ("ministerEmployeeId" IS NOT NULL OR "responsibleUserId" IS NOT NULL) AND "serviceObject" IS NOT NULL AND "activities" IS NOT NULL AND "deliverables" IS NOT NULL AND "totalAmount" IS NOT NULL AND "economicTerms" IS NOT NULL AND "activationRequestedAt" IS NOT NULL));
ALTER TABLE "hon_recepcion" ADD COLUMN "ministerEmployeeId" TEXT, ADD COLUMN "ministerRut" VARCHAR(12), ADD COLUMN "ministerName" VARCHAR(200), ADD COLUMN "authorizationId" TEXT;

CREATE TABLE "hon_ministro_autorizacion" (
  "id"            TEXT PRIMARY KEY,
  "employeeId"    TEXT NOT NULL REFERENCES "Employee"("id") ON DELETE RESTRICT,
  "legalEntityId" TEXT NOT NULL REFERENCES "LegalEntity"("id") ON DELETE RESTRICT,
  "workplaceId"   TEXT REFERENCES "PositionCatalogItem"("id") ON DELETE RESTRICT,
  "departmentId"  TEXT REFERENCES "Department"("id") ON DELETE RESTRICT,
  "validFrom"     DATE NOT NULL,
  "validTo"       DATE,
  "instrument"    VARCHAR(300) NOT NULL,
  "status"        VARCHAR(10) NOT NULL DEFAULT 'ACTIVA' CHECK ("status" IN ('ACTIVA','REVOCADA')),
  "grantedBy"     VARCHAR(150) NOT NULL,
  "grantedAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revokedBy"     VARCHAR(150),
  "revokedAt"     TIMESTAMP(3),
  "revokeReason"  VARCHAR(500),
  CONSTRAINT "hon_ministro_vigencia_ck" CHECK ("validTo" IS NULL OR "validTo" >= "validFrom")
);
CREATE INDEX "hon_ministro_idx" ON "hon_ministro_autorizacion" ("legalEntityId", "employeeId", "status");
CREATE FUNCTION hon_ministro_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'HON_GUARD: una autorización no se elimina'; END IF;
  IF OLD."status" <> 'ACTIVA' OR NEW."status" <> 'REVOCADA' OR (NEW."employeeId", NEW."legalEntityId", NEW."validFrom", NEW."instrument") IS DISTINCT FROM (OLD."employeeId", OLD."legalEntityId", OLD."validFrom", OLD."instrument") THEN RAISE EXCEPTION 'HON_GUARD: una autorización solo se revoca'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER hon_ministro_guard BEFORE UPDATE OR DELETE ON "hon_ministro_autorizacion" FOR EACH ROW EXECUTE FUNCTION hon_ministro_guard();

CREATE TABLE "hon_imputacion" (
  "id"           TEXT PRIMARY KEY,
  "contractId"   TEXT NOT NULL REFERENCES "hon_contrato"("id") ON DELETE RESTRICT,
  "costCenterId" TEXT NOT NULL REFERENCES "CostCenter"("id") ON DELETE RESTRICT,
  "percentage"   DECIMAL(5,2) NOT NULL CHECK ("percentage" > 0 AND "percentage" <= 100),
  "createdBy"    VARCHAR(150) NOT NULL,
  "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "supersededAt" TIMESTAMP(3),
  "supersededBy" VARCHAR(150)
);
CREATE INDEX "hon_imputacion_idx" ON "hon_imputacion" ("contractId", "supersededAt");
CREATE FUNCTION hon_imputacion_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'HON_GUARD: una imputación no se elimina'; END IF;
  IF OLD."supersededAt" IS NOT NULL OR (NEW."contractId", NEW."costCenterId", NEW."percentage") IS DISTINCT FROM (OLD."contractId", OLD."costCenterId", OLD."percentage") THEN RAISE EXCEPTION 'HON_GUARD: una imputación solo se reemplaza'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER hon_imputacion_guard BEFORE UPDATE OR DELETE ON "hon_imputacion" FOR EACH ROW EXECUTE FUNCTION hon_imputacion_guard();

-- Vínculo con el Expediente Digital: el archivo sigue en gd_documento.
CREATE TABLE "hon_documento" (
  "id"           TEXT PRIMARY KEY,
  "documentId"   TEXT NOT NULL REFERENCES "gd_documento"("id") ON DELETE RESTRICT,
  "contractId"   TEXT NOT NULL REFERENCES "hon_contrato"("id") ON DELETE RESTRICT,
  "obligationId" TEXT REFERENCES "hon_obligacion"("id") ON DELETE RESTRICT,
  "periodKey"    CHAR(7),
  "kind"         VARCHAR(16) NOT NULL CHECK ("kind" IN ('CONTRATO','BOLETA','VALIDACION_SII','INFORME','ENTREGABLE','RECEPCION','AUTORIZACION','PAGO','MODIFICACION','REVISION')),
  "linkedBy"     VARCHAR(150) NOT NULL,
  "linkedAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "hon_documento_uq" UNIQUE ("documentId", "contractId", "obligationId", "kind")
);
CREATE INDEX "hon_documento_contrato_idx" ON "hon_documento" ("contractId");
CREATE TRIGGER hon_documento_inmutable BEFORE UPDATE OR DELETE ON "hon_documento" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();
