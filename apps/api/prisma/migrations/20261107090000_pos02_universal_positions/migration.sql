-- POS-02: posición universal (cualquier sector, público o privado). Se amplía la entidad Position existente
-- (ya usada por Contratos y Nómina): dependencia, clasificación, dotación (cupos, horas, FTE derivado),
-- presupuesto, requisitos, perfil sectorial, regímenes permitidos, distribución en centros de costo e
-- historial de versiones. La ocupación se calcula desde contratos (sin contadores manuales).

ALTER TABLE "Position"
  ADD COLUMN "legalEntityId" TEXT,
  ADD COLUMN "positionTypeId" TEXT, ADD COLUMN "occupationalFamilyId" TEXT, ADD COLUMN "parentPositionId" TEXT,
  ADD COLUMN "establishmentId" TEXT, ADD COLUMN "workplaceId" TEXT, ADD COLUMN "responsibilityLevelId" TEXT,
  ADD COLUMN "salaryBandId" TEXT, ADD COLUMN "gradeId" TEXT, ADD COLUMN "workdayModalityId" TEXT,
  ADD COLUMN "adminStatusId" TEXT, ADD COLUMN "budgetStatusId" TEXT,
  ADD COLUMN "authorizedSlots" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "authorizedWeeklyHours" DECIMAL(6,2),
  ADD COLUMN "referenceWeeklyHours" DECIMAL(5,2),
  ADD COLUMN "budgetAmount" DECIMAL(14,2),
  ADD COLUMN "occupancyMode" VARCHAR(12) NOT NULL DEFAULT 'INDIVIDUAL',
  ADD COLUMN "requirements" JSONB,
  ADD COLUMN "sectorProfileId" TEXT,
  ADD COLUMN "sectorAttributes" JSONB,
  -- Dotación definida: las posiciones existentes no la tienen (sus contratos no se validan contra cupos ni horas).
  ADD COLUMN "staffingDefined" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Position" ADD CONSTRAINT "Position_slots_check" CHECK ("authorizedSlots" >= 1 AND ("occupancyMode" <> 'INDIVIDUAL' OR "authorizedSlots" = 1));
ALTER TABLE "Position" ADD CONSTRAINT "Position_hours_check" CHECK (("authorizedWeeklyHours" IS NULL OR "authorizedWeeklyHours" > 0) AND ("referenceWeeklyHours" IS NULL OR ("referenceWeeklyHours" > 0 AND "referenceWeeklyHours" <= 45)));
ALTER TABLE "Position" ADD CONSTRAINT "Position_budget_check" CHECK ("budgetAmount" IS NULL OR "budgetAmount" >= 0);
ALTER TABLE "Position" ADD CONSTRAINT "Position_occupancy_check" CHECK ("occupancyMode" IN ('INDIVIDUAL','COMPARTIDA','MULTIPLE'));
ALTER TABLE "Position" ADD CONSTRAINT "Position_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Position" ADD CONSTRAINT "Position_parentPositionId_fkey" FOREIGN KEY ("parentPositionId") REFERENCES "Position"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Position" ADD CONSTRAINT "Position_salaryBandId_fkey" FOREIGN KEY ("salaryBandId") REFERENCES "SalaryBand"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Position" ADD CONSTRAINT "Position_sectorProfileId_fkey" FOREIGN KEY ("sectorProfileId") REFERENCES "SectorProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Position" ADD CONSTRAINT "Position_positionTypeId_fkey" FOREIGN KEY ("positionTypeId") REFERENCES "PositionCatalogItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Position" ADD CONSTRAINT "Position_occupationalFamilyId_fkey" FOREIGN KEY ("occupationalFamilyId") REFERENCES "PositionCatalogItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Position" ADD CONSTRAINT "Position_establishmentId_fkey" FOREIGN KEY ("establishmentId") REFERENCES "PositionCatalogItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Position" ADD CONSTRAINT "Position_workplaceId_fkey" FOREIGN KEY ("workplaceId") REFERENCES "PositionCatalogItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Position" ADD CONSTRAINT "Position_responsibilityLevelId_fkey" FOREIGN KEY ("responsibilityLevelId") REFERENCES "PositionCatalogItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Position" ADD CONSTRAINT "Position_gradeId_fkey" FOREIGN KEY ("gradeId") REFERENCES "PositionCatalogItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Position" ADD CONSTRAINT "Position_workdayModalityId_fkey" FOREIGN KEY ("workdayModalityId") REFERENCES "PositionCatalogItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Position" ADD CONSTRAINT "Position_adminStatusId_fkey" FOREIGN KEY ("adminStatusId") REFERENCES "PositionCatalogItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Position" ADD CONSTRAINT "Position_budgetStatusId_fkey" FOREIGN KEY ("budgetStatusId") REFERENCES "PositionCatalogItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "Position_legalEntityId_idx" ON "Position"("legalEntityId");

