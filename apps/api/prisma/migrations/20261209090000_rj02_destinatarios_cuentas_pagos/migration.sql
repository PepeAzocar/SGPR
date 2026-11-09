-- RJ-02: destinatarios judiciales, cuentas cifradas y acreditación de pagos. Migración aditiva: las
-- tablas de RJ-01 no tenían filas de pago al crearla; no borra columnas ni datos. Sin permisos asignados.

CREATE TABLE "rj_beneficiario" (
  "id" TEXT PRIMARY KEY, "number" SERIAL UNIQUE, "orderId" TEXT NOT NULL REFERENCES "rj_obligacion"("id") ON DELETE RESTRICT,
  "resolutionId" TEXT NOT NULL REFERENCES "rj_resolucion"("id") ON DELETE RESTRICT,
  "relation" VARCHAR(60) NOT NULL, "dataEnc" TEXT NOT NULL, "personHash" CHAR(64) NOT NULL, "maskedName" VARCHAR(60) NOT NULL, "maskedRun" VARCHAR(20) NOT NULL,
  "sharePct" DECIMAL(5,2) CHECK ("sharePct" IS NULL OR ("sharePct" > 0 AND "sharePct" <= 100)), "validFrom" DATE NOT NULL, "validTo" DATE, "replacesId" TEXT REFERENCES "rj_beneficiario"("id") ON DELETE RESTRICT,
  "documentId" TEXT REFERENCES "gd_documento"("id") ON DELETE RESTRICT, "documentVersion" INTEGER, "documentSha256" CHAR(64),
  "status" VARCHAR(12) NOT NULL DEFAULT 'REGISTRADO' CHECK ("status" IN ('REGISTRADO','REVISADO','ACTIVO','SUSTITUIDO','INACTIVO','RECHAZADO')),
  "registeredBy" VARCHAR(150) NOT NULL, "registeredByUserId" TEXT NOT NULL, "reviewedBy" VARCHAR(150), "reviewedByUserId" TEXT, "reviewedAt" TIMESTAMP(3),
  "approvedBy" VARCHAR(150), "approvedByUserId" TEXT, "approvedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "rj_beneficiario_control" CHECK (
    ("reviewedByUserId" IS NULL OR "reviewedByUserId" <> "registeredByUserId")
    AND ("approvedByUserId" IS NULL OR ("approvedByUserId" <> "registeredByUserId" AND "approvedByUserId" <> "reviewedByUserId"))
    AND ("status" NOT IN ('ACTIVO','SUSTITUIDO') OR ("documentId" IS NOT NULL AND "approvedByUserId" IS NOT NULL)))
);
CREATE INDEX "rj_beneficiario_orderId_status_idx" ON "rj_beneficiario"("orderId","status");
CREATE UNIQUE INDEX "rj_beneficiario_persona_uq" ON "rj_beneficiario"("orderId","personHash") WHERE "status" IN ('REGISTRADO','REVISADO','ACTIVO') AND "replacesId" IS NULL;

CREATE TABLE "rj_cuenta" (
  "id" TEXT PRIMARY KEY, "number" SERIAL UNIQUE, "orderId" TEXT NOT NULL REFERENCES "rj_obligacion"("id") ON DELETE RESTRICT,
  "beneficiaryId" TEXT NOT NULL REFERENCES "rj_beneficiario"("id") ON DELETE RESTRICT, "resolutionId" TEXT NOT NULL REFERENCES "rj_resolucion"("id") ON DELETE RESTRICT,
  "modality" VARCHAR(20) NOT NULL CHECK ("modality" IN ('TRANSFERENCIA','DEPOSITO_JUDICIAL','OTRO_AUTORIZADO')), "productType" VARCHAR(20), "bankId" TEXT REFERENCES "Bank"("id") ON DELETE RESTRICT,
  "dataEnc" TEXT NOT NULL, "accountHash" CHAR(64) NOT NULL, "accountLast4" VARCHAR(4), "maskedHolder" VARCHAR(60) NOT NULL, "equivalentInstrument" VARCHAR(500),
  "authorizedOn" DATE NOT NULL, "validFrom" DATE NOT NULL, "validTo" DATE, "replacesId" TEXT REFERENCES "rj_cuenta"("id") ON DELETE RESTRICT,
  "documentId" TEXT REFERENCES "gd_documento"("id") ON DELETE RESTRICT, "documentVersion" INTEGER, "documentSha256" CHAR(64),
  "status" VARCHAR(12) NOT NULL DEFAULT 'REGISTRADA' CHECK ("status" IN ('REGISTRADA','REVISADA','ACTIVA','REEMPLAZADA','INACTIVA','RECHAZADA')),
  "registeredBy" VARCHAR(150) NOT NULL, "registeredByUserId" TEXT NOT NULL, "reviewedBy" VARCHAR(150), "reviewedByUserId" TEXT, "reviewedAt" TIMESTAMP(3),
  "approvedBy" VARCHAR(150), "approvedByUserId" TEXT, "approvedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "rj_cuenta_control" CHECK (
    ("reviewedByUserId" IS NULL OR "reviewedByUserId" <> "registeredByUserId")
    AND ("approvedByUserId" IS NULL OR ("approvedByUserId" <> "registeredByUserId" AND "approvedByUserId" <> "reviewedByUserId"))
    AND ("status" NOT IN ('ACTIVA','REEMPLAZADA') OR ("documentId" IS NOT NULL AND "approvedByUserId" IS NOT NULL)))
);
CREATE UNIQUE INDEX "rj_cuenta_activa_uq" ON "rj_cuenta"("beneficiaryId") WHERE "status" = 'ACTIVA';
CREATE UNIQUE INDEX "rj_cuenta_duplicada_uq" ON "rj_cuenta"("beneficiaryId","accountHash") WHERE "status" IN ('REGISTRADA','REVISADA','ACTIVA');

