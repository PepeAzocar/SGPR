-- LRE-02: roles y circuito de aprobación del mapeo LRE, prestación de servicios por establecimiento o colaborador,
-- rectificación controlada y roles de aprobación de la propuesta del 10-11-2026 (retenciones, desvinculaciones y
-- pagos extraordinarios). Migración ADITIVA: no asigna roles a personas, no aprueba el mapeo y no modifica
-- nóminas, liquidaciones, emisiones ni históricos.

-- 1. Preparación y aprobación identificadas por RUN.
ALTER TABLE "lre_mapeo"
  ADD COLUMN "preparedBy" VARCHAR(150), ADD COLUMN "preparedByUserId" TEXT, ADD COLUMN "preparedByRut" VARCHAR(12),
  ADD COLUMN "preparedAt" TIMESTAMP(3), ADD COLUMN "approvedByRut" VARCHAR(12);
-- Una aprobación nueva exige preparación previa y una persona distinta (cuenta y RUN) de quien la preparó.
-- (Al aplicar esta migración no existe ningún mapeo aprobado: la regla vale para todos.)
ALTER TABLE "lre_mapeo" ADD CONSTRAINT "lre_mapeo_preparado_distinto" CHECK (
  "approvedAt" IS NULL OR (
    "preparedAt" IS NOT NULL AND "approvedByUserId" IS DISTINCT FROM "preparedByUserId"
    AND ("approvedByRut" IS NULL OR "preparedByRut" IS NULL OR "approvedByRut" <> "preparedByRut")));

