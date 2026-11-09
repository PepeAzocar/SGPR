-- Módulo de Retenciones Judiciales. Solo agrega estructuras y amplía dos columnas de código:
-- no modifica liquidaciones, no asigna permisos a ningún rol y no carga parámetros legales.
ALTER TABLE "PayrollDataClass" ALTER COLUMN "code" TYPE VARCHAR(20);
ALTER TABLE "PayrollConcept" ALTER COLUMN "dataClassCode" TYPE VARCHAR(20);

ALTER TYPE "PayrollDataOrigin" ADD VALUE IF NOT EXISTS 'JUDICIAL_RETENTION';

CREATE TABLE "rj_obligacion" (
  "id" TEXT PRIMARY KEY, "number" SERIAL UNIQUE, "legalEntityId" TEXT NOT NULL REFERENCES "LegalEntity"("id") ON DELETE RESTRICT,
  "employeeId" TEXT NOT NULL REFERENCES "Employee"("id") ON DELETE RESTRICT, "contractId" TEXT REFERENCES "Contract"("id") ON DELETE RESTRICT,
  "type" VARCHAR(20) NOT NULL CHECK ("type" IN ('PENSION_ALIMENTOS','EMBARGO','OTRA')), "court" VARCHAR(200) NOT NULL, "rit" VARCHAR(40), "ruc" VARCHAR(40),
  "status" VARCHAR(22) NOT NULL DEFAULT 'RECIBIDA' CHECK ("status" IN ('RECIBIDA','OBSERVADA','VALIDADA','VIGENTE','PENDIENTE_ACLARACION','SUSPENDIDA','SUSTITUIDA','FINALIZADA')),
  "appliesToFees" BOOLEAN NOT NULL DEFAULT false, "replacesOrderId" TEXT REFERENCES "rj_obligacion"("id") ON DELETE RESTRICT,
  "createdBy" VARCHAR(150) NOT NULL, "createdByUserId" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "rj_obligacion_employeeId_status_idx" ON "rj_obligacion"("employeeId","status");
CREATE INDEX "rj_obligacion_legalEntityId_status_idx" ON "rj_obligacion"("legalEntityId","status");

CREATE TABLE "rj_resolucion" (
  "id" TEXT PRIMARY KEY, "orderId" TEXT NOT NULL REFERENCES "rj_obligacion"("id") ON DELETE RESTRICT, "version" INTEGER NOT NULL,
  "kind" VARCHAR(20) NOT NULL CHECK ("kind" IN ('INICIAL','AUMENTO','REBAJA','NUEVA_RESOLUCION','SUSPENSION','CESE')),
  "resolutionNumber" VARCHAR(60) NOT NULL, "resolutionDate" DATE NOT NULL, "notificationDate" DATE NOT NULL, "legalEffectDate" DATE NOT NULL,
  "firstPayrollPeriod" VARCHAR(7) NOT NULL CHECK ("firstPayrollPeriod" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'), "validTo" DATE,
  "modality" VARCHAR(24), "value" DECIMAL(18,4), "baseCode" VARCHAR(16), "installments" INTEGER, "conditions" VARCHAR(1000),
  "documentId" TEXT REFERENCES "gd_documento"("id") ON DELETE RESTRICT, "documentVersion" INTEGER, "documentSha256" CHAR(64),
  "documentVerifiedBy" VARCHAR(150), "documentVerifiedByUserId" TEXT, "documentVerifiedAt" TIMESTAMP(3),
  "status" VARCHAR(12) NOT NULL DEFAULT 'REGISTRADA' CHECK ("status" IN ('REGISTRADA','APROBADA','RECHAZADA')),
  "registeredBy" VARCHAR(150) NOT NULL, "registeredByUserId" TEXT NOT NULL, "approvedBy" VARCHAR(150), "approvedByUserId" TEXT, "approvedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "rj_resolucion_uq" UNIQUE ("orderId","version"),
  CONSTRAINT "rj_resolucion_doble_control" CHECK ("status" <> 'APROBADA' OR ("documentId" IS NOT NULL AND "documentVerifiedByUserId" IS NOT NULL AND "approvedByUserId" IS NOT NULL AND "approvedByUserId" <> "registeredByUserId"))
);

CREATE TABLE "rj_destinatario" (
  "id" TEXT PRIMARY KEY, "orderId" TEXT NOT NULL REFERENCES "rj_obligacion"("id") ON DELETE RESTRICT, "holderName" VARCHAR(150) NOT NULL, "holderRut" VARCHAR(12) NOT NULL,
  "bankId" TEXT NOT NULL REFERENCES "Bank"("id") ON DELETE RESTRICT, "accountType" VARCHAR(30) NOT NULL, "accountNumber" VARCHAR(30) NOT NULL,
  "status" VARCHAR(12) NOT NULL DEFAULT 'PENDIENTE' CHECK ("status" IN ('PENDIENTE','VERIFICADA','REEMPLAZADA','RECHAZADA')), "evidence" VARCHAR(300) NOT NULL,
  "registeredBy" VARCHAR(150) NOT NULL, "registeredByUserId" TEXT NOT NULL, "verifiedBy" VARCHAR(150), "verifiedByUserId" TEXT, "verifiedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "rj_destinatario_doble_control" CHECK ("verifiedByUserId" IS NULL OR "verifiedByUserId" <> "registeredByUserId")
);
CREATE INDEX "rj_destinatario_orderId_status_idx" ON "rj_destinatario"("orderId","status");

CREATE TABLE "rj_aplicacion" (
  "id" TEXT PRIMARY KEY, "payrollResultId" TEXT NOT NULL, "orderId" TEXT NOT NULL REFERENCES "rj_obligacion"("id") ON DELETE RESTRICT, "resolutionId" TEXT, "version" INTEGER,
  "periodKey" VARCHAR(7) NOT NULL, "resultType" VARCHAR(12) NOT NULL, "ordered" DECIMAL(18,2), "applied" DECIMAL(18,2) NOT NULL, "shortfall" DECIMAL(18,2),
  "baseAmount" DECIMAL(18,2), "rate" DECIMAL(18,6), "formula" VARCHAR(300), "parameters" JSONB, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "rj_aplicacion_orderId_periodKey_idx" ON "rj_aplicacion"("orderId","periodKey");
CREATE INDEX "rj_aplicacion_payrollResultId_idx" ON "rj_aplicacion"("payrollResultId");

CREATE TABLE "rj_contabilizacion" (
  "id" TEXT PRIMARY KEY, "orderId" TEXT NOT NULL REFERENCES "rj_obligacion"("id") ON DELETE RESTRICT, "periodKey" VARCHAR(7) NOT NULL, "amount" DECIMAL(18,2) NOT NULL,
  "debitAccount" VARCHAR(50) NOT NULL, "creditAccount" VARCHAR(50) NOT NULL, "evidence" VARCHAR(300) NOT NULL, "createdBy" VARCHAR(150) NOT NULL, "createdByUserId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "rj_contabilizacion_orderId_periodKey_idx" ON "rj_contabilizacion"("orderId","periodKey");

CREATE TABLE "rj_pago" (
  "id" TEXT PRIMARY KEY, "number" SERIAL UNIQUE, "orderId" TEXT NOT NULL REFERENCES "rj_obligacion"("id") ON DELETE RESTRICT, "periodKey" VARCHAR(7) NOT NULL,
  "payeeId" TEXT NOT NULL REFERENCES "rj_destinatario"("id") ON DELETE RESTRICT, "amount" DECIMAL(18,2) NOT NULL CHECK ("amount" > 0),
  "status" VARCHAR(12) NOT NULL DEFAULT 'PREPARADO' CHECK ("status" IN ('PREPARADO','REVISADO','AUTORIZADO','TRANSFERIDO','CONCILIADO','ANULADO')),
  "preparedBy" VARCHAR(150) NOT NULL, "preparedByUserId" TEXT NOT NULL, "reviewedBy" VARCHAR(150), "reviewedByUserId" TEXT, "authorizedBy" VARCHAR(150), "authorizedByUserId" TEXT,
  "registeredBy" VARCHAR(150), "registeredByUserId" TEXT, "bankReference" VARCHAR(100), "transferDate" DATE, "receiptDocumentId" TEXT REFERENCES "gd_documento"("id") ON DELETE RESTRICT,
  "conciliatedBy" VARCHAR(150), "conciliatedByUserId" TEXT, "conciliatedAt" TIMESTAMP(3), "conciliationEvidence" VARCHAR(300), "cancelReason" VARCHAR(500),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "rj_pago_segregacion" CHECK (("reviewedByUserId" IS NULL OR "reviewedByUserId" <> "preparedByUserId") AND ("authorizedByUserId" IS NULL OR ("authorizedByUserId" <> "preparedByUserId" AND "authorizedByUserId" <> "reviewedByUserId")))
);
CREATE INDEX "rj_pago_orderId_periodKey_idx" ON "rj_pago"("orderId","periodKey");

CREATE TABLE "rj_revision_juridica" (
  "id" TEXT PRIMARY KEY, "employeeId" TEXT NOT NULL REFERENCES "Employee"("id") ON DELETE RESTRICT, "orderId" TEXT REFERENCES "rj_obligacion"("id") ON DELETE RESTRICT,
  "kind" VARCHAR(12) NOT NULL CHECK ("kind" IN ('PRELACION','ART_36','FINIQUITO','HONORARIOS','LICENCIA','OTRO')), "detail" VARCHAR(1000) NOT NULL,
  "status" VARCHAR(10) NOT NULL DEFAULT 'ABIERTA' CHECK ("status" IN ('ABIERTA','RESUELTA')), "resolution" VARCHAR(1000), "createdBy" VARCHAR(150) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "resolvedBy" VARCHAR(150), "resolvedAt" TIMESTAMP(3)
);
CREATE INDEX "rj_revision_juridica_status_idx" ON "rj_revision_juridica"("status");

CREATE TABLE "rj_evento" (
  "id" TEXT PRIMARY KEY, "orderId" TEXT, "employeeId" TEXT, "entity" VARCHAR(20) NOT NULL, "entityId" TEXT NOT NULL, "action" VARCHAR(30) NOT NULL,
  "fromStatus" VARCHAR(22), "toStatus" VARCHAR(22), "detail" JSONB, "performedBy" VARCHAR(150) NOT NULL, "performedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "rj_evento_orderId_performedAt_idx" ON "rj_evento"("orderId","performedAt");

CREATE TABLE "rj_auditor_ejecucion" (
  "id" TEXT PRIMARY KEY, "ranBy" VARCHAR(150) NOT NULL, "ranAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "legalEntityId" TEXT, "findingsCount" INTEGER NOT NULL, "findings" JSONB NOT NULL, "sha256" CHAR(64) NOT NULL
);

-- Registros históricos: sin borrado físico y con términos inalterables una vez aprobados.
CREATE FUNCTION rj_sin_borrado() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'RJ_GUARD: los antecedentes judiciales no se eliminan'; END $$;
CREATE TRIGGER rj_obligacion_sin_borrado BEFORE DELETE ON "rj_obligacion" FOR EACH ROW EXECUTE FUNCTION rj_sin_borrado();
CREATE TRIGGER rj_destinatario_sin_borrado BEFORE DELETE ON "rj_destinatario" FOR EACH ROW EXECUTE FUNCTION rj_sin_borrado();
CREATE TRIGGER rj_pago_sin_borrado BEFORE DELETE ON "rj_pago" FOR EACH ROW EXECUTE FUNCTION rj_sin_borrado();
CREATE TRIGGER rj_revision_sin_borrado BEFORE DELETE ON "rj_revision_juridica" FOR EACH ROW EXECUTE FUNCTION rj_sin_borrado();
CREATE FUNCTION rj_resolucion_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'RJ_GUARD: las resoluciones no se eliminan'; END IF;
  IF OLD."status" <> 'REGISTRADA' THEN RAISE EXCEPTION 'RJ_GUARD: una resolución aprobada o rechazada es inalterable'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rj_resolucion_guard BEFORE UPDATE OR DELETE ON "rj_resolucion" FOR EACH ROW EXECUTE FUNCTION rj_resolucion_guard();
CREATE TRIGGER rj_aplicacion_inmutable BEFORE UPDATE OR DELETE ON "rj_aplicacion" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();
CREATE TRIGGER rj_contabilizacion_inmutable BEFORE UPDATE OR DELETE ON "rj_contabilizacion" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();
CREATE TRIGGER rj_evento_inmutable BEFORE UPDATE OR DELETE ON "rj_evento" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();
CREATE TRIGGER rj_auditor_inmutable BEFORE UPDATE OR DELETE ON "rj_auditor_ejecucion" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();

INSERT INTO "PayrollDataClass" ("id","code","name","nature","source","sortOrder","updatedAt") VALUES
('pdc-rju','RETENCION_JUDICIAL','Retenciones judiciales','Órdenes judiciales de descuento aprobadas (versionadas por resolución)','Gestión de Personas → Retenciones Judiciales',900,now())
ON CONFLICT DO NOTHING;
INSERT INTO "PayrollDataItem" ("id","code","classId","name","description","valueType","scope","storage","nature","multiInstance","effectiveFrom","updatedAt") VALUES
('pdi-rju-valor','RJU.VALOR','pdc-rju','Valor ordenado','Monto, cantidad UTM o porcentaje según modalidad','DECIMAL','EMPLOYEE','COMMON','DESCUENTO',true,'1900-01-01',now()),
('pdi-rju-tipo','RJU.TIPO','pdc-rju','Tipo de obligación',NULL,'TEXT','EMPLOYEE','COMMON','DESCUENTO',true,'1900-01-01',now()),
('pdi-rju-modalidad','RJU.MODALIDAD','pdc-rju','Modalidad',NULL,'TEXT','EMPLOYEE','COMMON','DESCUENTO',true,'1900-01-01',now()),
('pdi-rju-base','RJU.BASE','pdc-rju','Base de cálculo',NULL,'TEXT','EMPLOYEE','COMMON','DESCUENTO',true,'1900-01-01',now()),
('pdi-rju-resolucion','RJU.RESOLUCION','pdc-rju','Resolución y versión','Identificador|versión|fecha|número de obligación','TEXT','EMPLOYEE','COMMON','DESCUENTO',true,'1900-01-01',now()),
('pdi-rju-empresa','RJU.EMPRESA','pdc-rju','Empresa',NULL,'TEXT','EMPLOYEE','COMMON','DESCUENTO',true,'1900-01-01',now()),
('pdi-rju-contrato','RJU.CONTRATO','pdc-rju','Contrato asociado','Guion: todos los contratos de la empresa','TEXT','EMPLOYEE','COMMON','DESCUENTO',true,'1900-01-01',now()),
('pdi-rju-destino','RJU.DESTINATARIO','pdc-rju','Destinatario','Referencia, sin datos personales','TEXT','EMPLOYEE','COMMON','DESCUENTO',true,'1900-01-01',now()),
('pdi-rju-cuotas','RJU.CUOTAS','pdc-rju','Cuotas','Cantidad de cuotas|primer período','TEXT','EMPLOYEE','COMMON','DESCUENTO',true,'1900-01-01',now());

INSERT INTO "PayrollConcept" ("id","code","name","type","category","isSystem","dataClassCode","description","updatedAt") VALUES
('pc-rj-alimentos','RJ_PENSION_ALIMENTOS','RETENCIÓN JUDICIAL – PENSIÓN DE ALIMENTOS','DEDUCTION','OTHER_DEDUCTION',true,'RETENCION_JUDICIAL','Descuento ordenado judicialmente; lo calcula CT-09',now()),
('pc-rj-embargo','RJ_EMBARGO','RETENCIÓN JUDICIAL – EMBARGO','DEDUCTION','OTHER_DEDUCTION',true,'RETENCION_JUDICIAL','Descuento ordenado judicialmente; lo calcula CT-09',now()),
('pc-rj-otra','RJ_OTRA','RETENCIÓN JUDICIAL – OTRA ORDEN','DEDUCTION','OTHER_DEDUCTION',true,'RETENCION_JUDICIAL','Descuento ordenado judicialmente; lo calcula CT-09',now())
ON CONFLICT DO NOTHING;

INSERT INTO "gd_categoria" ("id","code","name","description","documentKind","isOfficial","signaturePolicy","deliveryRequired","allowUpload","sensitive","active","createdBy","updatedAt") VALUES
('gdcat_rj_resolucion','RETENCION_JUDICIAL_RESOLUCION','Resolución u oficio judicial','Documento habilitante de una retención judicial','OTRO',false,'NO_REQUIERE',false,true,true,true,'migracion',CURRENT_TIMESTAMP),
('gdcat_rj_comprobante','RETENCION_JUDICIAL_COMPROBANTE','Comprobante de pago de retención judicial','Comprobante de transferencia al destinatario','OTRO',false,'NO_REQUIERE',false,true,true,true,'migracion',CURRENT_TIMESTAMP)
ON CONFLICT DO NOTHING;

INSERT INTO "AccessPermission" (id, code, name, module, description, "createdAt") VALUES
('perm_rj_view','judicial.view','Consultar retenciones judiciales','PEOPLE','Expedientes, control y pagos',CURRENT_TIMESTAMP),
('perm_rj_manage','judicial.manage','Registrar retenciones judiciales','PEOPLE','Obligaciones, resoluciones y destinatarios',CURRENT_TIMESTAMP),
('perm_rj_verify','judicial.verify','Verificar respaldo judicial','PEOPLE','Verificar documento y cuenta del destinatario',CURRENT_TIMESTAMP),
('perm_rj_approve','judicial.approve','Aprobar retenciones judiciales','PEOPLE','Activar una resolución registrada por otra persona',CURRENT_TIMESTAMP),
('perm_rj_prepare','judicial.payment.prepare','Preparar pagos judiciales','PAYROLL','Contabilizar y preparar pagos al destinatario',CURRENT_TIMESTAMP),
('perm_rj_review','judicial.payment.review','Revisar pagos judiciales','PAYROLL','Primera revisión del pago',CURRENT_TIMESTAMP),
('perm_rj_authorize','judicial.payment.authorize','Autorizar pagos judiciales','PAYROLL','Autorización del pago',CURRENT_TIMESTAMP),
('perm_rj_register','judicial.payment.register','Registrar y conciliar pagos judiciales','PAYROLL','Registrar la transferencia y conciliarla',CURRENT_TIMESTAMP),
('perm_rj_legal','judicial.legal.review','Resolver revisiones jurídicas','PEOPLE','Prelación, artículo 36, finiquito y otros',CURRENT_TIMESTAMP),
('perm_rj_audit','judicial.audit','Auditoría de retenciones judiciales','PEOPLE','Ejecutar el Agente Auditor e informes',CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;
