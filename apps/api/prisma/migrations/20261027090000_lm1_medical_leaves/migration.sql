-- LM-1: Gestión y Control de Licencias Médicas — modelo de datos, documentos y auditoría.
-- Aditiva. No altera el módulo de Ausencias (Leave) ni la integración LIC existente.

-- Catálogo de tipos de licencia (configurable; las descripciones deben verificarse con SUSESO).
CREATE TABLE "MedicalLeaveType" (
    "code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "description" VARCHAR(500),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MedicalLeaveType_pkey" PRIMARY KEY ("code")
);
INSERT INTO "MedicalLeaveType" ("code", "name", "description", "updatedAt") VALUES
  ('TIPO_1', 'Enfermedad o accidente común', 'Tipo 1 del formulario de licencia médica (verificar con la normativa vigente)', CURRENT_TIMESTAMP),
  ('TIPO_2', 'Prórroga de medicina preventiva', 'Tipo 2 (verificar)', CURRENT_TIMESTAMP),
  ('TIPO_3', 'Licencia maternal pre y postnatal', 'Tipo 3 (verificar)', CURRENT_TIMESTAMP),
  ('TIPO_4', 'Enfermedad grave del niño menor de un año', 'Tipo 4 (verificar)', CURRENT_TIMESTAMP),
  ('TIPO_5', 'Accidente del trabajo o del trayecto', 'Tipo 5: Ley 16.744 (verificar)', CURRENT_TIMESTAMP),
  ('TIPO_6', 'Enfermedad profesional', 'Tipo 6: Ley 16.744 (verificar)', CURRENT_TIMESTAMP),
  ('TIPO_7', 'Patología del embarazo', 'Tipo 7 (verificar)', CURRENT_TIMESTAMP);

CREATE TABLE "MedicalLeave" (
    "id" TEXT NOT NULL,
    "legalEntityId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "contractId" TEXT,
    "laborRegimeId" TEXT,
    "leaveNumber" VARCHAR(30) NOT NULL,
    "leaveTypeCode" VARCHAR(20) NOT NULL,
    "modality" VARCHAR(12) NOT NULL,
    "issueDate" DATE NOT NULL,
    "startDate" DATE NOT NULL,
    "endDate" DATE NOT NULL,
    "days" INTEGER NOT NULL,
    "professionalName" VARCHAR(200),
    "professionalProfession" VARCHAR(120),
    "professionalIdentification" VARCHAR(30),
    "professionalRegistry" VARCHAR(60),
    "healthInstitutionId" TEXT,
    "processingInstitutionType" VARCHAR(20),
    "processingInstitutionName" VARCHAR(200),
    "payerType" VARCHAR(20),
    "payerName" VARCHAR(200),
    "adminStatus" VARCHAR(24) NOT NULL DEFAULT 'REGISTRADA',
    "financialStatus" VARCHAR(28) NOT NULL DEFAULT 'PENDIENTE_VALORIZACION',
    "resolutionNumber" VARCHAR(60),
    "resolutionDate" DATE,
    "resolutionNotes" VARCHAR(1000),
    "observations" VARCHAR(1000),
    "overlapResolution" VARCHAR(500),
    "annulledAt" TIMESTAMP(3),
    "annulledBy" VARCHAR(150),
    "annulReason" VARCHAR(500),
    "createdBy" VARCHAR(150),
    "updatedBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MedicalLeave_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MedicalLeave_dates_check" CHECK ("endDate" >= "startDate"),
    -- Días corridos inclusivos del reposo; la fecha de emisión no interviene.
    CONSTRAINT "MedicalLeave_days_check" CHECK ("days" = ("endDate" - "startDate" + 1)),
    CONSTRAINT "MedicalLeave_modality_check" CHECK ("modality" IN ('ELECTRONICA', 'PAPEL')),
    CONSTRAINT "MedicalLeave_admin_check" CHECK ("adminStatus" IN ('REGISTRADA','RECIBIDA','EN_REVISION','TRAMITADA','PENDIENTE_RESOLUCION','AUTORIZADA','REDUCIDA','RECHAZADA','EN_APELACION','ANULADA')),
    CONSTRAINT "MedicalLeave_financial_check" CHECK ("financialStatus" IN ('SIN_DERECHO','PENDIENTE_VALORIZACION','PROYECTADA','PENDIENTE_COBRO','PARCIALMENTE_RECUPERADA','TOTALMENTE_RECUPERADA','PAGADA_TRABAJADOR','OBSERVADA','INCOBRABLE')),
    CONSTRAINT "MedicalLeave_processing_check" CHECK ("processingInstitutionType" IS NULL OR "processingInstitutionType" IN ('COMPIN','ISAPRE','MUTUAL','CCAF','OTRA')),
    CONSTRAINT "MedicalLeave_payer_check" CHECK ("payerType" IS NULL OR "payerType" IN ('CCAF','ISAPRE','FONASA','COMPIN','MUTUAL','EMPLEADOR','OTRA')),
    CONSTRAINT "MedicalLeave_annul_check" CHECK (("adminStatus" = 'ANULADA') = ("annulledAt" IS NOT NULL))
);
-- Un número de licencia vigente (no anulada) es único.
CREATE UNIQUE INDEX "MedicalLeave_leaveNumber_active_key" ON "MedicalLeave"("leaveNumber") WHERE "annulledAt" IS NULL;
CREATE INDEX "MedicalLeave_employeeId_startDate_idx" ON "MedicalLeave"("employeeId", "startDate");
CREATE INDEX "MedicalLeave_legalEntityId_startDate_idx" ON "MedicalLeave"("legalEntityId", "startDate");
ALTER TABLE "MedicalLeave" ADD CONSTRAINT "MedicalLeave_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MedicalLeave" ADD CONSTRAINT "MedicalLeave_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MedicalLeave" ADD CONSTRAINT "MedicalLeave_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "Contract"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MedicalLeave" ADD CONSTRAINT "MedicalLeave_laborRegimeId_fkey" FOREIGN KEY ("laborRegimeId") REFERENCES "LaborRegime"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MedicalLeave" ADD CONSTRAINT "MedicalLeave_leaveTypeCode_fkey" FOREIGN KEY ("leaveTypeCode") REFERENCES "MedicalLeaveType"("code") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MedicalLeave" ADD CONSTRAINT "MedicalLeave_healthInstitutionId_fkey" FOREIGN KEY ("healthInstitutionId") REFERENCES "HealthInstitution"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- Sin eliminación física como operación ordinaria (anulación lógica).
CREATE FUNCTION medical_leave_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'MEDICAL_LEAVE_GUARD: las licencias médicas no se eliminan; se anulan';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER medical_leave_guard BEFORE DELETE ON "MedicalLeave" FOR EACH ROW EXECUTE FUNCTION medical_leave_guard();

