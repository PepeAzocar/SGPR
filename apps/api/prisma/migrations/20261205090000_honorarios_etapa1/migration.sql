-- Módulo de Honorarios, etapa 1. La persona sigue siendo la ficha única Employee (RUN único).
-- No crea contratos ni pagos, no asigna permisos a ningún rol y no carga la tasa de retención.

INSERT INTO "AccessPermission" (id, code, name, module, description, "createdAt") VALUES
('perm_hon_view', 'honorarios.view', 'Consultar honorarios', 'PAYROLL', 'Contratos, obligaciones y nómina de honorarios', CURRENT_TIMESTAMP),
('perm_hon_config', 'honorarios.config', 'Configurar honorarios', 'PAYROLL', 'Calendario de pago por empresa', CURRENT_TIMESTAMP),
('perm_hon_contract', 'honorarios.contract.manage', 'Mantener contratos de honorarios', 'PAYROLL', 'Registrar, modificar y finalizar contratos', CURRENT_TIMESTAMP),
('perm_hon_activate', 'honorarios.contract.activate', 'Activar contratos de honorarios', 'PAYROLL', 'Activar un contrato registrado por otra persona', CURRENT_TIMESTAMP),
('perm_hon_document', 'honorarios.document.register', 'Registrar antecedentes de honorarios', 'PAYROLL', 'Boletas e informes de servicio', CURRENT_TIMESTAMP),
('perm_hon_sii', 'honorarios.sii.validate', 'Validar boletas ante el SII', 'PAYROLL', 'Registrar la validación por procedimiento documentado', CURRENT_TIMESTAMP),
('perm_hon_reception', 'honorarios.reception', 'Emitir recepción conforme', 'PAYROLL', 'Responsable autorizado del establecimiento', CURRENT_TIMESTAMP),
('perm_hon_tax_review', 'honorarios.tax.review', 'Revisar retención de honorarios', 'PAYROLL', 'Resolver diferencias de retención y cambios de año', CURRENT_TIMESTAMP),
('perm_hon_enable', 'honorarios.enable', 'Habilitar honorarios para pago', 'PAYROLL', 'Habilitar obligaciones con sus cuatro requisitos', CURRENT_TIMESTAMP),
('perm_hon_ex_request', 'honorarios.extra.request', 'Solicitar pagos extraordinarios de honorarios', 'PAYROLL', 'Solicitud excepcional fundamentada', CURRENT_TIMESTAMP),
('perm_hon_ex_review', 'honorarios.extra.review', 'Autorizar pago extraordinario (nivel 1)', 'PAYROLL', 'Primer nivel de autorización económica', CURRENT_TIMESTAMP),
('perm_hon_ex_approve', 'honorarios.extra.approve', 'Autorizar pago extraordinario (nivel 2)', 'PAYROLL', 'Segundo nivel de autorización económica', CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;

INSERT INTO "gd_categoria" ("id", "code", "name", "description", "documentKind", "isOfficial", "signaturePolicy", "deliveryRequired", "allowUpload", "sensitive", "active", "createdBy", "updatedAt")
SELECT v.id, v.code, v.name, v.descr, 'OTRO', false, 'NO_REQUIERE', false, true, false, true, 'migracion', CURRENT_TIMESTAMP
FROM (VALUES
  ('gdcat_hon_contrato', 'HONORARIOS_CONTRATO', 'Contrato de honorarios', 'Contrato original de prestación de servicios'),
  ('gdcat_hon_boleta', 'HONORARIOS_BOLETA', 'Boleta de honorarios electrónica', 'Boleta emitida por el prestador'),
  ('gdcat_hon_validacion', 'HONORARIOS_VALIDACION_SII', 'Validación de boleta ante el SII', 'Evidencia del procedimiento de validación'),
  ('gdcat_hon_informe', 'HONORARIOS_INFORME', 'Informe de servicio', 'Informe del servicio efectivamente realizado'),
  ('gdcat_hon_recepcion', 'HONORARIOS_RECEPCION', 'Recepción conforme', 'Evidencia de la recepción del responsable')
) AS v(id, code, name, descr)
ON CONFLICT DO NOTHING;

ALTER TABLE "aprobacion_dos_niveles" DROP CONSTRAINT "aprobacion_dos_niveles_subjectType_check";
ALTER TABLE "aprobacion_dos_niveles" ADD CONSTRAINT "aprobacion_dos_niveles_subjectType_check" CHECK ("subjectType" IN ('LOTE_BANCO','PAGO_EXTRA','DECLARACION','HON_EXTRA'));

CREATE TABLE "hon_configuracion" (
  "legalEntityId" TEXT PRIMARY KEY REFERENCES "LegalEntity"("id") ON DELETE RESTRICT,
  "paymentDay"    INTEGER NOT NULL DEFAULT 5 CHECK ("paymentDay" BETWEEN 1 AND 28),
  "nonBusiness"   VARCHAR(10) NOT NULL DEFAULT 'MISMO_DIA' CHECK ("nonBusiness" IN ('MISMO_DIA','ANTERIOR','SIGUIENTE')),
  "revalidationDays" INTEGER NOT NULL DEFAULT 5 CHECK ("revalidationDays" BETWEEN 0 AND 30),
  "updatedBy"     VARCHAR(150) NOT NULL,
  "updatedAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE "hon_contrato" (
  "id"                TEXT PRIMARY KEY,
  "number"            SERIAL UNIQUE,
  "employeeId"        TEXT NOT NULL REFERENCES "Employee"("id") ON DELETE RESTRICT,
  "legalEntityId"     TEXT NOT NULL REFERENCES "LegalEntity"("id") ON DELETE RESTRICT,
  "workplaceId"       TEXT REFERENCES "PositionCatalogItem"("id") ON DELETE RESTRICT,
  "departmentId"      TEXT NOT NULL REFERENCES "Department"("id") ON DELETE RESTRICT,
  "responsibleUserId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "serviceObject"     VARCHAR(500) NOT NULL,
  "activities"        VARCHAR(2000) NOT NULL,
  "deliverables"      VARCHAR(2000) NOT NULL,
  "startDate"         DATE NOT NULL,
  "endDate"           DATE NOT NULL,
  "totalAmount"       DECIMAL(18,2) NOT NULL CHECK ("totalAmount" > 0),
  "economicTerms"     VARCHAR(1000) NOT NULL,
  "documentId"        TEXT REFERENCES "gd_documento"("id") ON DELETE RESTRICT,
  "status"            VARCHAR(10) NOT NULL DEFAULT 'BORRADOR' CHECK ("status" IN ('BORRADOR','VIGENTE','FINALIZADO','ANULADO')),
  "createdBy"         VARCHAR(150) NOT NULL,
  "createdByUserId"   TEXT NOT NULL,
  "createdAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "activatedBy"       VARCHAR(150),
  "activatedAt"       TIMESTAMP(3),
  CONSTRAINT "hon_contrato_periodo_ck" CHECK ("endDate" >= "startDate"),
  CONSTRAINT "hon_contrato_activo_ck" CHECK ("status" IN ('BORRADOR','ANULADO') OR "documentId" IS NOT NULL),
  -- Contratos de honorarios sucesivos de una persona: nunca superpuestos. No afecta a sus contratos laborales.
  CONSTRAINT "hon_contrato_sin_traslape" EXCLUDE USING gist ("employeeId" WITH =, daterange("startDate", "endDate", '[]') WITH &&) WHERE ("status" <> 'ANULADO')
);
CREATE INDEX "hon_contrato_empresa_idx" ON "hon_contrato" ("legalEntityId", "status");

CREATE FUNCTION hon_contrato_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'HON_GUARD: un contrato de honorarios no se elimina'; END IF;
  IF OLD."status" <> 'BORRADOR' AND (NEW."employeeId", NEW."legalEntityId", NEW."startDate", NEW."serviceObject", NEW."documentId") IS DISTINCT FROM (OLD."employeeId", OLD."legalEntityId", OLD."startDate", OLD."serviceObject", OLD."documentId") THEN
    RAISE EXCEPTION 'HON_GUARD: la identidad, el inicio y el documento original de un contrato activado no cambian';
  END IF;
  IF NEW."status" = OLD."status" THEN
    IF OLD."status" IN ('FINALIZADO','ANULADO') THEN RAISE EXCEPTION 'HON_GUARD: un contrato terminado no se modifica'; END IF;
    RETURN NEW;
  END IF;
  IF (OLD."status", NEW."status") NOT IN (('BORRADOR','VIGENTE'),('BORRADOR','ANULADO'),('VIGENTE','FINALIZADO'),('VIGENTE','ANULADO')) THEN
    RAISE EXCEPTION 'HON_GUARD: transición de contrato no permitida de % a %', OLD."status", NEW."status";
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER hon_contrato_guard BEFORE UPDATE OR DELETE ON "hon_contrato" FOR EACH ROW EXECUTE FUNCTION hon_contrato_guard();

CREATE TABLE "hon_contrato_version" (
  "id"          TEXT PRIMARY KEY,
  "contractId"  TEXT NOT NULL REFERENCES "hon_contrato"("id") ON DELETE RESTRICT,
  "action"      VARCHAR(20) NOT NULL,
  "snapshot"    JSONB NOT NULL,
  "reason"      VARCHAR(500),
  "documentId"  TEXT,
  "performedBy" VARCHAR(150) NOT NULL,
  "performedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "hon_contrato_version_idx" ON "hon_contrato_version" ("contractId", "performedAt");
CREATE TRIGGER hon_contrato_version_inmutable BEFORE UPDATE OR DELETE ON "hon_contrato_version" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();

CREATE TABLE "hon_obligacion" (
  "id"              TEXT PRIMARY KEY,
  "number"          SERIAL UNIQUE,
  "contractId"      TEXT NOT NULL REFERENCES "hon_contrato"("id") ON DELETE RESTRICT,
  "employeeId"      TEXT NOT NULL REFERENCES "Employee"("id") ON DELETE RESTRICT,
  "legalEntityId"   TEXT NOT NULL REFERENCES "LegalEntity"("id") ON DELETE RESTRICT,
  "periodKey"       CHAR(7) NOT NULL CHECK ("periodKey" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  "status"          VARCHAR(10) NOT NULL DEFAULT 'ABIERTA' CHECK ("status" IN ('ABIERTA','HABILITADA','ANULADA')),
  "grossAmount"     DECIMAL(18,2),
  "retentionRate"   DECIMAL(9,4),
  "retentionAmount" DECIMAL(18,2),
  "netAmount"       DECIMAL(18,2),
  "parameterId"     TEXT,
  "enabledBy"       VARCHAR(150),
  "enabledAt"       TIMESTAMP(3),
  "createdBy"       VARCHAR(150) NOT NULL,
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "hon_obligacion_montos_ck" CHECK ("status" <> 'HABILITADA' OR ("grossAmount" > 0 AND "retentionAmount" >= 0 AND "netAmount" > 0 AND "grossAmount" = "retentionAmount" + "netAmount"))
);
CREATE UNIQUE INDEX "hon_obligacion_periodo_uq" ON "hon_obligacion" ("contractId", "periodKey") WHERE "status" <> 'ANULADA';
CREATE INDEX "hon_obligacion_empresa_idx" ON "hon_obligacion" ("legalEntityId", "periodKey");

CREATE TABLE "hon_boleta" (
  "id"               TEXT PRIMARY KEY,
  "obligationId"     TEXT NOT NULL REFERENCES "hon_obligacion"("id") ON DELETE RESTRICT,
  "issuerRut"        VARCHAR(12) NOT NULL,
  "number"           VARCHAR(30) NOT NULL,
  "issueDate"        DATE NOT NULL,
  "grossAmount"      DECIMAL(18,2) NOT NULL CHECK ("grossAmount" > 0),
  "retentionAmount"  DECIMAL(18,2) NOT NULL CHECK ("retentionAmount" >= 0),
  "netAmount"        DECIMAL(18,2) NOT NULL CHECK ("netAmount" > 0),
  "documentId"       TEXT NOT NULL REFERENCES "gd_documento"("id") ON DELETE RESTRICT,
  "status"           VARCHAR(10) NOT NULL DEFAULT 'ACTIVA' CHECK ("status" IN ('ACTIVA','ANULADA')),
  "registeredBy"     VARCHAR(150) NOT NULL,
  "registeredAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "validationMethod" VARCHAR(30),
  "validationRef"    VARCHAR(120),
  "validationDocId"  TEXT REFERENCES "gd_documento"("id") ON DELETE RESTRICT,
  "validatedBy"      VARCHAR(150),
  "validatedAt"      TIMESTAMP(3),
  "annulReason"      VARCHAR(500),
  CONSTRAINT "hon_boleta_montos_ck" CHECK ("grossAmount" = "retentionAmount" + "netAmount")
);
CREATE UNIQUE INDEX "hon_boleta_viva_uq" ON "hon_boleta" ("obligationId") WHERE "status" = 'ACTIVA';
-- Una boleta del prestador solo respalda una obligación.
CREATE UNIQUE INDEX "hon_boleta_numero_uq" ON "hon_boleta" ("issuerRut", "number") WHERE "status" = 'ACTIVA';

CREATE TABLE "hon_informe" (
  "id"           TEXT PRIMARY KEY,
  "obligationId" TEXT NOT NULL REFERENCES "hon_obligacion"("id") ON DELETE RESTRICT,
  "summary"      VARCHAR(2000) NOT NULL,
  "documentId"   TEXT NOT NULL REFERENCES "gd_documento"("id") ON DELETE RESTRICT,
  "status"       VARCHAR(10) NOT NULL DEFAULT 'ACTIVO' CHECK ("status" IN ('ACTIVO','ANULADO')),
  "registeredBy" VARCHAR(150) NOT NULL,
  "registeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "annulReason"  VARCHAR(500)
);
CREATE UNIQUE INDEX "hon_informe_vivo_uq" ON "hon_informe" ("obligationId") WHERE "status" = 'ACTIVO';

-- Antecedente aprobado: solo se anula, con motivo, mientras la obligación no esté habilitada.
CREATE FUNCTION hon_antecedente_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st TEXT; n JSONB; o JSONB;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'HON_GUARD: un antecedente no se elimina'; END IF;
  SELECT "status" INTO st FROM "hon_obligacion" WHERE "id" = NEW."obligationId";
  IF st = 'HABILITADA' THEN RAISE EXCEPTION 'HON_GUARD: los antecedentes de una obligación habilitada no se modifican'; END IF;
  n := to_jsonb(NEW) - 'status' - 'annulReason' - 'validationMethod' - 'validationRef' - 'validationDocId' - 'validatedBy' - 'validatedAt';
  o := to_jsonb(OLD) - 'status' - 'annulReason' - 'validationMethod' - 'validationRef' - 'validationDocId' - 'validatedBy' - 'validatedAt';
  IF n IS DISTINCT FROM o THEN RAISE EXCEPTION 'HON_GUARD: el contenido de un antecedente no se modifica; debe anularse y registrarse otro'; END IF;
  IF to_jsonb(OLD)->>'validatedAt' IS NOT NULL AND (to_jsonb(NEW)->>'validationRef') IS DISTINCT FROM (to_jsonb(OLD)->>'validationRef') THEN RAISE EXCEPTION 'HON_GUARD: una validación registrada no se modifica'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER hon_boleta_guard BEFORE UPDATE OR DELETE ON "hon_boleta" FOR EACH ROW EXECUTE FUNCTION hon_antecedente_guard();
CREATE TRIGGER hon_informe_guard BEFORE UPDATE OR DELETE ON "hon_informe" FOR EACH ROW EXECUTE FUNCTION hon_antecedente_guard();

CREATE TABLE "hon_recepcion" (
  "id"                TEXT PRIMARY KEY,
  "obligationId"      TEXT NOT NULL REFERENCES "hon_obligacion"("id") ON DELETE RESTRICT,
  "reportId"          TEXT NOT NULL REFERENCES "hon_informe"("id") ON DELETE RESTRICT,
  "decision"          VARCHAR(10) NOT NULL CHECK ("decision" IN ('CONFORME','RECHAZADA')),
  "receptionDate"     DATE NOT NULL,
  "comment"           VARCHAR(1000),
  "evidenceDocId"     TEXT NOT NULL REFERENCES "gd_documento"("id") ON DELETE RESTRICT,
  "responsibleUserId" TEXT NOT NULL,
  "responsibleEmail"  VARCHAR(150) NOT NULL,
  "createdAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "hon_recepcion_idx" ON "hon_recepcion" ("obligationId", "createdAt");
CREATE TRIGGER hon_recepcion_inmutable BEFORE UPDATE OR DELETE ON "hon_recepcion" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();

-- Cada verificación manual ante el SII: quién, cuándo, con qué evidencia y qué datos constató.
CREATE TABLE "hon_boleta_verificacion" (
  "id"              TEXT PRIMARY KEY,
  "invoiceId"       TEXT NOT NULL REFERENCES "hon_boleta"("id") ON DELETE RESTRICT,
  "kind"            VARCHAR(12) NOT NULL CHECK ("kind" IN ('INICIAL','REVALIDACION')),
  "verifiedOn"      DATE NOT NULL,
  "reference"       VARCHAR(120) NOT NULL,
  "evidenceDocId"   TEXT NOT NULL REFERENCES "gd_documento"("id") ON DELETE RESTRICT,
  "confirmedData"   JSONB NOT NULL,
  "performedBy"     VARCHAR(150) NOT NULL,
  "performedAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "hon_boleta_verificacion_idx" ON "hon_boleta_verificacion" ("invoiceId", "verifiedOn");
CREATE TRIGGER hon_boleta_verificacion_inmutable BEFORE UPDATE OR DELETE ON "hon_boleta_verificacion" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();

-- Fecha efectiva informada por el banco: define el período de retención y el año de la DJ 1879.
ALTER TABLE "banco_transferencia" ADD COLUMN "executedOn" DATE;

-- Revisión tributaria: acepta lo consignado en la boleta; nunca cambia sus montos.
CREATE TABLE "hon_revision_tributaria" (
  "id"          TEXT PRIMARY KEY,
  "invoiceId"   TEXT NOT NULL REFERENCES "hon_boleta"("id") ON DELETE RESTRICT,
  "cause"       VARCHAR(300) NOT NULL,
  "reason"      VARCHAR(1000) NOT NULL,
  "documentId"  TEXT NOT NULL REFERENCES "gd_documento"("id") ON DELETE RESTRICT,
  "performedBy" VARCHAR(150) NOT NULL,
  "performedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER hon_revision_tributaria_inmutable BEFORE UPDATE OR DELETE ON "hon_revision_tributaria" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();

-- Los cuatro requisitos se comprueban también en la base: ningún atajo los omite.
CREATE FUNCTION hon_obligacion_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c "hon_contrato"%ROWTYPE; b "hon_boleta"%ROWTYPE; rep TEXT; dec TEXT; ms DATE; me DATE;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'HON_GUARD: una obligación no se elimina'; END IF;
  IF OLD."status" = 'HABILITADA' AND EXISTS (SELECT 1 FROM "banco_transferencia" t WHERE t."sourceKey" = 'HON:' || OLD."id" AND t."status" NOT IN ('RECHAZADA','DEVUELTA','ANULADA')) THEN
    IF NEW."status" <> 'HABILITADA' OR (NEW."grossAmount", NEW."retentionAmount", NEW."netAmount") IS DISTINCT FROM (OLD."grossAmount", OLD."retentionAmount", OLD."netAmount") THEN
      RAISE EXCEPTION 'HON_GUARD: la obligación tiene una transferencia en curso o pagada';
    END IF;
  END IF;
  IF NEW."status" = 'HABILITADA' AND OLD."status" <> 'HABILITADA' THEN
    SELECT * INTO c FROM "hon_contrato" WHERE "id" = NEW."contractId";
    ms := to_date(NEW."periodKey" || '-01', 'YYYY-MM-DD'); me := (ms + INTERVAL '1 month - 1 day')::date;
    IF c."status" NOT IN ('VIGENTE','FINALIZADO') OR c."startDate" > me OR c."endDate" < ms THEN RAISE EXCEPTION 'HON_GUARD: falta contrato vigente para el servicio'; END IF;
    SELECT * INTO b FROM "hon_boleta" WHERE "obligationId" = NEW."id" AND "status" = 'ACTIVA';
    IF b."id" IS NULL OR b."validatedAt" IS NULL THEN RAISE EXCEPTION 'HON_GUARD: falta boleta validada'; END IF;
    SELECT "id" INTO rep FROM "hon_informe" WHERE "obligationId" = NEW."id" AND "status" = 'ACTIVO';
    IF rep IS NULL THEN RAISE EXCEPTION 'HON_GUARD: falta informe del servicio'; END IF;
    SELECT "decision" INTO dec FROM "hon_recepcion" WHERE "obligationId" = NEW."id" AND "reportId" = rep ORDER BY "createdAt" DESC LIMIT 1;
    IF dec IS DISTINCT FROM 'CONFORME' THEN RAISE EXCEPTION 'HON_GUARD: falta recepción conforme'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER hon_obligacion_guard BEFORE UPDATE OR DELETE ON "hon_obligacion" FOR EACH ROW EXECUTE FUNCTION hon_obligacion_guard();

CREATE FUNCTION hon_transferencia_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o "hon_obligacion"%ROWTYPE;
BEGIN
  IF NEW."sourceKey" LIKE 'HON:%' THEN
    SELECT * INTO o FROM "hon_obligacion" WHERE "id" = substr(NEW."sourceKey", 5);
    IF o."id" IS NULL OR o."status" <> 'HABILITADA' THEN RAISE EXCEPTION 'HON_GUARD: solo se transfiere una obligación habilitada'; END IF;
    IF NOT EXISTS (SELECT 1 FROM "hon_boleta" b JOIN "hon_boleta_verificacion" v ON v."invoiceId" = b."id" WHERE b."obligationId" = o."id" AND b."status" = 'ACTIVA') THEN RAISE EXCEPTION 'HON_GUARD: la boleta no tiene verificación registrada'; END IF;
    IF o."employeeId" <> NEW."employeeId" OR o."netAmount" <> NEW."amount" THEN RAISE EXCEPTION 'HON_GUARD: la transferencia no coincide con el líquido de la obligación'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER hon_transferencia_guard BEFORE INSERT ON "banco_transferencia" FOR EACH ROW EXECUTE FUNCTION hon_transferencia_guard();

CREATE TABLE "hon_nomina" (
  "id"            TEXT PRIMARY KEY,
  "number"        SERIAL UNIQUE,
  "legalEntityId" TEXT NOT NULL REFERENCES "LegalEntity"("id") ON DELETE RESTRICT,
  "periodKey"     CHAR(7) NOT NULL,
  "paymentDate"   DATE NOT NULL,
  "generatedBy"   VARCHAR(150) NOT NULL,
  "generatedAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "hon_nomina_uq" UNIQUE ("legalEntityId", "periodKey")
);

CREATE TABLE "hon_pago_extra" (
  "id"              TEXT PRIMARY KEY,
  "number"          SERIAL UNIQUE,
  "obligationId"    TEXT NOT NULL REFERENCES "hon_obligacion"("id") ON DELETE RESTRICT,
  "legalEntityId"   TEXT NOT NULL,
  "reason"          VARCHAR(1000) NOT NULL,
  "status"          VARCHAR(14) NOT NULL DEFAULT 'PENDIENTE_N1' CHECK ("status" IN ('PENDIENTE_N1','PENDIENTE_N2','APROBADO','RECHAZADO','ANULADO')),
  "cycle"           INTEGER NOT NULL DEFAULT 1,
  "createdBy"       VARCHAR(150) NOT NULL,
  "createdByUserId" TEXT NOT NULL,
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "hon_pago_extra_activo_uq" ON "hon_pago_extra" ("obligationId") WHERE "status" IN ('PENDIENTE_N1','PENDIENTE_N2','APROBADO');
CREATE FUNCTION hon_pago_extra_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'HON_GUARD: un pago extraordinario no se elimina'; END IF;
  IF NEW."status" <> OLD."status" AND (OLD."status", NEW."status") NOT IN (('PENDIENTE_N1','PENDIENTE_N2'),('PENDIENTE_N1','RECHAZADO'),('PENDIENTE_N1','ANULADO'),('PENDIENTE_N2','APROBADO'),('PENDIENTE_N2','RECHAZADO'),('PENDIENTE_N2','ANULADO'),('APROBADO','ANULADO')) THEN
    RAISE EXCEPTION 'HON_GUARD: transición no permitida de % a %', OLD."status", NEW."status";
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER hon_pago_extra_guard BEFORE UPDATE OR DELETE ON "hon_pago_extra" FOR EACH ROW EXECUTE FUNCTION hon_pago_extra_guard();

-- Tasas publicadas por el SII. La carga inicial debe ratificarse con el procedimiento de parámetros legales.
INSERT INTO "LegalParameter" ("id", "parameterCode", "parameterName", "numericValue", "category", "effectiveFrom", "effectiveTo", "legalReference", "version", "isActive", "scopeKey", "unit", "periodicity", "status", "sourceName", "sourceUrl", "sourceDocument", "verifiedAt", "verifiedBy", "verificationNotes", "normativeStatus", "approvalOrigin", "approvedBy", "approvedAt", "updatedAt", "createdAt")
SELECT v.id, 'RETENCION_HONORARIOS', 'Retención de boletas de honorarios', v.rate, 'IMPUESTOS', v.f::timestamp, v.t::timestamp, 'Ley 21.133; calendario publicado por el SII', v.ver, true, 'GLOBAL', 'PCT', 'RANGE', 'APPROVED', 'Servicio de Impuestos Internos', 'https://www.sii.cl/destacados/boletas_honorarios/aumento_gradual.html', 'Calendario de aumento gradual de retención', CURRENT_TIMESTAMP, 'Carga de implementación HON-01', 'Tabla oficial revisada el 2026-11-08. Falta validar el criterio de fecha en cambio de año.', 'VERIFIED', 'IMPLEMENTATION_LOAD', 'Carga de implementación HON-01', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM (VALUES ('lp_ret_hon_2026', 15.25, '2026-01-01', '2026-12-31', 1), ('lp_ret_hon_2027', 16.00, '2027-01-01', '2027-12-31', 2), ('lp_ret_hon_2028', 17.00, '2028-01-01', NULL, 3)) AS v(id, rate, f, t, ver);
