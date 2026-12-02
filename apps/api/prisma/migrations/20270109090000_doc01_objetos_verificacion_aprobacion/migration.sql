-- DOC-01: infraestructura documental transversal de GPR.
--  1) Objetos documentales (gd_objeto): Gestión Documental deja de depender del expediente del colaborador. Cada
--     documento pertenece a un objeto institucional (COLABORADOR, POSICION, CARGO, EMPRESA, UNIDAD u OTRO) con
--     integridad referencial real (una llave foránea por tipo) y pertenencia empresarial validada por disparador.
--     Los documentos de colaboradores existentes se asocian a su objeto COLABORADOR sin cambiar nada más.
--  2) Firma Electrónica: la solicitud referencia el objeto documental; el colaborador pasa a ser opcional. Se conserva
--     la identidad histórica del solicitante y de cada firmante.
--  3) Verificación documental (doc_verificacion + doc_emision): código estable por versión documental, huella del
--     contenido versionado y huella de cada archivo emitido; registros inmutables.
--  4) Aprobación de versiones de posiciones: estado de aprobación independiente (las versiones existentes quedan
--     «NO_SOMETIDA»; no se crean aprobaciones), eventos inmutables, permisos explícitos y roles incompatibles.
SET LOCAL timezone = 'UTC';

-- ── 1. Objetos documentales ─────────────────────────────────────────────────────────────────────
CREATE TABLE gd_objeto (
  id TEXT PRIMARY KEY,
  "subjectType" VARCHAR(20) NOT NULL,
  "legalEntityId" TEXT REFERENCES "LegalEntity"(id) ON DELETE RESTRICT,
  "employeeId" TEXT REFERENCES "Employee"(id) ON DELETE RESTRICT,
  "positionId" TEXT REFERENCES "Position"(id) ON DELETE RESTRICT,
  "cargoId" TEXT REFERENCES "Cargo"(id) ON DELETE RESTRICT,
  "departmentId" TEXT REFERENCES "Department"(id) ON DELETE RESTRICT,
  "otherTable" VARCHAR(60),
  "otherId" TEXT,
  label VARCHAR(250),
  "createdBy" VARCHAR(150),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT gd_objeto_tipo CHECK ("subjectType" IN ('COLABORADOR', 'POSICION', 'CARGO', 'EMPRESA', 'UNIDAD', 'OTRO')),
  CONSTRAINT gd_objeto_referencia CHECK (
    ("subjectType" = 'COLABORADOR' AND "employeeId" IS NOT NULL AND num_nonnulls("positionId", "cargoId", "departmentId", "otherId") = 0)
    OR ("subjectType" = 'POSICION' AND "positionId" IS NOT NULL AND "legalEntityId" IS NOT NULL AND num_nonnulls("employeeId", "cargoId", "departmentId", "otherId") = 0)
    OR ("subjectType" = 'CARGO' AND "cargoId" IS NOT NULL AND "legalEntityId" IS NOT NULL AND num_nonnulls("employeeId", "positionId", "departmentId", "otherId") = 0)
    OR ("subjectType" = 'UNIDAD' AND "departmentId" IS NOT NULL AND "legalEntityId" IS NOT NULL AND num_nonnulls("employeeId", "positionId", "cargoId", "otherId") = 0)
    OR ("subjectType" = 'EMPRESA' AND "legalEntityId" IS NOT NULL AND num_nonnulls("employeeId", "positionId", "cargoId", "departmentId", "otherId") = 0)
    OR ("subjectType" = 'OTRO' AND "legalEntityId" IS NOT NULL AND "otherTable" IS NOT NULL AND "otherId" IS NOT NULL AND num_nonnulls("employeeId", "positionId", "cargoId", "departmentId") = 0))
);
CREATE UNIQUE INDEX gd_objeto_unico ON gd_objeto ("subjectType", coalesce("legalEntityId", ''), coalesce("employeeId", "positionId", "cargoId", "departmentId", "otherTable" || ':' || "otherId", ''));
CREATE INDEX gd_objeto_empresa ON gd_objeto ("legalEntityId", "subjectType");
COMMENT ON TABLE gd_objeto IS 'DOC-01: objeto institucional al que pertenecen los documentos (Gestión Documental transversal)';

