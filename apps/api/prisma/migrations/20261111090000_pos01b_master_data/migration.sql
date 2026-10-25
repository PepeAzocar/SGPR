-- POS-01 (complemento): profesiones y especialidades, requisitos profesionales de la posición e historial
-- común de los mantenedores maestros (cargos, centros de costo, bandas salariales y catálogos).

-- Especialidad → profesión (catálogo universal; varias especialidades por profesión).
ALTER TABLE "PositionCatalogItem" DROP CONSTRAINT "PositionCatalogItem_type_check";
ALTER TABLE "PositionCatalogItem" ADD CONSTRAINT "PositionCatalogItem_type_check" CHECK ("catalogType" IN ('OCCUPATIONAL_FAMILY','POSITION_TYPE','HIERARCHY_LEVEL','RESPONSIBILITY_LEVEL','CARGO_CLASSIFICATION','PROFESSIONAL_CATEGORY','GRADE','COMPETENCY_PROFILE','PROFESSIONAL_REQUIREMENT','WORKPLACE','WORKDAY_MODALITY','ADMIN_STATUS','BUDGET_STATUS','PROFESSION','PROFESSIONAL_SPECIALTY'));
ALTER TABLE "PositionCatalogItem" ADD COLUMN "parentId" TEXT;
ALTER TABLE "PositionCatalogItem" ADD CONSTRAINT "PositionCatalogItem_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "PositionCatalogItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "PositionCatalogItem_parentId_idx" ON "PositionCatalogItem"("parentId");

CREATE FUNCTION position_catalog_parent_guard() RETURNS trigger AS $$
DECLARE ptype TEXT;
BEGIN
  IF NEW."catalogType" = 'PROFESSIONAL_SPECIALTY' THEN
    IF NEW."parentId" IS NULL THEN RAISE EXCEPTION 'ORG_GUARD: Una especialidad debe asociarse a su profesión'; END IF;
    SELECT "catalogType" INTO ptype FROM "PositionCatalogItem" WHERE id = NEW."parentId";
    IF ptype IS DISTINCT FROM 'PROFESSION' THEN RAISE EXCEPTION 'ORG_GUARD: La especialidad debe asociarse a una profesión'; END IF;
  ELSIF NEW."parentId" IS NOT NULL THEN
    RAISE EXCEPTION 'ORG_GUARD: Solo las especialidades se asocian a una profesión';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "PositionCatalogItem_parent_guard" BEFORE INSERT OR UPDATE ON "PositionCatalogItem" FOR EACH ROW EXECUTE FUNCTION position_catalog_parent_guard();

-- Requisitos profesionales de la posición (no es la profesión del colaborador).
CREATE TABLE "PositionProfessionalRequirement" (
    "id" TEXT NOT NULL,
    "positionId" TEXT NOT NULL,
    "catalogItemId" TEXT NOT NULL,
    "mandatory" BOOLEAN NOT NULL DEFAULT true,
    "notes" VARCHAR(300),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PositionProfessionalRequirement_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PositionProfessionalRequirement_positionId_catalogItemId_key" ON "PositionProfessionalRequirement"("positionId", "catalogItemId");
CREATE INDEX "PositionProfessionalRequirement_catalogItemId_idx" ON "PositionProfessionalRequirement"("catalogItemId");
ALTER TABLE "PositionProfessionalRequirement" ADD CONSTRAINT "PositionProfessionalRequirement_positionId_fkey" FOREIGN KEY ("positionId") REFERENCES "Position"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PositionProfessionalRequirement" ADD CONSTRAINT "PositionProfessionalRequirement_catalogItemId_fkey" FOREIGN KEY ("catalogItemId") REFERENCES "PositionCatalogItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION position_requirement_guard() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "PositionCatalogItem" WHERE id = NEW."catalogItemId" AND "catalogType" IN ('PROFESSION', 'PROFESSIONAL_SPECIALTY', 'PROFESSIONAL_REQUIREMENT')) THEN
    RAISE EXCEPTION 'ORG_GUARD: El requisito debe ser una profesión, una especialidad o un requisito/habilitación profesional';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "PositionProfessionalRequirement_guard" BEFORE INSERT OR UPDATE ON "PositionProfessionalRequirement" FOR EACH ROW EXECUTE FUNCTION position_requirement_guard();

