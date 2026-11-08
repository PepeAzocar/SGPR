-- Declaraciones juradas anuales y certificados. Sin transmisión al SII. No declara ni asigna permisos.

INSERT INTO "AccessPermission" (id, code, name, module, description, "createdAt") VALUES
('perm_dj_manage', 'payroll.tax.manage', 'Preparar declaraciones juradas', 'PAYROLL', 'Diseños, factores, borradores y validaciones', CURRENT_TIMESTAMP),
('perm_dj_publish', 'payroll.tax.design.publish', 'Publicar diseños de declaración', 'PAYROLL', 'Publicar un diseño creado por otra persona', CURRENT_TIMESTAMP),
('perm_dj_review', 'payroll.tax.review', 'Revisar declaraciones (nivel 1)', 'PAYROLL', 'Primer nivel de aprobación', CURRENT_TIMESTAMP),
('perm_dj_approve', 'payroll.tax.approve', 'Aprobar declaraciones (nivel 2)', 'PAYROLL', 'Segundo nivel de aprobación', CURRENT_TIMESTAMP),
('perm_dj_issue', 'payroll.tax.issue', 'Emitir archivo y certificados', 'PAYROLL', 'Emitir archivo técnico y certificados aprobados', CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE "dj_diseno" (
  "id"              TEXT PRIMARY KEY,
  "formType"        VARCHAR(4) NOT NULL CHECK ("formType" IN ('1887','1879')),
  "taxYear"         INTEGER NOT NULL,
  "version"         INTEGER NOT NULL,
  "status"          VARCHAR(10) NOT NULL DEFAULT 'BORRADOR' CHECK ("status" IN ('BORRADOR','VIGENTE','RETIRADA')),
  "spec"            JSONB NOT NULL,
  "technicalSource" VARCHAR(300),
  "createdBy"       VARCHAR(150) NOT NULL,
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "publishedBy"     VARCHAR(150),
  "publishedAt"     TIMESTAMP(3),
  CONSTRAINT "dj_diseno_uq" UNIQUE ("formType", "taxYear", "version"),
  CONSTRAINT "dj_diseno_fuente_ck" CHECK ("status" = 'BORRADOR' OR ("technicalSource" IS NOT NULL AND "publishedBy" IS NOT NULL))
);
CREATE UNIQUE INDEX "dj_diseno_uno_vigente_uq" ON "dj_diseno" ("formType", "taxYear") WHERE "status" = 'VIGENTE';
CREATE FUNCTION dj_diseno_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'DJ_GUARD: un diseño no se elimina'; END IF;
  IF OLD."status" = 'BORRADOR' THEN RETURN NEW; END IF;
  IF OLD."status" = 'VIGENTE' AND NEW."status" = 'RETIRADA' AND NEW."spec" IS NOT DISTINCT FROM OLD."spec" THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'DJ_GUARD: un diseño publicado es inmutable';
END $$;
CREATE TRIGGER dj_diseno_guard BEFORE UPDATE OR DELETE ON "dj_diseno" FOR EACH ROW EXECUTE FUNCTION dj_diseno_guard();

-- Factores de actualización publicados por la autoridad. Se cargan con su fuente; GPR no los calcula ni los supone.
CREATE TABLE "dj_factor" (
  "taxYear"   INTEGER NOT NULL,
  "month"     INTEGER NOT NULL CHECK ("month" BETWEEN 1 AND 12),
  "factor"    DECIMAL(10,6) NOT NULL CHECK ("factor" > 0),
  "source"    VARCHAR(300) NOT NULL,
  "createdBy" VARCHAR(150) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("taxYear", "month")
);
CREATE TRIGGER dj_factor_inmutable BEFORE UPDATE OR DELETE ON "dj_factor" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();

CREATE TABLE "dj_declaracion" (
  "id"              TEXT PRIMARY KEY,
  "number"          SERIAL UNIQUE,
  "formType"        VARCHAR(4) NOT NULL,
  "taxYear"         INTEGER NOT NULL,
  "legalEntityId"   TEXT NOT NULL REFERENCES "LegalEntity"("id") ON DELETE RESTRICT,
  "designId"        TEXT NOT NULL REFERENCES "dj_diseno"("id") ON DELETE RESTRICT,
  "kind"            VARCHAR(14) NOT NULL DEFAULT 'ORIGINAL' CHECK ("kind" IN ('ORIGINAL','RECTIFICATORIA')),
  "rectifiesId"     TEXT REFERENCES "dj_declaracion"("id") ON DELETE RESTRICT,
  "status"          VARCHAR(14) NOT NULL DEFAULT 'BORRADOR' CHECK ("status" IN ('BORRADOR','PENDIENTE_N1','PENDIENTE_N2','APROBADA','EMITIDA','RECTIFICADA','RECHAZADA','ANULADA')),
  "cycle"           INTEGER NOT NULL DEFAULT 1,
  "totals"          JSONB NOT NULL,
  "validations"     JSONB NOT NULL,
  "sourceHash"      CHAR(64) NOT NULL,
  "createdBy"       VARCHAR(150) NOT NULL,
  "createdByUserId" TEXT NOT NULL,
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "fileName"        VARCHAR(200),
  "fileHash"        CHAR(64),
  "fileContent"     BYTEA,
  "issuedBy"        VARCHAR(150),
  "issuedAt"        TIMESTAMP(3)
);
CREATE UNIQUE INDEX "dj_rectifica_una_uq" ON "dj_declaracion" ("rectifiesId") WHERE "rectifiesId" IS NOT NULL AND "status" NOT IN ('ANULADA','RECHAZADA');
CREATE UNIQUE INDEX "dj_una_vigente_uq" ON "dj_declaracion" ("formType", "taxYear", "legalEntityId") WHERE "rectifiesId" IS NULL AND "status" IN ('BORRADOR','PENDIENTE_N1','PENDIENTE_N2','APROBADA','EMITIDA');
CREATE FUNCTION dj_declaracion_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'DJ_GUARD: una declaración no se elimina'; END IF;
  IF OLD."fileHash" IS NOT NULL AND (NEW."fileHash", NEW."fileContent", NEW."totals", NEW."sourceHash") IS DISTINCT FROM (OLD."fileHash", OLD."fileContent", OLD."totals", OLD."sourceHash") THEN
    RAISE EXCEPTION 'DJ_GUARD: una declaración emitida no se modifica; corresponde rectificar';
  END IF;
  IF NEW."status" = OLD."status" THEN RETURN NEW; END IF;
  IF (OLD."status", NEW."status") NOT IN (('BORRADOR','PENDIENTE_N1'),('BORRADOR','ANULADA'),('PENDIENTE_N1','PENDIENTE_N2'),('PENDIENTE_N1','RECHAZADA'),('PENDIENTE_N2','APROBADA'),('PENDIENTE_N2','RECHAZADA'),('APROBADA','EMITIDA'),('APROBADA','ANULADA'),('EMITIDA','RECTIFICADA')) THEN
    RAISE EXCEPTION 'DJ_GUARD: transición no permitida de % a %', OLD."status", NEW."status";
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dj_declaracion_guard BEFORE UPDATE OR DELETE ON "dj_declaracion" FOR EACH ROW EXECUTE FUNCTION dj_declaracion_guard();

CREATE TABLE "dj_detalle" (
  "id"            TEXT PRIMARY KEY,
  "declarationId" TEXT NOT NULL REFERENCES "dj_declaracion"("id") ON DELETE RESTRICT,
  "employeeId"    TEXT NOT NULL REFERENCES "Employee"("id") ON DELETE RESTRICT,
  "rut"           VARCHAR(12) NOT NULL,
  "fullName"      VARCHAR(200) NOT NULL,
  "months"        JSONB NOT NULL,
  "totals"        JSONB NOT NULL,
  CONSTRAINT "dj_detalle_uq" UNIQUE ("declarationId", "employeeId")
);

CREATE TABLE "dj_certificado" (
  "id"            TEXT PRIMARY KEY,
  "folio"         SERIAL UNIQUE,
  "declarationId" TEXT NOT NULL REFERENCES "dj_declaracion"("id") ON DELETE RESTRICT,
  "detailId"      TEXT NOT NULL UNIQUE REFERENCES "dj_detalle"("id") ON DELETE RESTRICT,
  "certificate"   VARCHAR(4) NOT NULL CHECK ("certificate" IN ('6','1')),
  "content"       JSONB NOT NULL,
  "sha256"        CHAR(64) NOT NULL,
  "issuedBy"      VARCHAR(150) NOT NULL,
  "issuedAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER dj_certificado_inmutable BEFORE UPDATE OR DELETE ON "dj_certificado" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();