-- Pertenencia empresarial: el objeto debe existir y pertenecer a la empresa indicada.
CREATE FUNCTION gd_objeto_pertenencia() RETURNS trigger LANGUAGE plpgsql AS $f$
DECLARE le TEXT;
BEGIN
  IF NEW."subjectType" = 'POSICION' THEN
    SELECT "legalEntityId" INTO le FROM "Position" WHERE id = NEW."positionId";
    IF le IS DISTINCT FROM NEW."legalEntityId" THEN RAISE EXCEPTION 'DOC-01: la posición no pertenece a la empresa del objeto documental'; END IF;
  ELSIF NEW."subjectType" = 'UNIDAD' THEN
    SELECT "legalEntityId" INTO le FROM "Department" WHERE id = NEW."departmentId";
    IF le IS NOT NULL AND le <> NEW."legalEntityId" THEN RAISE EXCEPTION 'DOC-01: la unidad no pertenece a la empresa del objeto documental'; END IF;
  END IF;
  IF TG_OP = 'UPDATE' THEN RAISE EXCEPTION 'DOC-01: un objeto documental no se modifica'; END IF;
  RETURN NEW;
END $f$;
CREATE TRIGGER gd_objeto_pertenencia BEFORE INSERT OR UPDATE ON gd_objeto FOR EACH ROW EXECUTE FUNCTION gd_objeto_pertenencia();

INSERT INTO gd_objeto (id, "subjectType", "employeeId", label, "createdBy")
SELECT 'gdo_' || md5('COLABORADOR' || e.id), 'COLABORADOR', e.id, left(concat_ws(' ', e."firstName", e."lastName", e."secondLastName"), 250), 'DOC-01 migración'
FROM "Employee" e WHERE EXISTS (SELECT 1 FROM gd_documento d WHERE d."employeeId" = e.id);

ALTER TABLE gd_documento ADD COLUMN "subjectId" TEXT REFERENCES gd_objeto(id) ON DELETE RESTRICT;
-- El disparador de control de gd_documento exige motivo para modificar: la asociación inicial es parte de la migración.
SELECT set_config('gpr.gd_motivo', 'DOC-01: asociación del documento a su objeto documental (colaborador)', false), set_config('gpr.gd_usuario', 'DOC-01 migración', false);
UPDATE gd_documento d SET "subjectId" = 'gdo_' || md5('COLABORADOR' || d."employeeId");
SELECT set_config('gpr.gd_motivo', '', false), set_config('gpr.gd_usuario', '', false);
ALTER TABLE gd_documento ALTER COLUMN "subjectId" SET NOT NULL, ALTER COLUMN "employeeId" DROP NOT NULL, ALTER COLUMN "fileId" DROP NOT NULL;
CREATE INDEX gd_documento_objeto ON gd_documento ("subjectId");

-- Coherencia documento ↔ objeto: un documento de colaborador vive en su expediente; uno institucional no tiene
-- colaborador ni expediente y su empresa es la del objeto.
CREATE FUNCTION gd_documento_objeto() RETURNS trigger LANGUAGE plpgsql AS $f$
DECLARE o gd_objeto;
BEGIN
  SELECT * INTO o FROM gd_objeto WHERE id = NEW."subjectId";
  IF o.id IS NULL THEN RAISE EXCEPTION 'DOC-01: objeto documental inexistente'; END IF;
  IF o."subjectType" = 'COLABORADOR' THEN
    IF NEW."employeeId" IS DISTINCT FROM o."employeeId" OR NEW."fileId" IS NULL THEN RAISE EXCEPTION 'DOC-01: el documento de colaborador debe pertenecer a su expediente'; END IF;
  ELSE
    IF NEW."employeeId" IS NOT NULL OR NEW."fileId" IS NOT NULL THEN RAISE EXCEPTION 'DOC-01: un documento institucional no pertenece a un expediente de colaborador'; END IF;
    IF NEW."legalEntityId" IS DISTINCT FROM o."legalEntityId" THEN RAISE EXCEPTION 'DOC-01: la empresa del documento no coincide con la del objeto documental'; END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW."subjectId" IS DISTINCT FROM OLD."subjectId" THEN RAISE EXCEPTION 'DOC-01: un documento no cambia de objeto documental'; END IF;
  RETURN NEW;