-- La versión de la posición incluye sus requisitos profesionales.
CREATE OR REPLACE FUNCTION position_version_snapshot(pid TEXT) RETURNS void AS $$
DECLARE snap JSONB; last JSONB; v INT; st TEXT; lastst TEXT;
BEGIN
  SELECT to_jsonb(p) - 'updatedAt' - 'createdAt' - 'updatedBy' - 'createdBy'
         || jsonb_build_object('costCenterAllocations', coalesce((SELECT jsonb_agg(jsonb_build_object('costCenterId', a."costCenterId", 'percentage', a.percentage) ORDER BY a."costCenterId") FROM "PositionCostCenterAllocation" a WHERE a."positionId" = p.id), '[]'::jsonb),
                               'laborRegimeIds', coalesce((SELECT jsonb_agg(r."laborRegimeId" ORDER BY r."laborRegimeId") FROM "PositionLaborRegime" r WHERE r."positionId" = p.id), '[]'::jsonb))
         || CASE WHEN EXISTS (SELECT 1 FROM "PositionProfessionalRequirement" q WHERE q."positionId" = p.id)
                 THEN jsonb_build_object('professionalRequirements', (SELECT jsonb_agg(jsonb_build_object('catalogItemId', q."catalogItemId", 'mandatory', q.mandatory, 'notes', q.notes) ORDER BY q."catalogItemId") FROM "PositionProfessionalRequirement" q WHERE q."positionId" = p.id))
                 ELSE '{}'::jsonb END,
         p.status::text
    INTO snap, st FROM "Position" p WHERE p.id = pid;
  IF snap IS NULL THEN RETURN; END IF;
  SELECT snapshot, version INTO last, v FROM "PositionVersion" WHERE "positionId" = pid ORDER BY version DESC LIMIT 1;
  IF last IS NOT NULL AND last = snap THEN RETURN; END IF;
  lastst := last ->> 'status';
  INSERT INTO "PositionVersion" (id, "positionId", version, "changeType", "effectiveDate", snapshot, reason, "performedBy")
  VALUES ('posv_' || md5(pid || coalesce(v, 0)::text || clock_timestamp()::text), pid, coalesce(v, 0) + 1,
          CASE WHEN v IS NULL THEN 'CREACION' WHEN st = 'INACTIVE' AND lastst = 'ACTIVE' THEN 'DESACTIVACION' WHEN st = 'ACTIVE' AND lastst = 'INACTIVE' THEN 'REACTIVACION' ELSE 'MODIFICACION' END,
          coalesce(nullif(current_setting('gpr.org_effective', true), '')::date, current_date), snap,
          nullif(current_setting('gpr.org_reason', true), ''), coalesce(nullif(current_setting('gpr.org_user', true), ''), snap ->> 'updatedBy'));
END $$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER "PositionProfessionalRequirement_version" AFTER INSERT OR UPDATE OR DELETE ON "PositionProfessionalRequirement" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION position_version_trigger();