-- Documentos de respaldo (almacenamiento privado; aquí solo metadatos).
CREATE TABLE "MedicalLeaveDocument" (
    "id" TEXT NOT NULL,
    "leaveId" TEXT NOT NULL,
    "documentType" VARCHAR(30) NOT NULL,
    "originalName" VARCHAR(255) NOT NULL,
    "mimeType" VARCHAR(60) NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "storageKey" VARCHAR(300) NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'ACTIVE',
    "replacedById" TEXT,
    "notes" VARCHAR(500),
    "uploadedBy" VARCHAR(150),
    "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MedicalLeaveDocument_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MedicalLeaveDocument_type_check" CHECK ("documentType" IN ('LICENCIA','RESOLUCION','COMPROBANTE_TRAMITACION','LIQUIDACION','COMPROBANTE_PAGO','OTRO')),
    CONSTRAINT "MedicalLeaveDocument_mime_check" CHECK ("mimeType" IN ('application/pdf','image/jpeg','image/png')),
    CONSTRAINT "MedicalLeaveDocument_size_check" CHECK ("sizeBytes" > 0 AND "sizeBytes" <= 10485760),
    CONSTRAINT "MedicalLeaveDocument_status_check" CHECK ("status" IN ('ACTIVE','REPLACED'))
);
CREATE UNIQUE INDEX "MedicalLeaveDocument_storageKey_key" ON "MedicalLeaveDocument"("storageKey");
CREATE INDEX "MedicalLeaveDocument_leaveId_idx" ON "MedicalLeaveDocument"("leaveId");
ALTER TABLE "MedicalLeaveDocument" ADD CONSTRAINT "MedicalLeaveDocument_leaveId_fkey" FOREIGN KEY ("leaveId") REFERENCES "MedicalLeave"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MedicalLeaveDocument" ADD CONSTRAINT "MedicalLeaveDocument_replacedById_fkey" FOREIGN KEY ("replacedById") REFERENCES "MedicalLeaveDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE FUNCTION medical_leave_document_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'MEDICAL_LEAVE_DOCUMENT_GUARD: los documentos se conservan (se reemplazan, no se eliminan)'; END IF;
  IF NEW."leaveId" IS DISTINCT FROM OLD."leaveId" OR NEW."sha256" IS DISTINCT FROM OLD."sha256" OR NEW."storageKey" IS DISTINCT FROM OLD."storageKey"
     OR NEW."sizeBytes" IS DISTINCT FROM OLD."sizeBytes" OR NEW."mimeType" IS DISTINCT FROM OLD."mimeType" OR NEW."documentType" IS DISTINCT FROM OLD."documentType" THEN
    RAISE EXCEPTION 'MEDICAL_LEAVE_DOCUMENT_GUARD: el contenido de un documento es inmutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER medical_leave_document_guard BEFORE UPDATE OR DELETE ON "MedicalLeaveDocument" FOR EACH ROW EXECUTE FUNCTION medical_leave_document_guard();