END $f$;
CREATE TRIGGER gd_documento_objeto BEFORE INSERT OR UPDATE ON gd_documento FOR EACH ROW EXECUTE FUNCTION gd_documento_objeto();

-- ── 2. Firma Electrónica sobre objetos documentales ─────────────────────────────────────────────
ALTER TABLE fe_solicitud ADD COLUMN "subjectId" TEXT REFERENCES gd_objeto(id) ON DELETE RESTRICT, ADD COLUMN "requestedByIdentity" JSONB;
UPDATE fe_solicitud s SET "subjectId" = d."subjectId" FROM gd_documento d WHERE d.id = s."documentId";
ALTER TABLE fe_solicitud ALTER COLUMN "subjectId" SET NOT NULL, ALTER COLUMN "employeeId" DROP NOT NULL;
ALTER TABLE fe_firmante ADD COLUMN "userId" TEXT, ADD COLUMN identity JSONB;

-- Categoría documental y circuito de firma de la Ficha de Posición (configuración transversal; firma opcional).
INSERT INTO gd_categoria (id, code, name, description, "documentKind", "legalEntityId", "isOfficial", "signaturePolicy", "deliveryRequired", "allowUpload", sensitive, active, "createdBy", "createdAt", "updatedAt")
VALUES ('gdcat_ficha_posicion', 'FICHA_POSICION', 'Ficha de Posición Organizacional', 'Ficha oficial de una versión APROBADA de una posición organizacional', 'FICHA_POSICION', NULL, TRUE, 'OPCIONAL', FALSE, FALSE, TRUE, TRUE, 'DOC-01', now(), now())
ON CONFLICT DO NOTHING;
INSERT INTO fe_circuito (id, code, name, "legalEntityId", "laborRegimeId", "categoryId", "documentKind", mode, "requiresApproval", "signatureOptional", "expiresInDays", active, "createdBy", "createdAt", "updatedAt")
VALUES ('fec_ficha_posicion', 'FICHA-POSICION', 'Firma de la Ficha de Posición Organizacional', NULL, NULL, 'gdcat_ficha_posicion', 'FICHA_POSICION', 'SECUENCIAL', TRUE, TRUE, 15, TRUE, 'DOC-01', now(), now())
ON CONFLICT DO NOTHING;
INSERT INTO fe_circuito_paso (id, "circuitId", "stepOrder", role, action, required)
VALUES ('fecp_ficha_posicion_1', 'fec_ficha_posicion', 1, 'REPRESENTANTE_LEGAL', 'FIRMAR', TRUE)
ON CONFLICT DO NOTHING;