CREATE TABLE "PositionLaborRegime" (
    "positionId" TEXT NOT NULL,
    "laborRegimeId" TEXT NOT NULL,
    CONSTRAINT "PositionLaborRegime_pkey" PRIMARY KEY ("positionId", "laborRegimeId")
);
ALTER TABLE "PositionLaborRegime" ADD CONSTRAINT "PositionLaborRegime_positionId_fkey" FOREIGN KEY ("positionId") REFERENCES "Position"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PositionLaborRegime" ADD CONSTRAINT "PositionLaborRegime_laborRegimeId_fkey" FOREIGN KEY ("laborRegimeId") REFERENCES "LaborRegime"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "PositionCostCenterAllocation" (
    "id" TEXT NOT NULL,
    "positionId" TEXT NOT NULL,
    "costCenterId" TEXT NOT NULL,
    "percentage" DECIMAL(5,2) NOT NULL,
    CONSTRAINT "PositionCostCenterAllocation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PositionCostCenterAllocation_pct_check" CHECK ("percentage" > 0 AND "percentage" <= 100)
);
CREATE UNIQUE INDEX "PositionCostCenterAllocation_positionId_costCenterId_key" ON "PositionCostCenterAllocation"("positionId", "costCenterId");
ALTER TABLE "PositionCostCenterAllocation" ADD CONSTRAINT "PositionCostCenterAllocation_positionId_fkey" FOREIGN KEY ("positionId") REFERENCES "Position"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PositionCostCenterAllocation" ADD CONSTRAINT "PositionCostCenterAllocation_costCenterId_fkey" FOREIGN KEY ("costCenterId") REFERENCES "CostCenter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "PositionVersion" (
    "id" TEXT NOT NULL,
    "positionId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "changeType" VARCHAR(20) NOT NULL,
    "effectiveDate" DATE NOT NULL,
    "snapshot" JSONB NOT NULL,
    "reason" VARCHAR(500),
    "performedBy" VARCHAR(150),
    "performedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PositionVersion_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PositionVersion_positionId_version_key" ON "PositionVersion"("positionId", "version");
ALTER TABLE "PositionVersion" ADD CONSTRAINT "PositionVersion_positionId_fkey" FOREIGN KEY ("positionId") REFERENCES "Position"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE FUNCTION position_version_guard() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'ORG_GUARD: El historial de posiciones no se modifica ni elimina'; END $$ LANGUAGE plpgsql;
CREATE TRIGGER "PositionVersion_guard" BEFORE UPDATE OR DELETE ON "PositionVersion" FOR EACH ROW EXECUTE FUNCTION position_version_guard();

-- Empresa derivada de la unidad; dependencia jerárquica en la misma empresa y sin ciclos.
CREATE FUNCTION position_validate() RETURNS trigger AS $$
DECLARE cur TEXT; steps INT := 0; ple TEXT;
BEGIN
  SELECT "legalEntityId" INTO NEW."legalEntityId" FROM "Department" WHERE id = NEW."departmentId";
  IF NEW."parentPositionId" IS NOT NULL THEN
    SELECT "legalEntityId" INTO ple FROM "Position" WHERE id = NEW."parentPositionId";
    IF ple IS DISTINCT FROM NEW."legalEntityId" THEN RAISE EXCEPTION 'ORG_GUARD: La posición superior pertenece a otra empresa'; END IF;
    cur := NEW."parentPositionId";
    WHILE cur IS NOT NULL LOOP
      IF cur = NEW.id THEN RAISE EXCEPTION 'ORG_GUARD: Dependencia circular entre posiciones'; END IF;
      steps := steps + 1; IF steps > 50 THEN RAISE EXCEPTION 'ORG_GUARD: Jerarquía de posiciones demasiado profunda o circular'; END IF;
      SELECT "parentPositionId" INTO cur FROM "Position" WHERE id = cur;
    END LOOP;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "Position_validate" BEFORE INSERT OR UPDATE ON "Position" FOR EACH ROW EXECUTE FUNCTION position_validate();

-- Versión de la posición (al confirmar la transacción: incluye distribución y regímenes; sin duplicados).
CREATE FUNCTION position_version_snapshot(pid TEXT) RETURNS void AS $$
DECLARE snap JSONB; last JSONB; v INT; st TEXT; lastst TEXT;
BEGIN
  SELECT to_jsonb(p) - 'updatedAt' - 'createdAt' - 'updatedBy' - 'createdBy'
         || jsonb_build_object('costCenterAllocations', coalesce((SELECT jsonb_agg(jsonb_build_object('costCenterId', a."costCenterId", 'percentage', a.percentage) ORDER BY a."costCenterId") FROM "PositionCostCenterAllocation" a WHERE a."positionId" = p.id), '[]'::jsonb),
                               'laborRegimeIds', coalesce((SELECT jsonb_agg(r."laborRegimeId" ORDER BY r."laborRegimeId") FROM "PositionLaborRegime" r WHERE r."positionId" = p.id), '[]'::jsonb)),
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
CREATE FUNCTION position_version_trigger() RETURNS trigger AS $$
BEGIN
  IF TG_TABLE_NAME = 'Position' THEN PERFORM position_version_snapshot(NEW.id);
  ELSIF TG_OP = 'DELETE' THEN PERFORM position_version_snapshot(OLD."positionId");
  ELSE PERFORM position_version_snapshot(NEW."positionId"); END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER "Position_version" AFTER INSERT OR UPDATE ON "Position" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION position_version_trigger();
CREATE CONSTRAINT TRIGGER "PositionCostCenterAllocation_version" AFTER INSERT OR UPDATE OR DELETE ON "PositionCostCenterAllocation" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION position_version_trigger();
CREATE CONSTRAINT TRIGGER "PositionLaborRegime_version" AFTER INSERT OR UPDATE OR DELETE ON "PositionLaborRegime" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION position_version_trigger();

-- Datos existentes: empresa desde su unidad y versión inicial.
UPDATE "Position" p SET "legalEntityId" = d."legalEntityId" FROM "Department" d WHERE d.id = p."departmentId";
SELECT set_config('gpr.org_reason', 'POS-02: versión inicial de la posición existente', true);
SELECT position_version_snapshot(id) FROM "Position";
