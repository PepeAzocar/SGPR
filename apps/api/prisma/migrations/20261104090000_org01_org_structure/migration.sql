-- ORG-01: estructura organizacional universal. La unidad organizacional es "Department" (el nodo que ya
-- usan Posiciones, Nómina —CTR.AREA—, elegibilidad e integración), ahora con nivel (N1..N9; modelo
-- aprobado N1–N3), empresa, responsable, ubicación e historial de versiones append-only. Las unidades de
-- negocio y divisiones existentes se incorporan al árbol como N1/N2 (sus tablas y APIs se conservan).

ALTER TABLE "Department"
  ADD COLUMN "level" SMALLINT NOT NULL DEFAULT 3,
  ADD COLUMN "legalEntityId" TEXT,
  ADD COLUMN "responsibleEmployeeId" TEXT,
  ADD COLUMN "location" VARCHAR(200),
  ADD COLUMN "legacyBusinessUnitId" TEXT,
  ADD COLUMN "legacyDivisionId" TEXT;
ALTER TABLE "Department" ADD CONSTRAINT "Department_level_check" CHECK ("level" BETWEEN 1 AND 9);
ALTER TABLE "Department" ADD CONSTRAINT "Department_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Department" ADD CONSTRAINT "Department_responsibleEmployeeId_fkey" FOREIGN KEY ("responsibleEmployeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "Department_legacyBusinessUnitId_key" ON "Department"("legacyBusinessUnitId");
CREATE UNIQUE INDEX "Department_legacyDivisionId_key" ON "Department"("legacyDivisionId");
CREATE INDEX "Department_legalEntityId_level_idx" ON "Department"("legalEntityId", "level");

-- Denominaciones visibles de los niveles, por empresa (ORG_N1..ORG_N3 aprobados; ampliable).
CREATE TABLE "OrgLevelLabel" (
    "id" TEXT NOT NULL,
    "legalEntityId" TEXT NOT NULL,
    "level" SMALLINT NOT NULL,
    "code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "description" VARCHAR(300),
    "updatedBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "OrgLevelLabel_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OrgLevelLabel_level_check" CHECK ("level" BETWEEN 1 AND 9)
);
CREATE UNIQUE INDEX "OrgLevelLabel_legalEntityId_level_key" ON "OrgLevelLabel"("legalEntityId", "level");
ALTER TABLE "OrgLevelLabel" ADD CONSTRAINT "OrgLevelLabel_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Historial de versiones de la unidad (una fila por cambio; no se modifica ni elimina).
CREATE TABLE "OrgUnitVersion" (
    "id" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "changeType" VARCHAR(20) NOT NULL,
    "effectiveDate" DATE NOT NULL,
    "code" VARCHAR(50),
    "name" TEXT NOT NULL,
    "level" SMALLINT NOT NULL,
    "parentId" TEXT,
    "legalEntityId" TEXT,
    "description" VARCHAR(500),
    "costCenterId" TEXT,
    "responsibleEmployeeId" TEXT,
    "location" VARCHAR(200),
    "status" "OrgUnitStatus" NOT NULL,
    "effectiveFrom" TIMESTAMP(3),
    "effectiveTo" TIMESTAMP(3),
    "reason" VARCHAR(500),
    "performedBy" VARCHAR(150),
    "performedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OrgUnitVersion_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "OrgUnitVersion_unitId_version_key" ON "OrgUnitVersion"("unitId", "version");
ALTER TABLE "OrgUnitVersion" ADD CONSTRAINT "OrgUnitVersion_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Department"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION org_unit_version_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'ORG_GUARD: El historial de unidades organizacionales no se modifica ni elimina';
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "OrgUnitVersion_guard" BEFORE UPDATE OR DELETE ON "OrgUnitVersion" FOR EACH ROW EXECUTE FUNCTION org_unit_version_guard();

-- Validación de la jerarquía (unidades del modelo con empresa; las heredadas sin empresa se regularizan).
CREATE FUNCTION org_unit_validate() RETURNS trigger AS $$
DECLARE p RECORD; cur TEXT; steps INT := 0;
BEGIN
  -- Compatibilidad con el mantenedor de Departamentos: la división define la unidad superior y la empresa.
  IF NEW."parentId" IS NULL AND NEW."divisionId" IS NOT NULL AND NEW."legacyDivisionId" IS NULL THEN
    SELECT id, "legalEntityId" INTO p FROM "Department" WHERE "legacyDivisionId" = NEW."divisionId";
    IF FOUND THEN NEW."parentId" := p.id; NEW."legalEntityId" := coalesce(NEW."legalEntityId", p."legalEntityId"); END IF;
  END IF;
  IF NEW."parentId" IS NOT NULL AND NEW."legalEntityId" IS NULL THEN
    SELECT "legalEntityId" INTO NEW."legalEntityId" FROM "Department" WHERE id = NEW."parentId";
  END IF;
  IF NEW."legalEntityId" IS NULL THEN RETURN NEW; END IF;
  IF NEW."level" = 1 AND NEW."parentId" IS NOT NULL THEN RAISE EXCEPTION 'ORG_GUARD: Una unidad de nivel 1 no tiene unidad superior'; END IF;
  IF NEW."level" > 1 AND NEW."parentId" IS NULL THEN RAISE EXCEPTION 'ORG_GUARD: Una unidad de nivel % requiere su unidad superior (nivel %)', NEW."level", NEW."level" - 1; END IF;
  IF NEW."parentId" IS NOT NULL THEN
    SELECT id, "level", "legalEntityId", status INTO p FROM "Department" WHERE id = NEW."parentId";
    IF NOT FOUND THEN RAISE EXCEPTION 'ORG_GUARD: La unidad superior no existe'; END IF;
    IF p."legalEntityId" IS DISTINCT FROM NEW."legalEntityId" THEN RAISE EXCEPTION 'ORG_GUARD: La unidad superior pertenece a otra empresa'; END IF;
    IF p."level" <> NEW."level" - 1 THEN RAISE EXCEPTION 'ORG_GUARD: Relación incompatible: una unidad de nivel % depende de una de nivel % (no de nivel %)', NEW."level", NEW."level" - 1, p."level"; END IF;
    IF NEW.status = 'ACTIVE' AND p.status <> 'ACTIVE' THEN RAISE EXCEPTION 'ORG_GUARD: La unidad superior no está activa'; END IF;
    cur := NEW."parentId";
    WHILE cur IS NOT NULL LOOP
      IF cur = NEW.id THEN RAISE EXCEPTION 'ORG_GUARD: Dependencia circular: la unidad no puede depender de sí misma ni de una subordinada'; END IF;
      steps := steps + 1; IF steps > 20 THEN RAISE EXCEPTION 'ORG_GUARD: Jerarquía demasiado profunda o circular'; END IF;
      SELECT "parentId" INTO cur FROM "Department" WHERE id = cur;
    END LOOP;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.status = 'INACTIVE' AND OLD.status = 'ACTIVE' THEN
    IF EXISTS (SELECT 1 FROM "Department" WHERE "parentId" = NEW.id AND status = 'ACTIVE') THEN RAISE EXCEPTION 'ORG_GUARD: La unidad tiene unidades dependientes activas: reubíquelas o desactívelas primero'; END IF;
    IF EXISTS (SELECT 1 FROM "Position" WHERE "departmentId" = NEW.id AND status = 'ACTIVE') THEN RAISE EXCEPTION 'ORG_GUARD: La unidad tiene posiciones activas: una posición activa debe pertenecer a una unidad vigente'; END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "Department_org_validate" BEFORE INSERT OR UPDATE ON "Department" FOR EACH ROW EXECUTE FUNCTION org_unit_validate();

-- Versión automática por cada alta o cambio relevante (cualquier vía: mantenedor, diseñador o Departamentos).
CREATE FUNCTION org_unit_version_write() RETURNS trigger AS $$
DECLARE v INT; kind TEXT;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.code, NEW.name, NEW."level", NEW."parentId", NEW."legalEntityId", NEW.description, NEW."costCenterId", NEW."responsibleEmployeeId", NEW.location, NEW.status, NEW."effectiveFrom", NEW."effectiveTo")
      IS NOT DISTINCT FROM (OLD.code, OLD.name, OLD."level", OLD."parentId", OLD."legalEntityId", OLD.description, OLD."costCenterId", OLD."responsibleEmployeeId", OLD.location, OLD.status, OLD."effectiveFrom", OLD."effectiveTo") THEN
    RETURN NEW;
  END IF;
  SELECT coalesce(max(version), 0) + 1 INTO v FROM "OrgUnitVersion" WHERE "unitId" = NEW.id;
  kind := CASE WHEN TG_OP = 'INSERT' OR v = 1 THEN 'CREACION' WHEN NEW.status = 'INACTIVE' AND OLD.status = 'ACTIVE' THEN 'DESACTIVACION'
               WHEN NEW.status = 'ACTIVE' AND OLD.status = 'INACTIVE' THEN 'REACTIVACION' WHEN NEW."parentId" IS DISTINCT FROM OLD."parentId" THEN 'REUBICACION' ELSE 'MODIFICACION' END;
  INSERT INTO "OrgUnitVersion" (id, "unitId", version, "changeType", "effectiveDate", code, name, "level", "parentId", "legalEntityId", description, "costCenterId", "responsibleEmployeeId", location, status, "effectiveFrom", "effectiveTo", reason, "performedBy")
  VALUES ('ouv_' || md5(NEW.id || v::text || clock_timestamp()::text), NEW.id, v, kind,
          coalesce(nullif(current_setting('gpr.org_effective', true), '')::date, current_date),
          NEW.code, NEW.name, NEW."level", NEW."parentId", NEW."legalEntityId", NEW.description, NEW."costCenterId", NEW."responsibleEmployeeId", NEW.location, NEW.status, NEW."effectiveFrom", NEW."effectiveTo",
          nullif(current_setting('gpr.org_reason', true), ''), coalesce(nullif(current_setting('gpr.org_user', true), ''), NEW."updatedBy", NEW."createdBy"));
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "Department_org_version" AFTER INSERT OR UPDATE ON "Department" FOR EACH ROW EXECUTE FUNCTION org_unit_version_write();

-- Una posición activa pertenece a una unidad activa.
CREATE FUNCTION position_unit_validate() RETURNS trigger AS $$
BEGIN
  IF NEW.status = 'ACTIVE' AND EXISTS (SELECT 1 FROM "Department" WHERE id = NEW."departmentId" AND status <> 'ACTIVE') THEN
    RAISE EXCEPTION 'ORG_GUARD: Una posición activa debe pertenecer a una unidad organizacional vigente';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "Position_unit_validate" BEFORE INSERT OR UPDATE ON "Position" FOR EACH ROW EXECUTE FUNCTION position_unit_validate();

-- Incorporación de la estructura existente: unidades de negocio → N1, divisiones → N2, departamentos → N3.
SELECT set_config('gpr.org_reason', 'ORG-01: incorporación de la estructura existente', true);
INSERT INTO "Department" (id, name, code, description, "effectiveFrom", "effectiveTo", status, "level", "legalEntityId", "legacyBusinessUnitId", "createdBy", "updatedBy", "updatedAt")
SELECT 'org1_' || b.id, b.name,
       CASE WHEN EXISTS (SELECT 1 FROM "Department" d WHERE d.code = b.code) THEN 'N1-' || b.code ELSE b.code END,
       b.description, b."effectiveFrom", b."effectiveTo", b.status, 1, b."legalEntityId", b.id, b."createdBy", 'ORG-01', now()
FROM "BusinessUnit" b;
-- Divisiones: las anidadas se incorporan bajo la unidad de negocio (nivel 2); su anidamiento queda en la división original.
INSERT INTO "Department" (id, name, code, description, "effectiveFrom", "effectiveTo", status, "level", "legalEntityId", "parentId", "legacyDivisionId", "createdBy", "updatedBy", "updatedAt")
SELECT 'org2_' || v.id, v.name,
       CASE WHEN EXISTS (SELECT 1 FROM "Department" d WHERE d.code = v.code) THEN 'N2-' || v.code ELSE v.code END,
       v.description, v."effectiveFrom", v."effectiveTo", v.status, 2, b."legalEntityId", 'org1_' || b.id, v.id, v."createdBy", 'ORG-01', now()
FROM "Division" v JOIN "BusinessUnit" b ON b.id = v."businessUnitId";
UPDATE "Department" d SET "level" = 3, "parentId" = 'org2_' || d."divisionId", "legalEntityId" = b."legalEntityId", "updatedBy" = 'ORG-01'
FROM "Division" v JOIN "BusinessUnit" b ON b.id = v."businessUnitId"
WHERE d."divisionId" = v.id AND d."legacyBusinessUnitId" IS NULL AND d."legacyDivisionId" IS NULL;
-- Versión inicial de las unidades heredadas que no cambiaron (sin empresa: quedan para regularizar).
INSERT INTO "OrgUnitVersion" (id, "unitId", version, "changeType", "effectiveDate", code, name, "level", "parentId", "legalEntityId", description, "costCenterId", "responsibleEmployeeId", location, status, "effectiveFrom", "effectiveTo", reason, "performedBy")
SELECT 'ouv_' || md5(d.id || '1'), d.id, 1, 'CREACION', current_date, d.code, d.name, d."level", d."parentId", d."legalEntityId", d.description, d."costCenterId", d."responsibleEmployeeId", d.location, d.status, d."effectiveFrom", d."effectiveTo",
       'ORG-01: unidad heredada sin empresa ni unidad superior (regularizar)', 'ORG-01'
FROM "Department" d WHERE NOT EXISTS (SELECT 1 FROM "OrgUnitVersion" x WHERE x."unitId" = d.id);