-- Lo registrado (dato cifrado, documento una vez revisado) no se reescribe: un cambio es una fila nueva.
CREATE FUNCTION rj_destino_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'RJ_GUARD: los destinatarios y cuentas no se eliminan'; END IF;
  IF NEW."dataEnc" IS DISTINCT FROM OLD."dataEnc" OR NEW."orderId" IS DISTINCT FROM OLD."orderId" OR NEW."resolutionId" IS DISTINCT FROM OLD."resolutionId" OR NEW."validFrom" IS DISTINCT FROM OLD."validFrom" THEN
    RAISE EXCEPTION 'RJ_GUARD: el antecedente registrado es inalterable; registre una sustitución';
  END IF;
  IF OLD."status" NOT IN ('REGISTRADO','REGISTRADA') AND NEW."documentId" IS DISTINCT FROM OLD."documentId" THEN RAISE EXCEPTION 'RJ_GUARD: el respaldo revisado es inalterable'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rj_beneficiario_guard BEFORE UPDATE OR DELETE ON "rj_beneficiario" FOR EACH ROW EXECUTE FUNCTION rj_destino_guard();
CREATE TRIGGER rj_cuenta_guard BEFORE UPDATE OR DELETE ON "rj_cuenta" FOR EACH ROW EXECUTE FUNCTION rj_destino_guard();

ALTER TABLE "rj_resolucion" ADD COLUMN "paymentDueDay" INTEGER CHECK ("paymentDueDay" BETWEEN 1 AND 31);

ALTER TABLE "rj_aplicacion" ADD COLUMN "payrollRunId" TEXT, ADD COLUMN "employeeId" TEXT, ADD COLUMN "destination" JSONB;

-- Circuito de pago ampliado (RJ-01 no alcanzó a registrar pagos en la base oficial).
ALTER TABLE "rj_pago" DROP CONSTRAINT "rj_pago_status_check";
UPDATE "rj_pago" SET "status" = CASE "status" WHEN 'PREPARADO' THEN 'PREPARADA' WHEN 'REVISADO' THEN 'REVISADA' WHEN 'AUTORIZADO' THEN 'AUTORIZADA' WHEN 'TRANSFERIDO' THEN 'PAGADA' WHEN 'CONCILIADO' THEN 'CONCILIADA' WHEN 'ANULADO' THEN 'ANULADA' ELSE "status" END;
ALTER TABLE "rj_pago"
  ADD CONSTRAINT "rj_pago_status_check" CHECK ("status" IN ('PENDIENTE','PREPARADA','REVISADA','AUTORIZADA','ENVIADA','PAGADA','PARCIAL','RECHAZADA','CONCILIADA','ANULADA')),
  ALTER COLUMN "status" SET DEFAULT 'PENDIENTE', ALTER COLUMN "payeeId" DROP NOT NULL, ALTER COLUMN "preparedBy" DROP NOT NULL, ALTER COLUMN "preparedByUserId" DROP NOT NULL,
  ADD COLUMN "beneficiaryId" TEXT REFERENCES "rj_beneficiario"("id") ON DELETE RESTRICT, ADD COLUMN "accountId" TEXT REFERENCES "rj_cuenta"("id") ON DELETE RESTRICT,
  ADD COLUMN "resolutionId" TEXT REFERENCES "rj_resolucion"("id") ON DELETE RESTRICT, ADD COLUMN "accountMask" VARCHAR(20), ADD COLUMN "bankName" VARCHAR(100), ADD COLUMN "dueDate" DATE,
  ADD COLUMN "paidAmount" DECIMAL(18,2) NOT NULL DEFAULT 0, ADD COLUMN "conciliatedAmount" DECIMAL(18,2) NOT NULL DEFAULT 0, ADD COLUMN "generatedBy" VARCHAR(150),
  ADD COLUMN "sentBy" VARCHAR(150), ADD COLUMN "sentByUserId" TEXT, ADD COLUMN "sentAt" TIMESTAMP(3), ADD COLUMN "rejectReason" VARCHAR(500),
  ADD COLUMN "closedBy" VARCHAR(150), ADD COLUMN "closedByUserId" TEXT, ADD COLUMN "closedAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "rj_pago_en_curso_uq" ON "rj_pago"("orderId","periodKey","beneficiaryId") WHERE "beneficiaryId" IS NOT NULL AND "status" NOT IN ('ANULADA','RECHAZADA','CONCILIADA');

