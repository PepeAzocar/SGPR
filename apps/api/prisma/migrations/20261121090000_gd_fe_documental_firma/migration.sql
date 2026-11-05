-- GPR-GD (Gestión Documental) y GPR-FE (Firma Electrónica). Migración aditiva: solo tablas nuevas gd_*/fe_*.

-- CreateTable
CREATE TABLE "gd_categoria" (
    "id" TEXT NOT NULL,
    "code" VARCHAR(60) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "description" VARCHAR(500),
    "documentKind" VARCHAR(40) NOT NULL,
    "legalEntityId" TEXT,
    "laborRegimeId" TEXT,
    "isOfficial" BOOLEAN NOT NULL DEFAULT false,
    "signaturePolicy" VARCHAR(15) NOT NULL DEFAULT 'NO_REQUIERE',
    "deliveryRequired" BOOLEAN NOT NULL DEFAULT false,
    "allowUpload" BOOLEAN NOT NULL DEFAULT true,
    "sensitive" BOOLEAN NOT NULL DEFAULT false,
    "retentionYears" INTEGER,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" VARCHAR(150),
    "updatedBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "gd_categoria_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gd_expediente" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gd_expediente_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gd_documento" (
    "id" TEXT NOT NULL,
    "number" VARCHAR(30) NOT NULL,
    "fileId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "legalEntityId" TEXT NOT NULL,
    "laborRegimeId" TEXT,
    "categoryId" TEXT NOT NULL,
    "title" VARCHAR(250) NOT NULL,
    "description" VARCHAR(500),
    "sourceType" VARCHAR(20) NOT NULL,
    "sourceId" VARCHAR(191),
    "contractId" VARCHAR(191),
    "payrollResultId" VARCHAR(191),
    "periodKey" VARCHAR(7),
    "processType" VARCHAR(12),
    "correctionNumber" INTEGER,
    "templateVersionId" TEXT,
    "status" VARCHAR(12) NOT NULL DEFAULT 'VIGENTE',
    "isOfficial" BOOLEAN NOT NULL DEFAULT false,
    "isSimulation" BOOLEAN NOT NULL DEFAULT false,
    "simulationOfId" TEXT,
    "validFrom" DATE,
    "validTo" DATE,
    "responsibleEmail" VARCHAR(150),
    "currentVersionNumber" INTEGER NOT NULL DEFAULT 0,
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" VARCHAR(150),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "annulledAt" TIMESTAMP(3),
    "annulledBy" VARCHAR(150),
    "annulReason" VARCHAR(500),

    CONSTRAINT "gd_documento_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gd_version" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "versionNumber" INTEGER NOT NULL,
    "storageKey" VARCHAR(300) NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "mimeType" VARCHAR(60) NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "originalName" VARCHAR(255) NOT NULL,
    "origin" VARCHAR(20) NOT NULL,
    "changeReason" VARCHAR(500),
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gd_version_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gd_auditoria" (
    "id" TEXT NOT NULL,
    "documentId" VARCHAR(191),
    "versionId" VARCHAR(191),
    "employeeId" VARCHAR(191),
    "legalEntityId" VARCHAR(191),
    "action" VARCHAR(40) NOT NULL,
    "performedBy" VARCHAR(150),
    "performedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "detail" JSONB,

    CONSTRAINT "gd_auditoria_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gd_entrega" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "legalEntityId" TEXT NOT NULL,
    "status" VARCHAR(12) NOT NULL,
    "channel" VARCHAR(20),
    "consentId" TEXT,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "issuedBy" VARCHAR(150),
    "deliveredAt" TIMESTAMP(3),
    "deliveredBy" VARCHAR(150),
    "receivedAt" TIMESTAMP(3),
    "receiptEvidence" VARCHAR(500),
    "isSimulation" BOOLEAN NOT NULL DEFAULT false,
    "annulledAt" TIMESTAMP(3),
    "annulledBy" VARCHAR(150),
    "annulReason" VARCHAR(500),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "gd_entrega_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gd_consentimiento" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "legalEntityId" TEXT NOT NULL,
    "status" VARCHAR(10) NOT NULL,
    "email" VARCHAR(150),
    "alternativeChannel" VARCHAR(20),
    "evidence" VARCHAR(500) NOT NULL,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "revokeReason" VARCHAR(500),
    "recordedBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gd_consentimiento_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fe_proveedor" (
    "id" TEXT NOT NULL,
    "legalEntityId" TEXT NOT NULL,
    "providerCode" VARCHAR(40) NOT NULL,
    "signatureMode" VARCHAR(5) NOT NULL,
    "environment" VARCHAR(12) NOT NULL,
    "status" VARCHAR(22) NOT NULL DEFAULT 'CONFIGURADO',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "credentialRef" VARCHAR(100),
    "webhookSecretRef" VARCHAR(100),
    "settings" JSONB,
    "validatedAt" TIMESTAMP(3),
    "validatedBy" VARCHAR(150),
    "notes" VARCHAR(500),
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" VARCHAR(150),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fe_proveedor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fe_circuito" (
    "id" TEXT NOT NULL,
    "code" VARCHAR(60) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "legalEntityId" TEXT,
    "laborRegimeId" TEXT,
    "categoryId" TEXT,
    "documentKind" VARCHAR(40),
    "mode" VARCHAR(12) NOT NULL,
    "requiresApproval" BOOLEAN NOT NULL DEFAULT true,
    "signatureOptional" BOOLEAN NOT NULL DEFAULT false,
    "expiresInDays" INTEGER NOT NULL DEFAULT 15,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fe_circuito_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fe_circuito_paso" (
    "id" TEXT NOT NULL,
    "circuitId" TEXT NOT NULL,
    "stepOrder" INTEGER NOT NULL,
    "role" VARCHAR(30) NOT NULL,
    "action" VARCHAR(10) NOT NULL DEFAULT 'FIRMAR',
    "required" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "fe_circuito_paso_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fe_solicitud" (
    "id" TEXT NOT NULL,
    "number" VARCHAR(30) NOT NULL,
    "documentId" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "versionSha256" CHAR(64) NOT NULL,
    "legalEntityId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "circuitId" TEXT,
    "providerConfigId" TEXT,
    "providerCode" VARCHAR(40),
    "signatureMode" VARCHAR(5),
    "mode" VARCHAR(12) NOT NULL,
    "status" VARCHAR(22) NOT NULL,
    "isSimulation" BOOLEAN NOT NULL DEFAULT false,
    "signatureOptional" BOOLEAN NOT NULL DEFAULT false,
    "expiresAt" TIMESTAMP(3),
    "idempotencyKey" VARCHAR(120),
    "externalId" VARCHAR(150),
    "requestedBy" VARCHAR(150),
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedBy" VARCHAR(150),
    "approvedAt" TIMESTAMP(3),
    "approvalNote" VARCHAR(500),
    "sentAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "cancelledBy" VARCHAR(150),
    "cancelReason" VARCHAR(500),
    "errorMessage" VARCHAR(500),
    "signedArtifactKey" VARCHAR(300),
    "signedArtifactSha256" CHAR(64),
    "signedVersionId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fe_solicitud_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fe_firmante" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "stepOrder" INTEGER NOT NULL,
    "role" VARCHAR(30) NOT NULL,
    "action" VARCHAR(10) NOT NULL DEFAULT 'FIRMAR',
    "required" BOOLEAN NOT NULL DEFAULT true,
    "employeeId" TEXT,
    "fullName" VARCHAR(200) NOT NULL,
    "rut" VARCHAR(12),
    "email" VARCHAR(150),
    "status" VARCHAR(12) NOT NULL DEFAULT 'PENDIENTE',
    "enabledAt" TIMESTAMP(3),
    "actedAt" TIMESTAMP(3),
    "rejectionReason" VARCHAR(500),
    "evidence" JSONB,

    CONSTRAINT "fe_firmante_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fe_evento" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "participantId" VARCHAR(191),
    "seq" INTEGER NOT NULL,
    "eventType" VARCHAR(40) NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actor" VARCHAR(150),
    "source" VARCHAR(12) NOT NULL,
    "detail" JSONB,
    "prevHash" CHAR(64) NOT NULL,
    "hash" CHAR(64) NOT NULL,

    CONSTRAINT "fe_evento_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fe_evento_externo" (
    "id" TEXT NOT NULL,
    "providerCode" VARCHAR(40) NOT NULL,
    "externalEventId" VARCHAR(150) NOT NULL,
    "requestId" VARCHAR(191),
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "signatureValid" BOOLEAN NOT NULL,
    "payloadSha256" CHAR(64) NOT NULL,
    "status" VARCHAR(12) NOT NULL,
    "error" VARCHAR(500),

    CONSTRAINT "fe_evento_externo_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "gd_categoria_documentKind_idx" ON "gd_categoria"("documentKind");

-- CreateIndex
CREATE UNIQUE INDEX "gd_expediente_employeeId_key" ON "gd_expediente"("employeeId");

-- CreateIndex
CREATE UNIQUE INDEX "gd_documento_number_key" ON "gd_documento"("number");

-- CreateIndex
CREATE INDEX "gd_documento_employeeId_idx" ON "gd_documento"("employeeId");

-- CreateIndex
CREATE INDEX "gd_documento_legalEntityId_idx" ON "gd_documento"("legalEntityId");

-- CreateIndex
CREATE INDEX "gd_documento_categoryId_idx" ON "gd_documento"("categoryId");

-- CreateIndex
CREATE INDEX "gd_documento_sourceType_sourceId_idx" ON "gd_documento"("sourceType", "sourceId");

-- CreateIndex
CREATE UNIQUE INDEX "gd_version_storageKey_key" ON "gd_version"("storageKey");

-- CreateIndex
CREATE UNIQUE INDEX "gd_version_documentId_versionNumber_key" ON "gd_version"("documentId", "versionNumber");

-- CreateIndex
CREATE INDEX "gd_auditoria_documentId_idx" ON "gd_auditoria"("documentId");

-- CreateIndex
CREATE INDEX "gd_auditoria_employeeId_idx" ON "gd_auditoria"("employeeId");

-- CreateIndex
CREATE INDEX "gd_entrega_documentId_idx" ON "gd_entrega"("documentId");

-- CreateIndex
CREATE INDEX "gd_consentimiento_employeeId_legalEntityId_idx" ON "gd_consentimiento"("employeeId", "legalEntityId");

-- CreateIndex
CREATE INDEX "fe_proveedor_legalEntityId_idx" ON "fe_proveedor"("legalEntityId");

-- CreateIndex
CREATE UNIQUE INDEX "fe_circuito_paso_circuitId_stepOrder_role_key" ON "fe_circuito_paso"("circuitId", "stepOrder", "role");

-- CreateIndex
CREATE UNIQUE INDEX "fe_solicitud_number_key" ON "fe_solicitud"("number");

-- CreateIndex
CREATE UNIQUE INDEX "fe_solicitud_idempotencyKey_key" ON "fe_solicitud"("idempotencyKey");

-- CreateIndex
CREATE INDEX "fe_solicitud_documentId_idx" ON "fe_solicitud"("documentId");

-- CreateIndex
CREATE INDEX "fe_solicitud_legalEntityId_status_idx" ON "fe_solicitud"("legalEntityId", "status");

-- CreateIndex
CREATE INDEX "fe_firmante_requestId_idx" ON "fe_firmante"("requestId");

-- CreateIndex
CREATE UNIQUE INDEX "fe_evento_requestId_seq_key" ON "fe_evento"("requestId", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "fe_evento_externo_providerCode_externalEventId_key" ON "fe_evento_externo"("providerCode", "externalEventId");

-- AddForeignKey
ALTER TABLE "gd_categoria" ADD CONSTRAINT "gd_categoria_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gd_categoria" ADD CONSTRAINT "gd_categoria_laborRegimeId_fkey" FOREIGN KEY ("laborRegimeId") REFERENCES "LaborRegime"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gd_expediente" ADD CONSTRAINT "gd_expediente_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gd_documento" ADD CONSTRAINT "gd_documento_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "gd_expediente"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gd_documento" ADD CONSTRAINT "gd_documento_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gd_documento" ADD CONSTRAINT "gd_documento_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gd_documento" ADD CONSTRAINT "gd_documento_laborRegimeId_fkey" FOREIGN KEY ("laborRegimeId") REFERENCES "LaborRegime"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gd_documento" ADD CONSTRAINT "gd_documento_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "gd_categoria"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gd_documento" ADD CONSTRAINT "gd_documento_templateVersionId_fkey" FOREIGN KEY ("templateVersionId") REFERENCES "ContractTemplateVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gd_documento" ADD CONSTRAINT "gd_documento_simulationOfId_fkey" FOREIGN KEY ("simulationOfId") REFERENCES "gd_documento"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gd_version" ADD CONSTRAINT "gd_version_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "gd_documento"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gd_entrega" ADD CONSTRAINT "gd_entrega_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "gd_documento"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gd_entrega" ADD CONSTRAINT "gd_entrega_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "gd_version"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gd_entrega" ADD CONSTRAINT "gd_entrega_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gd_entrega" ADD CONSTRAINT "gd_entrega_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gd_entrega" ADD CONSTRAINT "gd_entrega_consentId_fkey" FOREIGN KEY ("consentId") REFERENCES "gd_consentimiento"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gd_consentimiento" ADD CONSTRAINT "gd_consentimiento_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gd_consentimiento" ADD CONSTRAINT "gd_consentimiento_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fe_proveedor" ADD CONSTRAINT "fe_proveedor_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fe_circuito" ADD CONSTRAINT "fe_circuito_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fe_circuito" ADD CONSTRAINT "fe_circuito_laborRegimeId_fkey" FOREIGN KEY ("laborRegimeId") REFERENCES "LaborRegime"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fe_circuito" ADD CONSTRAINT "fe_circuito_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "gd_categoria"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fe_circuito_paso" ADD CONSTRAINT "fe_circuito_paso_circuitId_fkey" FOREIGN KEY ("circuitId") REFERENCES "fe_circuito"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fe_solicitud" ADD CONSTRAINT "fe_solicitud_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "gd_documento"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fe_solicitud" ADD CONSTRAINT "fe_solicitud_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "gd_version"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fe_solicitud" ADD CONSTRAINT "fe_solicitud_signedVersionId_fkey" FOREIGN KEY ("signedVersionId") REFERENCES "gd_version"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fe_solicitud" ADD CONSTRAINT "fe_solicitud_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fe_solicitud" ADD CONSTRAINT "fe_solicitud_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fe_solicitud" ADD CONSTRAINT "fe_solicitud_circuitId_fkey" FOREIGN KEY ("circuitId") REFERENCES "fe_circuito"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fe_solicitud" ADD CONSTRAINT "fe_solicitud_providerConfigId_fkey" FOREIGN KEY ("providerConfigId") REFERENCES "fe_proveedor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fe_firmante" ADD CONSTRAINT "fe_firmante_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "fe_solicitud"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fe_firmante" ADD CONSTRAINT "fe_firmante_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fe_evento" ADD CONSTRAINT "fe_evento_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "fe_solicitud"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ═════════════════════════════════════════════════════════════════════════════════════════════
-- GPR-GD / GPR-FE — reglas de integridad en la base (además de las validaciones del servicio)
-- Migración ADITIVA: solo crea tablas gd_* / fe_*, permisos y configuración base. No modifica
-- contratos, anexos, liquidaciones ni ninguna tabla existente.
-- ═════════════════════════════════════════════════════════════════════════════════════════════

-- Unicidades parciales (no expresables en Prisma) --------------------------------------------
-- Un documento por registro de origen (contrato, anexo, liquidación…): la sincronización no duplica.
CREATE UNIQUE INDEX "gd_documento_origen_unico" ON "gd_documento" ("sourceType", "sourceId")
  WHERE "sourceId" IS NOT NULL AND NOT "isSimulation";
CREATE UNIQUE INDEX "gd_categoria_codigo_ambito" ON "gd_categoria" ("code", COALESCE("legalEntityId", ''), COALESCE("laborRegimeId", ''));
-- Una entrega activa por versión.
CREATE UNIQUE INDEX "gd_entrega_version_activa" ON "gd_entrega" ("versionId") WHERE "status" <> 'ANULADO';
-- Un consentimiento vigente (otorgado o rechazado) por colaborador y empresa.
CREATE UNIQUE INDEX "gd_consentimiento_vigente" ON "gd_consentimiento" ("employeeId", "legalEntityId") WHERE "status" <> 'REVOCADO';
-- Un proveedor habilitado por empresa y ambiente.
CREATE UNIQUE INDEX "fe_proveedor_habilitado" ON "fe_proveedor" ("legalEntityId", "environment") WHERE "enabled";
-- Una solicitud activa por versión documental (prevención de duplicados).
CREATE UNIQUE INDEX "fe_solicitud_version_activa" ON "fe_solicitud" ("versionId")
  WHERE "status" IN ('BORRADOR', 'PENDIENTE_APROBACION', 'APROBADA', 'EN_FIRMA');
CREATE UNIQUE INDEX "fe_circuito_codigo_ambito" ON "fe_circuito" ("code", COALESCE("legalEntityId", ''), COALESCE("laborRegimeId", ''), COALESCE("categoryId", ''));

-- Restricciones de dominio --------------------------------------------------------------------
ALTER TABLE "gd_categoria" ADD CONSTRAINT "gd_categoria_firma_chk" CHECK ("signaturePolicy" IN ('NO_REQUIERE', 'OPCIONAL', 'OBLIGATORIA'));
ALTER TABLE "gd_documento" ADD CONSTRAINT "gd_documento_estado_chk" CHECK ("status" IN ('BORRADOR', 'VIGENTE', 'ANULADO'));
ALTER TABLE "gd_documento" ADD CONSTRAINT "gd_documento_simulacion_chk" CHECK (NOT ("isOfficial" AND "isSimulation"));
ALTER TABLE "gd_documento" ADD CONSTRAINT "gd_documento_vigencia_chk" CHECK ("validTo" IS NULL OR "validFrom" IS NULL OR "validTo" >= "validFrom");
ALTER TABLE "gd_version" ADD CONSTRAINT "gd_version_sha256_chk" CHECK ("sha256" ~ '^[0-9a-f]{64}$');
ALTER TABLE "gd_entrega" ADD CONSTRAINT "gd_entrega_estado_chk" CHECK ("status" IN ('EMITIDO', 'ENTREGADO', 'RECIBIDO', 'ANULADO'));
ALTER TABLE "gd_consentimiento" ADD CONSTRAINT "gd_consentimiento_estado_chk" CHECK ("status" IN ('OTORGADO', 'RECHAZADO', 'REVOCADO'));
ALTER TABLE "fe_proveedor" ADD CONSTRAINT "fe_proveedor_modo_chk" CHECK ("signatureMode" IN ('FES', 'FEA') AND "environment" IN ('SIMULACION', 'PRODUCCION'));
-- El proveedor MOCK solo existe en simulación; un proveedor real solo se habilita una vez VALIDADO.
ALTER TABLE "fe_proveedor" ADD CONSTRAINT "fe_proveedor_mock_chk" CHECK ("providerCode" <> 'MOCK' OR "environment" = 'SIMULACION');
ALTER TABLE "fe_proveedor" ADD CONSTRAINT "fe_proveedor_habilitacion_chk" CHECK (NOT "enabled" OR "status" = 'VALIDADO' OR ("providerCode" = 'MOCK' AND "environment" = 'SIMULACION'));
ALTER TABLE "fe_circuito" ADD CONSTRAINT "fe_circuito_modo_chk" CHECK ("mode" IN ('SECUENCIAL', 'PARALELO') AND "expiresInDays" BETWEEN 1 AND 365);
-- Aislamiento de simulaciones: una solicitud oficial nunca usa el proveedor MOCK, y una simulada solo el MOCK.
ALTER TABLE "fe_solicitud" ADD CONSTRAINT "fe_solicitud_simulacion_chk" CHECK (
  ("isSimulation" AND ("providerCode" IS NULL OR "providerCode" = 'MOCK')) OR (NOT "isSimulation" AND "providerCode" IS DISTINCT FROM 'MOCK'));

-- Funciones de protección ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION gd_inmutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'GD_INMUTABLE: % no admite % (registro de integridad append-only)', TG_TABLE_NAME, TG_OP USING ERRCODE = 'P0001';
END $$;

CREATE OR REPLACE FUNCTION gd_sin_eliminacion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'GD_SIN_ELIMINACION_FISICA: % no se elimina; use anulación lógica con motivo', TG_TABLE_NAME USING ERRCODE = 'P0001';
END $$;

-- Versiones, auditoría y eventos de firma: nunca se modifican ni eliminan.
CREATE TRIGGER gd_version_inmutable BEFORE UPDATE OR DELETE ON "gd_version" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();
CREATE TRIGGER gd_auditoria_inmutable BEFORE UPDATE OR DELETE ON "gd_auditoria" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();
CREATE TRIGGER fe_evento_inmutable BEFORE UPDATE OR DELETE ON "fe_evento" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();
CREATE TRIGGER fe_evento_externo_inmutable BEFORE UPDATE OR DELETE ON "fe_evento_externo" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();

-- Sin eliminación física.
CREATE TRIGGER gd_documento_sin_eliminar BEFORE DELETE ON "gd_documento" FOR EACH ROW EXECUTE FUNCTION gd_sin_eliminacion();
CREATE TRIGGER gd_expediente_sin_eliminar BEFORE DELETE ON "gd_expediente" FOR EACH ROW EXECUTE FUNCTION gd_sin_eliminacion();
CREATE TRIGGER gd_categoria_sin_eliminar BEFORE DELETE ON "gd_categoria" FOR EACH ROW EXECUTE FUNCTION gd_sin_eliminacion();
CREATE TRIGGER gd_entrega_sin_eliminar BEFORE DELETE ON "gd_entrega" FOR EACH ROW EXECUTE FUNCTION gd_sin_eliminacion();
CREATE TRIGGER gd_consentimiento_sin_eliminar BEFORE DELETE ON "gd_consentimiento" FOR EACH ROW EXECUTE FUNCTION gd_sin_eliminacion();
CREATE TRIGGER fe_proveedor_sin_eliminar BEFORE DELETE ON "fe_proveedor" FOR EACH ROW EXECUTE FUNCTION gd_sin_eliminacion();
CREATE TRIGGER fe_circuito_sin_eliminar BEFORE DELETE ON "fe_circuito" FOR EACH ROW EXECUTE FUNCTION gd_sin_eliminacion();
CREATE TRIGGER fe_circuito_paso_sin_eliminar BEFORE DELETE ON "fe_circuito_paso" FOR EACH ROW EXECUTE FUNCTION gd_sin_eliminacion();
CREATE TRIGGER fe_solicitud_sin_eliminar BEFORE DELETE ON "fe_solicitud" FOR EACH ROW EXECUTE FUNCTION gd_sin_eliminacion();
CREATE TRIGGER fe_firmante_sin_eliminar BEFORE DELETE ON "fe_firmante" FOR EACH ROW EXECUTE FUNCTION gd_sin_eliminacion();

-- Documentos: ninguna modificación silenciosa. Toda actualización exige motivo (gpr.gd_motivo), la
-- identidad del documento no cambia, un anulado no se reactiva y el cambio queda en gd_auditoria.
CREATE OR REPLACE FUNCTION gd_documento_control() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  motivo text := NULLIF(current_setting('gpr.gd_motivo', true), '');
  usuario text := NULLIF(current_setting('gpr.gd_usuario', true), '');
  cambios jsonb := '{}'::jsonb;
  k text;
BEGIN
  IF motivo IS NULL THEN
    RAISE EXCEPTION 'GD_MODIFICACION_SIN_MOTIVO: el documento % no se modifica sin motivo registrado', OLD."number" USING ERRCODE = 'P0001';
  END IF;
  IF NEW."employeeId" IS DISTINCT FROM OLD."employeeId" OR NEW."legalEntityId" IS DISTINCT FROM OLD."legalEntityId"
     OR NEW."fileId" IS DISTINCT FROM OLD."fileId" OR NEW."number" IS DISTINCT FROM OLD."number"
     OR NEW."sourceType" IS DISTINCT FROM OLD."sourceType" OR NEW."sourceId" IS DISTINCT FROM OLD."sourceId"
     OR NEW."isOfficial" IS DISTINCT FROM OLD."isOfficial" OR NEW."isSimulation" IS DISTINCT FROM OLD."isSimulation"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" OR NEW."createdBy" IS DISTINCT FROM OLD."createdBy" THEN
    RAISE EXCEPTION 'GD_IDENTIDAD_INMUTABLE: la identidad del documento % no se modifica', OLD."number" USING ERRCODE = 'P0001';
  END IF;
  IF OLD."status" = 'ANULADO' THEN
    RAISE EXCEPTION 'GD_DOCUMENTO_ANULADO: el documento % está anulado y no admite cambios', OLD."number" USING ERRCODE = 'P0001';
  END IF;
  IF NEW."currentVersionNumber" < OLD."currentVersionNumber" THEN
    RAISE EXCEPTION 'GD_VERSION_RETROCESO: el documento % no vuelve a una versión anterior', OLD."number" USING ERRCODE = 'P0001';
  END IF;
  IF NEW."status" = 'ANULADO' AND (NEW."annulReason" IS NULL OR NEW."annulledAt" IS NULL) THEN
    RAISE EXCEPTION 'GD_ANULACION_SIN_MOTIVO: la anulación exige motivo y fecha' USING ERRCODE = 'P0001';
  END IF;
  FOR k IN SELECT jsonb_object_keys(to_jsonb(NEW)) LOOP
    IF k NOT IN ('updatedAt', 'updatedBy') AND (to_jsonb(NEW) -> k) IS DISTINCT FROM (to_jsonb(OLD) -> k) THEN
      cambios := cambios || jsonb_build_object(k, jsonb_build_object('antes', to_jsonb(OLD) -> k, 'despues', to_jsonb(NEW) -> k));
    END IF;
  END LOOP;
  INSERT INTO "gd_auditoria" (id, "documentId", "employeeId", "legalEntityId", action, "performedBy", "performedAt", detail)
  VALUES ('gdaud_' || md5(random()::text || clock_timestamp()::text), OLD.id, OLD."employeeId", OLD."legalEntityId",
          CASE WHEN NEW."status" = 'ANULADO' THEN 'ANULACION' ELSE 'MODIFICACION' END,
          COALESCE(usuario, NEW."updatedBy"), clock_timestamp(), jsonb_build_object('motivo', motivo, 'cambios', cambios));
  RETURN NEW;
END $$;
CREATE TRIGGER gd_documento_control BEFORE UPDATE ON "gd_documento" FOR EACH ROW EXECUTE FUNCTION gd_documento_control();

-- Una versión de simulación solo puede pertenecer a un documento de simulación.
CREATE OR REPLACE FUNCTION gd_version_control() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE sim boolean;
BEGIN
  SELECT "isSimulation" INTO sim FROM "gd_documento" WHERE id = NEW."documentId";
  IF (NEW."origin" = 'SIMULACION') IS DISTINCT FROM COALESCE(sim, false) AND (NEW."origin" = 'SIMULACION' OR sim) THEN
    RAISE EXCEPTION 'GD_SIMULACION_AISLADA: una versión de simulación solo pertenece a un documento de simulación' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER gd_version_control BEFORE INSERT ON "gd_version" FOR EACH ROW EXECUTE FUNCTION gd_version_control();

-- Entregas: solo avanzan (EMITIDO → ENTREGADO → RECIBIDO); la anulación no aplica a lo recibido.
CREATE OR REPLACE FUNCTION gd_entrega_control() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."documentId" IS DISTINCT FROM OLD."documentId" OR NEW."versionId" IS DISTINCT FROM OLD."versionId" THEN
    RAISE EXCEPTION 'GD_ENTREGA_INMUTABLE: la entrega no cambia de documento ni de versión' USING ERRCODE = 'P0001';
  END IF;
  IF OLD."status" IN ('RECIBIDO', 'ANULADO') AND NEW."status" IS DISTINCT FROM OLD."status" THEN
    RAISE EXCEPTION 'GD_ENTREGA_CERRADA: una entrega % no cambia de estado', OLD."status" USING ERRCODE = 'P0001';
  END IF;
  IF OLD."status" = 'ENTREGADO' AND NEW."status" = 'EMITIDO' THEN
    RAISE EXCEPTION 'GD_ENTREGA_RETROCESO: la entrega no retrocede' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER gd_entrega_control BEFORE UPDATE ON "gd_entrega" FOR EACH ROW EXECUTE FUNCTION gd_entrega_control();

-- Consentimiento: solo se revoca (no se reescribe).
CREATE OR REPLACE FUNCTION gd_consentimiento_control() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."status" = 'REVOCADO' OR NEW."status" <> 'REVOCADO' OR NEW."revokedAt" IS NULL
     OR NEW."employeeId" IS DISTINCT FROM OLD."employeeId" OR NEW."legalEntityId" IS DISTINCT FROM OLD."legalEntityId"
     OR NEW."evidence" IS DISTINCT FROM OLD."evidence" OR NEW."grantedAt" IS DISTINCT FROM OLD."grantedAt" THEN
    RAISE EXCEPTION 'GD_CONSENTIMIENTO: un consentimiento solo se revoca, con fecha' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER gd_consentimiento_control BEFORE UPDATE ON "gd_consentimiento" FOR EACH ROW EXECUTE FUNCTION gd_consentimiento_control();

-- Solicitudes de firma: la versión firmada es inalterable y los estados finales no cambian.
CREATE OR REPLACE FUNCTION fe_solicitud_control() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."documentId" IS DISTINCT FROM OLD."documentId" OR NEW."versionId" IS DISTINCT FROM OLD."versionId"
     OR NEW."versionSha256" IS DISTINCT FROM OLD."versionSha256" OR NEW."isSimulation" IS DISTINCT FROM OLD."isSimulation"
     OR NEW."requestedBy" IS DISTINCT FROM OLD."requestedBy" OR NEW."number" IS DISTINCT FROM OLD."number" THEN
    RAISE EXCEPTION 'FE_SOLICITUD_INMUTABLE: la solicitud % queda asociada a una versión inalterable', OLD."number" USING ERRCODE = 'P0001';
  END IF;
  IF OLD."status" IN ('COMPLETADA', 'RECHAZADA', 'VENCIDA', 'ANULADA') AND NEW."status" IS DISTINCT FROM OLD."status" THEN
    RAISE EXCEPTION 'FE_SOLICITUD_CERRADA: la solicitud % (%) no cambia de estado', OLD."number", OLD."status" USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER fe_solicitud_control BEFORE UPDATE ON "fe_solicitud" FOR EACH ROW EXECUTE FUNCTION fe_solicitud_control();

-- Configuración base (no son datos de personas) -----------------------------------------------
-- Categorías iniciales (ámbito general: todas las empresas y regímenes). El plazo de conservación
-- queda sin definir: no se supone un plazo legal no verificado.
INSERT INTO "gd_categoria" (id, code, name, description, "documentKind", "isOfficial", "signaturePolicy", "deliveryRequired", "allowUpload", sensitive, active, "createdBy", "createdAt", "updatedAt") VALUES
('gdcat_contrato', 'CONTRATO_TRABAJO', 'Contrato de trabajo', 'Contratos generados en GPR o incorporados al expediente', 'CONTRATO', true, 'OBLIGATORIA', true, true, false, true, 'migracion-gd-fe', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('gdcat_anexo', 'ANEXO_CONTRATO', 'Anexo de contrato', 'Anexos y modificaciones contractuales', 'ANEXO', true, 'OBLIGATORIA', true, true, false, true, 'migracion-gd-fe', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('gdcat_liq_regular', 'LIQUIDACION_REMUNERACIONES', 'Liquidación de remuneraciones', 'Liquidaciones definitivas del proceso REGULAR', 'LIQUIDACION_REGULAR', true, 'OPCIONAL', true, false, true, true, 'migracion-gd-fe', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('gdcat_liq_correccion', 'LIQUIDACION_CORRECCION', 'Liquidación de corrección', 'Cada corrección definitiva se conserva por separado', 'LIQUIDACION_CORRECCION', true, 'OPCIONAL', true, false, true, true, 'migracion-gd-fe', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('gdcat_general', 'DOCUMENTO_GENERAL', 'Documento laboral general', 'Otros documentos del colaborador (repositorio abierto a nuevos tipos)', 'OTRO', false, 'NO_REQUIERE', false, true, false, true, 'migracion-gd-fe', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);

-- Circuitos iniciales: contratos y anexos secuenciales (representante legal → colaborador) con
-- aprobación previa; liquidaciones con firma OPCIONAL del colaborador (no condiciona el pago).
INSERT INTO "fe_circuito" (id, code, name, "categoryId", "documentKind", mode, "requiresApproval", "signatureOptional", "expiresInDays", active, "createdBy", "createdAt", "updatedAt") VALUES
('fecir_contrato', 'FE_CONTRATO', 'Contrato de trabajo', 'gdcat_contrato', 'CONTRATO', 'SECUENCIAL', true, false, 15, true, 'migracion-gd-fe', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('fecir_anexo', 'FE_ANEXO', 'Anexo de contrato', 'gdcat_anexo', 'ANEXO', 'SECUENCIAL', true, false, 15, true, 'migracion-gd-fe', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('fecir_liq', 'FE_LIQUIDACION', 'Liquidación de remuneraciones', 'gdcat_liq_regular', 'LIQUIDACION_REGULAR', 'PARALELO', false, true, 30, true, 'migracion-gd-fe', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('fecir_liq_corr', 'FE_LIQUIDACION_CORRECCION', 'Liquidación de corrección', 'gdcat_liq_correccion', 'LIQUIDACION_CORRECCION', 'PARALELO', false, true, 30, true, 'migracion-gd-fe', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
INSERT INTO "fe_circuito_paso" (id, "circuitId", "stepOrder", role, action, required) VALUES
('fepaso_ctr_1', 'fecir_contrato', 1, 'REPRESENTANTE_LEGAL', 'FIRMAR', true),
('fepaso_ctr_2', 'fecir_contrato', 2, 'COLABORADOR', 'FIRMAR', true),
('fepaso_anx_1', 'fecir_anexo', 1, 'REPRESENTANTE_LEGAL', 'FIRMAR', true),
('fepaso_anx_2', 'fecir_anexo', 2, 'COLABORADOR', 'FIRMAR', true),
('fepaso_liq_1', 'fecir_liq', 1, 'COLABORADOR', 'FIRMAR', true),
('fepaso_lqc_1', 'fecir_liq_corr', 1, 'COLABORADOR', 'FIRMAR', true);

-- Permisos y roles (segregación de funciones) -------------------------------------------------
INSERT INTO "AccessPermission" (id, code, name, module, description, "createdAt") VALUES
('perm_gd_view', 'documents.view', 'Consultar expedientes y documentos', 'DOCUMENTS', 'Expediente digital, documentos, versiones, entregas', CURRENT_TIMESTAMP),
('perm_gd_download', 'documents.download', 'Descargar documentos', 'DOCUMENTS', 'Descarga con verificación de integridad (auditada)', CURRENT_TIMESTAMP),
('perm_gd_manage', 'documents.manage', 'Registrar documentos', 'DOCUMENTS', 'Cargar, generar desde plantilla, nuevas versiones y sincronizar fuentes', CURRENT_TIMESTAMP),
('perm_gd_annul', 'documents.annul', 'Anular documentos', 'DOCUMENTS', 'Anulación lógica con motivo (nunca eliminación física)', CURRENT_TIMESTAMP),
('perm_gd_delivery', 'documents.delivery', 'Gestionar entregas y consentimientos', 'DOCUMENTS', 'Entrega, recepción y consentimiento de documentación electrónica', CURRENT_TIMESTAMP),
('perm_gd_config', 'documents.config', 'Configurar categorías documentales', 'DOCUMENTS', 'Categorías por empresa y régimen', CURRENT_TIMESTAMP),
('perm_gd_audit', 'documents.audit', 'Auditoría documental', 'DOCUMENTS', 'Historial completo de accesos y cambios', CURRENT_TIMESTAMP),
('perm_gd_simulate', 'documents.simulate', 'Crear copias de simulación', 'DOCUMENTS', 'Copias aisladas para pruebas de firma (sin validez)', CURRENT_TIMESTAMP),
('perm_fe_view', 'signature.view', 'Consultar solicitudes de firma', 'SIGNATURE', 'Solicitudes, firmantes y estados', CURRENT_TIMESTAMP),
('perm_fe_request', 'signature.request', 'Solicitar firmas', 'SIGNATURE', 'Crear y enviar solicitudes de firma', CURRENT_TIMESTAMP),
('perm_fe_approve', 'signature.approve', 'Aprobar solicitudes de firma', 'SIGNATURE', 'Aprobación previa (distinta de quien solicita)', CURRENT_TIMESTAMP),
('perm_fe_cancel', 'signature.cancel', 'Anular solicitudes de firma', 'SIGNATURE', 'Anulación con motivo', CURRENT_TIMESTAMP),
('perm_fe_evidence', 'signature.evidence', 'Consultar evidencias de firma', 'SIGNATURE', 'Cadena de eventos y verificación técnica', CURRENT_TIMESTAMP),
('perm_fe_config', 'signature.config', 'Configurar firma electrónica', 'SIGNATURE', 'Proveedores, modalidad y circuitos por empresa', CURRENT_TIMESTAMP),
('perm_fe_simulate', 'signature.simulate', 'Operar el proveedor de simulación', 'SIGNATURE', 'Acciones del proveedor MOCK (sin validez jurídica)', CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;

INSERT INTO "AccessRole" (id, code, name, description, "isActive", "createdAt", "updatedAt") VALUES
('role_gd_admin', 'DOCUMENT_ADMIN', 'Administrador documental', 'Registra, versiona, entrega y anula documentos; configura categorías', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('role_gd_query', 'DOCUMENT_QUERY', 'Consulta documental', 'Consulta y descarga de expedientes', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('role_gd_auditor', 'DOCUMENT_AUDITOR', 'Auditor documental', 'Consulta y auditoría (solo lectura)', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('role_fe_requester', 'SIGNATURE_REQUESTER', 'Solicitante de firmas', 'Crea, envía y anula solicitudes de firma', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('role_fe_approver', 'SIGNATURE_APPROVER', 'Aprobador de firmas', 'Aprueba o rechaza solicitudes (no solicita)', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('role_fe_admin', 'SIGNATURE_ADMIN', 'Administrador de firma electrónica', 'Proveedores, circuitos, evidencias y simulación', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;

INSERT INTO "AccessRolePermission" ("roleId", "permissionId")
SELECT r.id, p.id FROM "AccessRole" r CROSS JOIN "AccessPermission" p
WHERE (r.code = 'DOCUMENT_ADMIN' AND p.code IN ('documents.view', 'documents.download', 'documents.manage', 'documents.annul', 'documents.delivery', 'documents.config', 'documents.simulate'))
   OR (r.code = 'DOCUMENT_QUERY' AND p.code IN ('documents.view', 'documents.download'))
   OR (r.code = 'DOCUMENT_AUDITOR' AND p.code IN ('documents.view', 'documents.audit'))
   OR (r.code = 'SIGNATURE_REQUESTER' AND p.code IN ('documents.view', 'signature.view', 'signature.request', 'signature.cancel'))
   OR (r.code = 'SIGNATURE_APPROVER' AND p.code IN ('documents.view', 'signature.view', 'signature.approve'))
   OR (r.code = 'SIGNATURE_ADMIN' AND p.code IN ('documents.view', 'signature.view', 'signature.config', 'signature.evidence', 'signature.simulate'))
   OR (r.code = 'SYSTEM_ADMIN' AND (p.code LIKE 'documents.%' OR p.code LIKE 'signature.%'))
ON CONFLICT DO NOTHING;