-- Historial común de los mantenedores maestros (append-only; lo escribe la base en cada cambio).
CREATE TABLE "MasterDataHistory" (
    "id" TEXT NOT NULL,
    "entity" VARCHAR(40) NOT NULL,
    "entityId" TEXT NOT NULL,
    "action" VARCHAR(20) NOT NULL,
    "changes" JSONB,
    "performedBy" VARCHAR(150),
    "performedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MasterDataHistory_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "MasterDataHistory_entity_idx" ON "MasterDataHistory"("entity", "entityId", "performedAt");

CREATE FUNCTION master_data_history_guard() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'ORG_GUARD: El historial de los mantenedores no se modifica ni elimina'; END $$ LANGUAGE plpgsql;
CREATE TRIGGER "MasterDataHistory_guard" BEFORE UPDATE OR DELETE ON "MasterDataHistory" FOR EACH ROW EXECUTE FUNCTION master_data_history_guard();

CREATE FUNCTION master_data_history() RETURNS trigger AS $$
DECLARE o JSONB; n JSONB; d JSONB; act TEXT; who TEXT;
BEGIN
  IF TG_OP <> 'INSERT' THEN o := to_jsonb(OLD) - 'createdAt' - 'updatedAt' - 'createdBy' - 'updatedBy'; END IF;
  IF TG_OP <> 'DELETE' THEN n := to_jsonb(NEW) - 'createdAt' - 'updatedAt' - 'createdBy' - 'updatedBy'; END IF;
  who := coalesce(nullif(current_setting('gpr.org_user', true), ''), CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ->> 'updatedBy' ELSE to_jsonb(NEW) ->> 'updatedBy' END);
  IF TG_OP = 'INSERT' THEN act := 'CREACION'; d := n;
  ELSIF TG_OP = 'DELETE' THEN act := 'ELIMINACION'; d := o;
  ELSE
    SELECT jsonb_object_agg(k, jsonb_build_object('de', o -> k, 'a', n -> k)) INTO d FROM jsonb_object_keys(n) k WHERE (n -> k) IS DISTINCT FROM (o -> k);
    IF d IS NULL THEN RETURN NEW; END IF;
    act := CASE WHEN (o ->> 'status') = 'ACTIVE' AND (n ->> 'status') = 'INACTIVE' THEN 'DESACTIVACION' WHEN (o ->> 'status') = 'INACTIVE' AND (n ->> 'status') = 'ACTIVE' THEN 'REACTIVACION' ELSE 'MODIFICACION' END;
  END IF;
  INSERT INTO "MasterDataHistory" (id, entity, "entityId", action, changes, "performedBy")
  VALUES ('mdh_' || md5(random()::text || clock_timestamp()::text), TG_TABLE_NAME, CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END, act, d, who);
  RETURN NULL;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "Cargo_history" AFTER INSERT OR UPDATE OR DELETE ON "Cargo" FOR EACH ROW EXECUTE FUNCTION master_data_history();
CREATE TRIGGER "CostCenter_history" AFTER INSERT OR UPDATE OR DELETE ON "CostCenter" FOR EACH ROW EXECUTE FUNCTION master_data_history();
CREATE TRIGGER "SalaryBand_history" AFTER INSERT OR UPDATE OR DELETE ON "SalaryBand" FOR EACH ROW EXECUTE FUNCTION master_data_history();
CREATE TRIGGER "PositionCatalogItem_history" AFTER INSERT OR UPDATE OR DELETE ON "PositionCatalogItem" FOR EACH ROW EXECUTE FUNCTION master_data_history();

-- Estado inicial de los registros existentes (punto de partida del historial).
INSERT INTO "MasterDataHistory" (id, entity, "entityId", action, changes, "performedBy")
SELECT 'mdh_' || md5(t.entity || t.id), t.entity, t.id, 'ESTADO_INICIAL', t.snap, 'POS-01 (migración)'
FROM (
  SELECT 'Cargo' AS entity, id, to_jsonb(c) - 'createdAt' - 'updatedAt' - 'createdBy' - 'updatedBy' AS snap FROM "Cargo" c
  UNION ALL SELECT 'CostCenter', id, to_jsonb(c) - 'createdAt' - 'updatedAt' - 'createdBy' - 'updatedBy' FROM "CostCenter" c
  UNION ALL SELECT 'SalaryBand', id, to_jsonb(b) - 'createdAt' - 'updatedAt' - 'createdBy' - 'updatedBy' FROM "SalaryBand" b
  UNION ALL SELECT 'PositionCatalogItem', id, to_jsonb(i) - 'createdAt' - 'updatedAt' - 'createdBy' - 'updatedBy' FROM "PositionCatalogItem" i
) t;

-- Integridad: un cargo o centro de costo con relaciones no se elimina (antes SET NULL borraba la referencia).
ALTER TABLE "Position" DROP CONSTRAINT "Position_cargoId_fkey", ADD CONSTRAINT "Position_cargoId_fkey" FOREIGN KEY ("cargoId") REFERENCES "Cargo"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Position" DROP CONSTRAINT "Position_costCenterId_fkey", ADD CONSTRAINT "Position_costCenterId_fkey" FOREIGN KEY ("costCenterId") REFERENCES "CostCenter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Department" DROP CONSTRAINT "Department_costCenterId_fkey", ADD CONSTRAINT "Department_costCenterId_fkey" FOREIGN KEY ("costCenterId") REFERENCES "CostCenter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CostCenter" DROP CONSTRAINT "CostCenter_parentId_fkey", ADD CONSTRAINT "CostCenter_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "CostCenter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ApsResponsibilityAssignment" DROP CONSTRAINT "ApsResponsibilityAssignment_cargoId_fkey", ADD CONSTRAINT "ApsResponsibilityAssignment_cargoId_fkey" FOREIGN KEY ("cargoId") REFERENCES "Cargo"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