CREATE TABLE "lre_mapeo_evento" (
  "id" TEXT PRIMARY KEY, "mappingId" TEXT NOT NULL REFERENCES "lre_mapeo"("id") ON DELETE RESTRICT,
  "event" VARCHAR(12) NOT NULL CHECK ("event" IN ('CREADO','EDITADO','PRESENTADO','OBSERVADO','DEVUELTO','APROBADO','RETIRADO')),
  "notes" VARCHAR(2000), "sha256" CHAR(64) NOT NULL,
  "userEmail" VARCHAR(150) NOT NULL, "userId" TEXT NOT NULL, "userRut" VARCHAR(12),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX "lre_mapeo_evento_mappingId_createdAt_idx" ON "lre_mapeo_evento"("mappingId","createdAt");
CREATE TRIGGER lre_mapeo_evento_inmutable BEFORE UPDATE OR DELETE ON "lre_mapeo_evento" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();
-- Antecedente de los mapeos existentes (sin inventar autores: se registra quien los creó).
INSERT INTO "lre_mapeo_evento" ("id","mappingId","event","notes","sha256","userEmail","userId")
SELECT 'lre-ev-ini-' || m."id", m."id", 'CREADO', 'Registro histórico (LRE-02): mapeo existente antes de la bitácora', m."sha256", m."createdBy", m."createdByUserId" FROM "lre_mapeo" m;

-- 2. Región y comuna de prestación de servicios (Tabla N°3 y N°4 DT) por establecimiento o colaborador.
CREATE TABLE "lre_prestacion" (
  "id" TEXT PRIMARY KEY, "legalEntityId" TEXT NOT NULL REFERENCES "LegalEntity"("id") ON DELETE RESTRICT,
  "scope" VARCHAR(16) NOT NULL CHECK ("scope" IN ('ESTABLECIMIENTO','COLABORADOR')),
  "establishmentId" TEXT REFERENCES "PositionCatalogItem"("id") ON DELETE RESTRICT,
  "employeeId" TEXT REFERENCES "Employee"("id") ON DELETE RESTRICT,
  "regionCode" INTEGER NOT NULL, "communeCode" INTEGER NOT NULL, "validFrom" DATE NOT NULL, "basis" VARCHAR(1000) NOT NULL,
  "createdBy" VARCHAR(150) NOT NULL, "createdByUserId" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "lre_prestacion_destino" CHECK (("scope" = 'ESTABLECIMIENTO' AND "establishmentId" IS NOT NULL AND "employeeId" IS NULL) OR ("scope" = 'COLABORADOR' AND "employeeId" IS NOT NULL AND "establishmentId" IS NULL)));
CREATE INDEX "lre_prestacion_legalEntityId_scope_idx" ON "lre_prestacion"("legalEntityId","scope");
CREATE TRIGGER lre_prestacion_inmutable BEFORE UPDATE OR DELETE ON "lre_prestacion" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();

-- 3. Rectificación controlada: motivo obligatorio (lo exige el servicio cuando la anterior ya fue presentada).
ALTER TABLE "lre_emision" ADD COLUMN "rectificationReason" VARCHAR(1000);

-- 4. Permiso de revisión del mapeo (control: el ADMIN legado no lo hereda).
INSERT INTO "AccessPermission" (id, code, name, module, description, "createdAt") VALUES
('perm_lre_review','payroll.books.review','Revisar el mapeo LRE','PAYROLL','Registrar observaciones y devolver el mapeo presentado, sin aprobarlo',CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;

-- 5. Roles (sin personas asignadas: la asignación es un acto aparte, autorizado y verificado).
INSERT INTO "AccessRole" (id, code, name, description, "isActive", "createdAt", "updatedAt") VALUES
('role_lre_admin','LRE_ADMIN','Administrador del LRE','Prepara el mapeo y la ficha del empleador, emite y exporta el LRE y registra la respuesta de Mi DT',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
('role_lre_reviewer','LRE_REVIEWER','Revisor del mapeo LRE','Revisa el mapeo presentado: observa o devuelve, sin aprobar',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
('role_lre_approver','LRE_APPROVER','Aprobador del mapeo LRE','Aprueba el mapeo presentado por otra persona',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
('role_rj_verifier','JUDICIAL_VERIFIER','Verificador de retenciones judiciales (N1)','Verifica el respaldo judicial de la retención',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
('role_rj_approver','JUDICIAL_APPROVER','Aprobador de retenciones judiciales (N2)','Aprueba la retención verificada por otra persona',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
('role_legal_reviewer','LEGAL_REVIEWER','Revisor jurídico','Resuelve revisiones jurídicas de retenciones y valida la matriz normativa de finiquitos',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
('role_fin_l1','SEPARATION_APPROVER_L1','Aprobador de desvinculación N1','Primer nivel de aprobación de desvinculaciones',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
('role_fin_l2','SEPARATION_APPROVER_L2','Aprobador de desvinculación N2','Segundo nivel de aprobación de desvinculaciones',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
('role_extra_reviewer','EXTRA_PAYMENT_REVIEWER','Revisor de pagos extraordinarios (N1)','Revisa e imputa pagos extraordinarios',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
('role_extra_approver','EXTRA_PAYMENT_APPROVER','Aprobador de pagos extraordinarios (N2)','Aprueba pagos extraordinarios revisados por otra persona',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;

INSERT INTO "AccessRolePermission" ("roleId","permissionId")
SELECT r.role, p.id FROM (VALUES
  ('role_lre_admin','payroll.books.view'),('role_lre_admin','payroll.books.detail'),('role_lre_admin','payroll.books.config'),('role_lre_admin','payroll.books.export'),
  ('role_lre_reviewer','payroll.books.view'),('role_lre_reviewer','payroll.books.detail'),('role_lre_reviewer','payroll.books.review'),
  ('role_lre_approver','payroll.books.view'),('role_lre_approver','payroll.books.detail'),('role_lre_approver','payroll.books.approve'),
  ('role_rj_verifier','judicial.view'),('role_rj_verifier','judicial.verify'),
  ('role_rj_approver','judicial.view'),('role_rj_approver','judicial.approve'),('role_rj_approver','judicial.sensitive'),
  ('role_legal_reviewer','judicial.view'),('role_legal_reviewer','judicial.legal.review'),('role_legal_reviewer','finiquito.view'),('role_legal_reviewer','finiquito.legal.validate'),
  ('role_fin_l1','finiquito.view'),('role_fin_l1','finiquito.approve.l1'),
  ('role_fin_l2','finiquito.view'),('role_fin_l2','finiquito.approve.l2'),
  ('role_extra_reviewer','payroll.extra.review'),('role_extra_reviewer','payroll.extra.impute'),
  ('role_extra_approver','payroll.extra.approve')
) AS r(role, code) JOIN "AccessPermission" p ON p.code = r.code
ON CONFLICT DO NOTHING;

-- 6. Incompatibilidades (una misma persona no ocupa ambos roles).
INSERT INTO "seg_rol_incompatible" ("id","roleAId","roleBId","reason","active","createdBy","createdAt") VALUES
('inc_lre02_01','role_lre_admin','role_lre_approver','Quien prepara el mapeo LRE no lo aprueba',true,'migracion',CURRENT_TIMESTAMP),
('inc_lre02_02','role_lre_reviewer','role_lre_approver','Revisión y aprobación del mapeo LRE: personas distintas',true,'migracion',CURRENT_TIMESTAMP),
('inc_lre02_03','role_system_admin','role_lre_approver','Quien administra la seguridad no aprueba el mapeo LRE',true,'migracion',CURRENT_TIMESTAMP),
('inc_lre02_04','role_rj_verifier','role_rj_approver','Los dos niveles de retenciones judiciales deben ser personas distintas',true,'migracion',CURRENT_TIMESTAMP),
('inc_lre02_05','role_fin_l1','role_fin_l2','Los dos niveles de desvinculación deben ser personas distintas',true,'migracion',CURRENT_TIMESTAMP),
('inc_lre02_06','role_extra_reviewer','role_extra_approver','Los dos niveles de pagos extraordinarios deben ser personas distintas',true,'migracion',CURRENT_TIMESTAMP),
('inc_lre02_07','role_system_admin','role_rj_approver','Quien administra la seguridad no aprueba retenciones',true,'migracion',CURRENT_TIMESTAMP),
('inc_lre02_08','role_system_admin','role_fin_l2','Quien administra la seguridad no aprueba desvinculaciones',true,'migracion',CURRENT_TIMESTAMP),
('inc_lre02_09','role_system_admin','role_extra_approver','Quien administra la seguridad no aprueba pagos extraordinarios',true,'migracion',CURRENT_TIMESTAMP),
('inc_lre02_10','role_payroll_operator','role_extra_approver','Quien opera la nómina no aprueba pagos extraordinarios',true,'migracion',CURRENT_TIMESTAMP),
('inc_lre02_11','role_payroll_operator','role_fin_l2','Quien opera la nómina no aprueba desvinculaciones',true,'migracion',CURRENT_TIMESTAMP)
ON CONFLICT DO NOTHING;
