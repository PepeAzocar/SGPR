-- PREV-01: archivo de cotizaciones para PREVIRED (formato estándar de 105 campos, versión 101 de noviembre 2026).
-- Migración ADITIVA: tablas de emisiones y eventos (inalterables), permisos y roles sin asignar. No modifica nóminas,
-- liquidaciones, cálculos ni históricos. GPR no se conecta con Previred: la carga, declaración y pago los registra una persona.

CREATE TABLE "prev_emision" (
  "id" TEXT PRIMARY KEY, "number" SERIAL UNIQUE,
  "legalEntityId" TEXT NOT NULL REFERENCES "LegalEntity"("id") ON DELETE RESTRICT,
  "year" INTEGER NOT NULL, "month" INTEGER NOT NULL CHECK ("month" BETWEEN 1 AND 12),
  "formatId" VARCHAR(40) NOT NULL, "layout" VARCHAR(8) NOT NULL CHECK ("layout" IN ('FIJO','VARIABLE')),
  "status" VARCHAR(10) NOT NULL CHECK ("status" IN ('GENERADO','BLOQUEADO')),
  "workerCount" INTEGER NOT NULL, "lineCount" INTEGER NOT NULL, "totals" JSONB NOT NULL, "gprTotals" JSONB NOT NULL, "issues" JSONB NOT NULL,
  "fileName" VARCHAR(120), "fileKey" VARCHAR(300), "sha256" CHAR(64) NOT NULL,
  "rectifies" TEXT REFERENCES "prev_emision"("id") ON DELETE RESTRICT, "rectificationReason" VARCHAR(1000),
  "createdBy" VARCHAR(150) NOT NULL, "createdByUserId" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "authorizedBy" VARCHAR(150), "authorizedByUserId" TEXT, "authorizedAt" TIMESTAMP(3), "authorizationNotes" VARCHAR(1000),
  CONSTRAINT "prev_emision_archivo" CHECK ("status" = 'BLOQUEADO' OR ("fileKey" IS NOT NULL AND "fileName" IS NOT NULL)),
  CONSTRAINT "prev_emision_autoriza_otro" CHECK ("authorizedByUserId" IS NULL OR ("status" = 'GENERADO' AND "authorizedByUserId" <> "createdByUserId")));
CREATE INDEX "prev_emision_periodo_idx" ON "prev_emision"("legalEntityId","year","month");

CREATE TABLE "prev_evento" (
  "id" TEXT PRIMARY KEY, "emissionId" TEXT NOT NULL REFERENCES "prev_emision"("id") ON DELETE RESTRICT,
  "status" VARCHAR(12) NOT NULL CHECK ("status" IN ('CARGADO','ACEPTADO','OBSERVADO','RECHAZADO','DECLARADO','PAGADO','RECTIFICADO')),
  "occurredOn" DATE NOT NULL, "folio" VARCHAR(100), "notes" VARCHAR(2000) NOT NULL, "amounts" JSONB,
  "evidenceKey" VARCHAR(300) NOT NULL, "evidenceName" VARCHAR(255) NOT NULL, "evidenceSha256" CHAR(64) NOT NULL,
  "registeredBy" VARCHAR(150) NOT NULL, "registeredByUserId" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX "prev_evento_emissionId_idx" ON "prev_evento"("emissionId");

-- Inalterables: la emisión solo admite registrar UNA vez su autorización; los eventos nunca cambian.
CREATE FUNCTION prev_emision_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'PREV_GUARD: las emisiones Previred no se eliminan'; END IF;
  IF OLD."authorizedAt" IS NOT NULL THEN RAISE EXCEPTION 'PREV_GUARD: una emisión autorizada no se modifica'; END IF;
  IF (to_jsonb(NEW) - ARRAY['authorizedBy','authorizedByUserId','authorizedAt','authorizationNotes']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['authorizedBy','authorizedByUserId','authorizedAt','authorizationNotes'])
    THEN RAISE EXCEPTION 'PREV_GUARD: el contenido de una emisión Previred no se modifica'; END IF;
  RETURN NEW; END $$;
CREATE TRIGGER prev_emision_guard BEFORE UPDATE OR DELETE ON "prev_emision" FOR EACH ROW EXECUTE FUNCTION prev_emision_guard();
CREATE TRIGGER prev_evento_inmutable BEFORE UPDATE OR DELETE ON "prev_evento" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();

INSERT INTO "AccessPermission" (id, code, name, module, description, "createdAt") VALUES
('perm_prev_view','payroll.previred.view','Consultar la nómina previsional (Previred)','PAYROLL','Totales y cuadratura por institución, sin datos individuales',CURRENT_TIMESTAMP),
('perm_prev_export','payroll.previred.export','Validar y generar el archivo Previred','PAYROLL','Nómina previsional por colaborador, validación previa y generación del archivo',CURRENT_TIMESTAMP),
('perm_prev_authorize','payroll.previred.authorize','Autorizar la descarga del archivo Previred','PAYROLL','Control: una persona distinta de quien generó el archivo',CURRENT_TIMESTAMP),
('perm_prev_register','payroll.previred.register','Registrar carga, declaración y pago en Previred','PAYROLL','Resultado posterior con comprobante y montos de planilla',CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;
INSERT INTO "AccessRole" (id, code, name, description, "isActive", "createdAt", "updatedAt") VALUES
('role_prev_operator','PREVIRED_OPERATOR','Operador Previred','Valida y genera el archivo, registra carga, declaración y pago',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
('role_prev_authorizer','PREVIRED_AUTHORIZER','Autorizador Previred','Autoriza la descarga del archivo generado por otra persona',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;
INSERT INTO "AccessRolePermission" ("roleId","permissionId")
SELECT r.role, p.id FROM (VALUES
  ('role_prev_operator','payroll.previred.view'),('role_prev_operator','payroll.previred.export'),('role_prev_operator','payroll.previred.register'),
  ('role_prev_authorizer','payroll.previred.view'),('role_prev_authorizer','payroll.previred.authorize')
) AS r(role, code) JOIN "AccessPermission" p ON p.code = r.code ON CONFLICT DO NOTHING;
INSERT INTO "seg_rol_incompatible" ("id","roleAId","roleBId","reason","active","createdBy","createdAt") VALUES
('inc_prev01_01','role_prev_operator','role_prev_authorizer','Quien genera el archivo Previred no autoriza su descarga',true,'migracion',CURRENT_TIMESTAMP),
('inc_prev01_02','role_system_admin','role_prev_authorizer','Quien administra la seguridad no autoriza archivos Previred',true,'migracion',CURRENT_TIMESTAMP)
ON CONFLICT DO NOTHING;