CREATE TABLE "rj_pago_movimiento" (
  "id" TEXT PRIMARY KEY, "paymentId" TEXT NOT NULL REFERENCES "rj_pago"("id") ON DELETE RESTRICT,
  "kind" VARCHAR(22) NOT NULL CHECK ("kind" IN ('ENVIO','PAGO','RECHAZO','CONCILIACION','CONCILIACION_FALLIDA')), "amount" DECIMAL(18,2) NOT NULL, "movementDate" DATE NOT NULL,
  "bankName" VARCHAR(100), "accountMask" VARCHAR(20), "operationId" VARCHAR(100), "documentId" TEXT REFERENCES "gd_documento"("id") ON DELETE RESTRICT, "documentSha256" CHAR(64), "evidence" VARCHAR(500),
  "performedBy" VARCHAR(150) NOT NULL, "performedByUserId" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "rj_pago_movimiento_paymentId_idx" ON "rj_pago_movimiento"("paymentId");
CREATE UNIQUE INDEX "rj_pago_operacion_uq" ON "rj_pago_movimiento"("operationId") WHERE "kind" = 'PAGO';
CREATE TRIGGER rj_pago_movimiento_inmutable BEFORE UPDATE OR DELETE ON "rj_pago_movimiento" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();

CREATE TABLE "rj_incidencia" (
  "id" TEXT PRIMARY KEY, "orderId" TEXT NOT NULL REFERENCES "rj_obligacion"("id") ON DELETE RESTRICT, "periodKey" VARCHAR(7), "kind" VARCHAR(24) NOT NULL, "severity" VARCHAR(10) NOT NULL DEFAULT 'URGENTE',
  "detail" VARCHAR(500) NOT NULL, "status" VARCHAR(10) NOT NULL DEFAULT 'ABIERTA' CHECK ("status" IN ('ABIERTA','RESUELTA')), "createdBy" VARCHAR(150) NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolvedBy" VARCHAR(150), "resolvedAt" TIMESTAMP(3), "resolution" VARCHAR(500)
);
CREATE UNIQUE INDEX "rj_incidencia_abierta_uq" ON "rj_incidencia"("orderId", COALESCE("periodKey",''), "kind") WHERE "status" = 'ABIERTA';
CREATE TRIGGER rj_incidencia_sin_borrado BEFORE DELETE ON "rj_incidencia" FOR EACH ROW EXECUTE FUNCTION rj_sin_borrado();

INSERT INTO "gd_categoria" ("id","code","name","description","documentKind","isOfficial","signaturePolicy","deliveryRequired","allowUpload","sensitive","active","createdBy","updatedAt") VALUES
('gdcat_rj_destino','RETENCION_JUDICIAL_DESTINATARIO','Habilitante de destinatario o cuenta judicial','Documento que autoriza un destinatario o un medio de pago','OTRO',false,'NO_REQUIERE',false,true,true,true,'migracion',CURRENT_TIMESTAMP),
('gdcat_rj_certificado','RETENCION_JUDICIAL_CERTIFICADO','Certificado de Cumplimiento de Retenciones Judiciales','Informe institucional de evidencia; no es certificación del tribunal','OTRO',false,'NO_REQUIERE',false,false,true,true,'migracion',CURRENT_TIMESTAMP)
ON CONFLICT DO NOTHING;

INSERT INTO "AccessPermission" (id, code, name, module, description, "createdAt") VALUES
('perm_rj_sensitive','judicial.sensitive','Ver datos completos de destinatarios y cuentas','PEOPLE','Revelar RUN y número de cuenta, con registro de cada consulta',CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;