-- Auditoría append-only (creación, modificación, estados, anulación, documentos y accesos).
CREATE TABLE "MedicalLeaveAudit" (
    "id" TEXT NOT NULL,
    "leaveId" TEXT,
    "action" VARCHAR(30) NOT NULL,
    "detail" JSONB,
    "documentId" TEXT,
    "performedBy" VARCHAR(150),
    "performedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MedicalLeaveAudit_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "MedicalLeaveAudit_leaveId_performedAt_idx" ON "MedicalLeaveAudit"("leaveId", "performedAt");
ALTER TABLE "MedicalLeaveAudit" ADD CONSTRAINT "MedicalLeaveAudit_leaveId_fkey" FOREIGN KEY ("leaveId") REFERENCES "MedicalLeave"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE FUNCTION medical_leave_audit_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'MEDICAL_LEAVE_AUDIT_GUARD: la auditoría de licencias médicas es append-only';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER medical_leave_audit_guard BEFORE UPDATE OR DELETE ON "MedicalLeaveAudit" FOR EACH ROW EXECUTE FUNCTION medical_leave_audit_guard();

-- Segregación opcional por empresa: sin filas, el usuario conserva el acceso actual.
CREATE TABLE "UserLegalEntityScope" (
    "userId" TEXT NOT NULL,
    "legalEntityId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "UserLegalEntityScope_pkey" PRIMARY KEY ("userId", "legalEntityId")
);
ALTER TABLE "UserLegalEntityScope" ADD CONSTRAINT "UserLegalEntityScope_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UserLegalEntityScope" ADD CONSTRAINT "UserLegalEntityScope_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Permisos y perfiles del módulo.
INSERT INTO "AccessPermission" (id, code, name, module, description, "createdAt") VALUES
('perm_ml_view','medical_leaves.view','Consultar licencias médicas','MEDICAL_LEAVES','Consulta de licencias (sin documentos clínicos)',CURRENT_TIMESTAMP),
('perm_ml_manage','medical_leaves.manage','Registrar y modificar licencias médicas','MEDICAL_LEAVES','Crear y modificar licencias',CURRENT_TIMESTAMP),
('perm_ml_annul','medical_leaves.annul','Anular licencias médicas','MEDICAL_LEAVES','Anulación lógica con motivo',CURRENT_TIMESTAMP),
('perm_ml_docs_view','medical_leaves.documents.view','Ver documentos de licencias','MEDICAL_LEAVES','Visualizar y descargar respaldos (datos sensibles)',CURRENT_TIMESTAMP),
('perm_ml_docs_manage','medical_leaves.documents.manage','Gestionar documentos de licencias','MEDICAL_LEAVES','Incorporar y reemplazar respaldos',CURRENT_TIMESTAMP),
('perm_ml_workflow','medical_leaves.workflow','Tramitar licencias médicas','MEDICAL_LEAVES','Cambios de estado administrativo',CURRENT_TIMESTAMP),
('perm_ml_finance','medical_leaves.finance','Gestión económica de licencias','MEDICAL_LEAVES','Valorización, recuperaciones y conciliación',CURRENT_TIMESTAMP),
('perm_ml_export','medical_leaves.export','Exportar licencias médicas','MEDICAL_LEAVES','Reportes y exportaciones',CURRENT_TIMESTAMP),
('perm_ml_policies','medical_leaves.policies','Administrar políticas de licencias','MEDICAL_LEAVES','Políticas por empresa y régimen, reglas y parámetros',CURRENT_TIMESTAMP),
('perm_ml_audit','medical_leaves.audit','Auditar licencias médicas','MEDICAL_LEAVES','Consultar la auditoría del módulo',CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;
INSERT INTO "AccessRole" (id, code, name, description, "isActive", "createdAt", "updatedAt") VALUES
('role_ml_operator','MEDICAL_LEAVE_OPERATOR','Operador de licencias médicas','Registra, documenta y tramita licencias',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
('role_ml_finance','MEDICAL_LEAVE_FINANCE','Encargado financiero de recuperaciones','Valorización, recuperaciones y conciliación',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
('role_ml_auditor','MEDICAL_LEAVE_AUDITOR','Auditor de licencias médicas','Consulta y auditoría (solo lectura)',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
('role_ml_query','MEDICAL_LEAVE_QUERY','Consulta autorizada de licencias','Consulta sin documentos clínicos',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;
INSERT INTO "AccessRolePermission" ("roleId","permissionId")
SELECT r.id,p.id FROM "AccessRole" r CROSS JOIN "AccessPermission" p
WHERE (r.code='MEDICAL_LEAVE_OPERATOR' AND p.code IN ('medical_leaves.view','medical_leaves.manage','medical_leaves.annul','medical_leaves.documents.view','medical_leaves.documents.manage','medical_leaves.workflow','medical_leaves.export'))
   OR (r.code='MEDICAL_LEAVE_FINANCE' AND p.code IN ('medical_leaves.view','medical_leaves.finance','medical_leaves.export','medical_leaves.documents.view'))
   OR (r.code='MEDICAL_LEAVE_AUDITOR' AND p.code IN ('medical_leaves.view','medical_leaves.audit','medical_leaves.export','medical_leaves.documents.view'))
   OR (r.code='MEDICAL_LEAVE_QUERY' AND p.code IN ('medical_leaves.view'))
   OR (r.code='PAYROLL_OPERATOR' AND p.code IN ('medical_leaves.view'))
   OR (r.code='SYSTEM_ADMIN' AND p.module='MEDICAL_LEAVES')
ON CONFLICT DO NOTHING;