-- ── 3. Verificación documental ─────────────────────────────────────────────────────────────────
CREATE TABLE doc_verificacion (
  id TEXT PRIMARY KEY,
  code VARCHAR(24) NOT NULL UNIQUE,
  "documentType" VARCHAR(40) NOT NULL,
  "legalEntityId" TEXT NOT NULL REFERENCES "LegalEntity"(id) ON DELETE RESTRICT,
  "subjectId" TEXT NOT NULL REFERENCES gd_objeto(id) ON DELETE RESTRICT,
  "sourceTable" VARCHAR(60) NOT NULL,
  "sourceId" TEXT NOT NULL,
  "sourceVersion" INTEGER,
  "subjectCode" VARCHAR(80),
  "contentSha256" CHAR(64) NOT NULL,
  "canonVersion" SMALLINT NOT NULL DEFAULT 1,
  "registeredAt" TIMESTAMPTZ(3),
  "registeredBy" VARCHAR(150),
  "registeredByIdentity" JSONB,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  UNIQUE ("documentType", "sourceTable", "sourceId")
);
COMMENT ON TABLE doc_verificacion IS 'DOC-01: identidad estable (código) e integridad del contenido de una versión documental';
CREATE TABLE doc_emision (
  id TEXT PRIMARY KEY,
  "verificationId" TEXT NOT NULL REFERENCES doc_verificacion(id) ON DELETE RESTRICT,
  "fileSha256" CHAR(64) NOT NULL,
  "sizeBytes" INTEGER,
  channel VARCHAR(20) NOT NULL,
  "approvalStatus" VARCHAR(25),
  "signatureStatus" VARCHAR(25),
  watermark VARCHAR(40),
  "issuedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "issuedBy" VARCHAR(150),
  "issuedByIdentity" JSONB,
  "gdDocumentId" TEXT,
  "gdVersionId" TEXT,
  CONSTRAINT doc_emision_canal CHECK (channel IN ('DESCARGA', 'GESTION_DOCUMENTAL', 'FIRMA'))
);
CREATE INDEX doc_emision_archivo ON doc_emision ("fileSha256");
CREATE INDEX doc_emision_verificacion ON doc_emision ("verificationId");
COMMENT ON TABLE doc_emision IS 'DOC-01: cada archivo emitido (huella SHA-256 del PDF específico), independiente del contenido versionado';
CREATE TABLE doc_verificacion_consulta (
  id BIGSERIAL PRIMARY KEY,
  "verificationId" TEXT,
  public BOOLEAN NOT NULL,
  found BOOLEAN NOT NULL,
  "fileChecked" BOOLEAN NOT NULL DEFAULT FALSE,
  "fileMatched" BOOLEAN,
  "clientHash" CHAR(16),
  "userEmail" VARCHAR(150),
  "occurredAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE INDEX doc_verificacion_consulta_cliente ON doc_verificacion_consulta ("clientHash", "occurredAt");
CREATE FUNCTION doc_inmutable() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF TG_TABLE_NAME = 'doc_verificacion' AND TG_OP = 'UPDATE'
     AND NEW.code = OLD.code AND NEW."contentSha256" = OLD."contentSha256" AND NEW."sourceId" = OLD."sourceId" AND NEW."documentType" = OLD."documentType"
     AND NEW."legalEntityId" = OLD."legalEntityId" AND NEW."subjectId" = OLD."subjectId" THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'DOC-01: los registros de verificación y emisión documental no se modifican ni eliminan';
END $f$;
CREATE TRIGGER doc_verificacion_inmutable BEFORE UPDATE OR DELETE ON doc_verificacion FOR EACH ROW EXECUTE FUNCTION doc_inmutable();
CREATE TRIGGER doc_emision_inmutable BEFORE UPDATE OR DELETE ON doc_emision FOR EACH ROW EXECUTE FUNCTION doc_inmutable();
CREATE TRIGGER doc_verificacion_consulta_inmutable BEFORE UPDATE OR DELETE ON doc_verificacion_consulta FOR EACH ROW EXECUTE FUNCTION doc_inmutable();

-- ── 4. Aprobación de versiones de posiciones ───────────────────────────────────────────────────
ALTER TABLE "PositionVersion"
  ADD COLUMN "approvalStatus" VARCHAR(25) NOT NULL DEFAULT 'NO_SOMETIDA',
  ADD COLUMN "performedByIdentity" JSONB,
  ADD COLUMN "submittedBy" VARCHAR(150), ADD COLUMN "submittedAt" TIMESTAMPTZ(3), ADD COLUMN "submittedByIdentity" JSONB,
  ADD COLUMN "reviewedBy" VARCHAR(150), ADD COLUMN "reviewedAt" TIMESTAMPTZ(3), ADD COLUMN "reviewedByIdentity" JSONB,
  ADD COLUMN "approvedBy" VARCHAR(150), ADD COLUMN "approvedAt" TIMESTAMPTZ(3), ADD COLUMN "approvedByIdentity" JSONB,
  ADD COLUMN "rejectedBy" VARCHAR(150), ADD COLUMN "rejectedAt" TIMESTAMPTZ(3), ADD COLUMN "rejectedByIdentity" JSONB, ADD COLUMN "rejectionReason" VARCHAR(500),
  ADD CONSTRAINT "PositionVersion_approvalStatus" CHECK ("approvalStatus" IN ('NO_SOMETIDA', 'BORRADOR', 'PENDIENTE_REVISION', 'PENDIENTE_APROBACION', 'APROBADA', 'RECHAZADA'));
-- Las versiones existentes nunca fueron sometidas a aprobación: quedan «NO_SOMETIDA». Las nuevas nacen en BORRADOR.
ALTER TABLE "PositionVersion" ALTER COLUMN "approvalStatus" SET DEFAULT 'BORRADOR';

-- El contenido de una versión es inmutable; solo avanza su estado de aprobación (transiciones válidas) y se completa
-- una única vez la identidad de quien la registró.
CREATE OR REPLACE FUNCTION public.position_version_guard() RETURNS trigger LANGUAGE plpgsql AS $function$
DECLARE ok boolean;
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('gpr.org_purge', true) = 'on' THEN RETURN OLD; END IF;
  IF TG_OP = 'UPDATE'
     AND NEW.id = OLD.id AND NEW."positionId" = OLD."positionId" AND NEW.version = OLD.version AND NEW."changeType" = OLD."changeType"
     AND NEW."effectiveDate" = OLD."effectiveDate" AND NEW.snapshot = OLD.snapshot AND NEW.reason IS NOT DISTINCT FROM OLD.reason
     AND NEW."performedBy" IS NOT DISTINCT FROM OLD."performedBy" AND NEW."performedAt" = OLD."performedAt"
     AND (OLD."performedByIdentity" IS NULL OR NEW."performedByIdentity" = OLD."performedByIdentity") THEN
    ok := NEW."approvalStatus" = OLD."approvalStatus"
       OR (OLD."approvalStatus" IN ('BORRADOR', 'NO_SOMETIDA') AND NEW."approvalStatus" = 'PENDIENTE_REVISION')
       OR (OLD."approvalStatus" = 'PENDIENTE_REVISION' AND NEW."approvalStatus" IN ('PENDIENTE_APROBACION', 'RECHAZADA'))
       OR (OLD."approvalStatus" = 'PENDIENTE_APROBACION' AND NEW."approvalStatus" IN ('APROBADA', 'RECHAZADA'));
    IF ok AND OLD."approvalStatus" IN ('APROBADA', 'RECHAZADA') AND NEW IS DISTINCT FROM OLD AND NEW."performedByIdentity" IS NOT DISTINCT FROM OLD."performedByIdentity" THEN ok := false; END IF;
    IF ok THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'ORG_GUARD: transición de aprobación no válida (% → %)', OLD."approvalStatus", NEW."approvalStatus";
  END IF;
  RAISE EXCEPTION 'ORG_GUARD: El historial de posiciones no se modifica ni elimina';
END $function$;

CREATE TABLE posicion_version_evento (
  id TEXT PRIMARY KEY,
  "versionId" TEXT NOT NULL REFERENCES "PositionVersion"(id) ON DELETE RESTRICT,
  "positionId" TEXT NOT NULL,
  action VARCHAR(20) NOT NULL,
  "fromStatus" VARCHAR(25) NOT NULL,
  "toStatus" VARCHAR(25) NOT NULL,
  note VARCHAR(500),
  actor VARCHAR(150) NOT NULL,
  "actorIdentity" JSONB,
  "occurredAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT posicion_version_evento_accion CHECK (action IN ('ENVIAR_REVISION', 'REVISAR', 'APROBAR', 'RECHAZAR')),
  CONSTRAINT posicion_version_evento_rechazo CHECK (action <> 'RECHAZAR' OR length(trim(coalesce(note, ''))) > 0)
);
CREATE INDEX posicion_version_evento_version ON posicion_version_evento ("versionId", "occurredAt");
CREATE TRIGGER posicion_version_evento_inmutable BEFORE UPDATE OR DELETE ON posicion_version_evento FOR EACH ROW EXECUTE FUNCTION doc_inmutable();
-- La purga de una posición (ORG-DEL) elimina también su trazabilidad documental de aprobación.
CREATE OR REPLACE FUNCTION doc_inmutable() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF TG_OP = 'DELETE' AND TG_TABLE_NAME = 'posicion_version_evento' AND current_setting('gpr.org_purge', true) = 'on' THEN RETURN OLD; END IF;
  IF TG_TABLE_NAME = 'doc_verificacion' AND TG_OP = 'UPDATE'
     AND NEW.code = OLD.code AND NEW."contentSha256" = OLD."contentSha256" AND NEW."sourceId" = OLD."sourceId" AND NEW."documentType" = OLD."documentType"
     AND NEW."legalEntityId" = OLD."legalEntityId" AND NEW."subjectId" = OLD."subjectId" THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'DOC-01: los registros de verificación, emisión y aprobación documental no se modifican ni eliminan';
END $f$;

-- Permisos explícitos (APPROVAL_PERMISSIONS: ningún rol legado los obtiene implícitamente) y roles incompatibles.
INSERT INTO "AccessPermission" (id, code, name, module, description, "createdAt") VALUES
('perm_pos_review', 'positions.review', 'Revisar versiones de posiciones', 'PEOPLE', 'Revisar o rechazar una versión de posición enviada por otra persona (segregación de funciones)', now()),
('perm_pos_approve', 'positions.approve', 'Aprobar versiones de posiciones', 'PEOPLE', 'Aprobar o rechazar una versión de posición revisada por otra persona (segregación de funciones)', now()),
('perm_docver_view', 'documents.verification', 'Consultar la verificación documental', 'DOCUMENTS', 'Consultar el detalle interno de la verificación de documentos de las empresas de su alcance', now())
ON CONFLICT (code) DO NOTHING;
INSERT INTO "AccessRole" (id, code, name, description, "isActive", "createdAt", "updatedAt") VALUES
('role_pos_reviewer', 'POSITION_REVIEWER', 'Revisor de posiciones organizacionales', 'Revisa las versiones de posiciones registradas por otra persona', TRUE, now(), now()),
('role_pos_approver', 'POSITION_APPROVER', 'Aprobador de posiciones organizacionales', 'Aprueba las versiones de posiciones revisadas por otra persona', TRUE, now(), now())
ON CONFLICT (code) DO NOTHING;
INSERT INTO "AccessRolePermission" ("roleId", "permissionId")
SELECT r.id, p.id FROM "AccessRole" r JOIN "AccessPermission" p ON (r.code, p.code) IN (('POSITION_REVIEWER', 'positions.review'), ('POSITION_REVIEWER', 'people.view'), ('POSITION_REVIEWER', 'documents.verification'),
  ('POSITION_APPROVER', 'positions.approve'), ('POSITION_APPROVER', 'people.view'), ('POSITION_APPROVER', 'documents.verification'))
ON CONFLICT DO NOTHING;
INSERT INTO seg_rol_incompatible (id, "roleAId", "roleBId", reason, active, "createdBy", "createdAt")
SELECT 'rinc_pos_rev_apr', a.id, b.id, 'Una misma persona no revisa y aprueba versiones de posiciones', TRUE, 'DOC-01', now()
FROM "AccessRole" a, "AccessRole" b WHERE a.code = 'POSITION_REVIEWER' AND b.code = 'POSITION_APPROVER'
ON CONFLICT DO NOTHING;
