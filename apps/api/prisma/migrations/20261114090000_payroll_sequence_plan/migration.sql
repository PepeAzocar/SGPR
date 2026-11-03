-- SEQ-001: Secuenciador configurable de Nómina. La posición de ejecución es un número independiente
-- del identificador del procedimiento, de sus dependencias, de su aplicabilidad (PROC-001) y de su
-- versión. Los planes se versionan con vigencia; un borrador se valida y simula antes de activarse.
-- Los algoritmos legales y de núcleo (TypeScript) conservan su orden relativo validado; los pasos
-- configurables (CFG-*) se insertan en las zonas que el motor sabe interpretar (PRE y POST).

CREATE TABLE "PayrollSequencePlan" (
    "id" TEXT NOT NULL,
    "engineRegime" VARCHAR(30) NOT NULL,
    "version" INTEGER NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'BORRADOR',
    "effectiveFrom" DATE,
    "effectiveTo" DATE,
    "reason" VARCHAR(500),
    "basedOnId" TEXT,
    "createdBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "activatedBy" VARCHAR(150),
    "activatedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PayrollSequencePlan_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PSP_status_check" CHECK ("status" IN ('BORRADOR','ACTIVO','DESCARTADO')),
    CONSTRAINT "PSP_active_check" CHECK ("status" <> 'ACTIVO' OR ("effectiveFrom" IS NOT NULL AND "activatedAt" IS NOT NULL)),
    CONSTRAINT "PSP_dates_check" CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom")
);
CREATE UNIQUE INDEX "PSP_regime_version_key" ON "PayrollSequencePlan" ("engineRegime", "version");
ALTER TABLE "PayrollSequencePlan" ADD CONSTRAINT "PSP_basedOnId_fkey" FOREIGN KEY ("basedOnId") REFERENCES "PayrollSequencePlan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- Dos planes activos del mismo régimen no se superponen en vigencia.
CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE "PayrollSequencePlan" ADD CONSTRAINT "PSP_no_overlap" EXCLUDE USING gist (
  "engineRegime" WITH =, daterange("effectiveFrom", COALESCE("effectiveTo", 'infinity'::date), '[]') WITH &&
) WHERE ("status" = 'ACTIVO');

CREATE TABLE "PayrollSequenceStep" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "kind" VARCHAR(12) NOT NULL,
    "sequence" INTEGER NOT NULL,
    "name" VARCHAR(200),
    "description" VARCHAR(500),
    "zone" VARCHAR(4),
    "functionalStage" VARCHAR(30),
    "dependsOn" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PayrollSequenceStep_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PSS_kind_check" CHECK ("kind" IN ('LEGAL','CORE','CONFIGURABLE')),
    CONSTRAINT "PSS_sequence_check" CHECK ("sequence" > 0),
    CONSTRAINT "PSS_configurable_check" CHECK (("kind" = 'CONFIGURABLE') = ("zone" IS NOT NULL) AND ("kind" <> 'CONFIGURABLE' OR ("code" ~ '^CFG-[A-Z0-9-]{2,36}$' AND "name" IS NOT NULL AND "functionalStage" IS NOT NULL))),
    CONSTRAINT "PSS_zone_check" CHECK ("zone" IS NULL OR "zone" IN ('PRE','POST'))
);
CREATE UNIQUE INDEX "PSS_plan_code_key" ON "PayrollSequenceStep" ("planId", "code");
CREATE UNIQUE INDEX "PSS_plan_sequence_key" ON "PayrollSequenceStep" ("planId", "sequence");
ALTER TABLE "PayrollSequenceStep" ADD CONSTRAINT "PSS_planId_fkey" FOREIGN KEY ("planId") REFERENCES "PayrollSequencePlan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Bitácora append-only del secuenciador.
CREATE TABLE "PayrollSequenceEvent" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "action" VARCHAR(30) NOT NULL,
    "detail" JSONB,
    "performedBy" VARCHAR(150),
    "performedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PayrollSequenceEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PSE_plan_idx" ON "PayrollSequenceEvent" ("planId", "performedAt");
ALTER TABLE "PayrollSequenceEvent" ADD CONSTRAINT "PSE_planId_fkey" FOREIGN KEY ("planId") REFERENCES "PayrollSequencePlan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Integridad: un plan no se elimina; activo o descartado no cambia (solo se cierra la vigencia de un
-- activo, una vez, o se descarta un borrador); los pasos solo cambian mientras el plan es borrador.
CREATE FUNCTION payroll_sequence_plan_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Los planes de secuencia no se eliminan: descarte el borrador'; END IF;
  IF OLD."status" = 'DESCARTADO' THEN RAISE EXCEPTION 'Un plan descartado no se modifica'; END IF;
  IF OLD."status" = 'ACTIVO' THEN
    IF (NEW."engineRegime", NEW."version", NEW."status", NEW."effectiveFrom", NEW."reason", NEW."activatedAt", NEW."activatedBy")
       IS DISTINCT FROM (OLD."engineRegime", OLD."version", OLD."status", OLD."effectiveFrom", OLD."reason", OLD."activatedAt", OLD."activatedBy") THEN
      RAISE EXCEPTION 'Un plan activo no se modifica: cree una nueva versión';
    END IF;
    IF OLD."effectiveTo" IS NOT NULL AND NEW."effectiveTo" IS DISTINCT FROM OLD."effectiveTo" THEN RAISE EXCEPTION 'La vigencia cerrada de un plan no se modifica'; END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "PSP_guard" BEFORE UPDATE OR DELETE ON "PayrollSequencePlan" FOR EACH ROW EXECUTE FUNCTION payroll_sequence_plan_guard();

CREATE FUNCTION payroll_sequence_step_guard() RETURNS trigger AS $$
DECLARE st TEXT;
BEGIN
  SELECT "status" INTO st FROM "PayrollSequencePlan" WHERE id = COALESCE(NEW."planId", OLD."planId");
  IF st <> 'BORRADOR' THEN RAISE EXCEPTION 'Los pasos de un plan % no se modifican: cree una nueva versión', st; END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD."kind" <> 'CONFIGURABLE' THEN RAISE EXCEPTION 'Los algoritmos legales y de núcleo no se eliminan del plan'; END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW."code", NEW."kind", NEW."planId") IS DISTINCT FROM (OLD."code", OLD."kind", OLD."planId") THEN
    RAISE EXCEPTION 'El identificador y el tipo de un paso no cambian';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "PSS_guard" BEFORE INSERT OR UPDATE OR DELETE ON "PayrollSequenceStep" FOR EACH ROW EXECUTE FUNCTION payroll_sequence_step_guard();

CREATE FUNCTION payroll_sequence_event_guard() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'La bitácora del secuenciador no se modifica ni elimina'; END $$ LANGUAGE plpgsql;
CREATE TRIGGER "PSE_guard" BEFORE UPDATE OR DELETE ON "PayrollSequenceEvent" FOR EACH ROW EXECUTE FUNCTION payroll_sequence_event_guard();

-- Fórmula ligada a un paso configurable (nulo: CORE-FORMULAS o CORE-FORMULAS-POST según su etapa).
ALTER TABLE "PayrollFormula" ADD COLUMN "sequenceStepCode" VARCHAR(40);
ALTER TABLE "PayrollFormula" ADD CONSTRAINT "PayrollFormula_sequenceStep_check" CHECK ("sequenceStepCode" IS NULL OR "sequenceStepCode" ~ '^CFG-[A-Z0-9-]{2,36}$');

-- Siembra: plan v1 ACTIVO con el orden vigente del motor C3.0 (mismo orden que AlgorithmRegistry.plan),
-- numerado de 100 en 100 para permitir inserciones. No cambia ningún resultado.
INSERT INTO "PayrollSequencePlan" ("id","engineRegime","version","status","effectiveFrom","reason","createdBy","activatedBy","activatedAt")
VALUES ('psp-ct-v1','CODIGO_TRABAJO',1,'BORRADOR',NULL,'Orden vigente del motor C3.0 (migración SEQ-001)','migracion-seq001',NULL,NULL);
INSERT INTO "PayrollSequenceStep" ("id","planId","code","kind","sequence") VALUES
('pss-ct-v1-01','psp-ct-v1','CORE-ANTECEDENTES','CORE',1000),
('pss-ct-v1-02','psp-ct-v1','CORE-SPLITTER','CORE',1100),
('pss-ct-v1-03','psp-ct-v1','CT-01','LEGAL',1200),
('pss-ct-v1-04','psp-ct-v1','CORE-FORMULAS','CORE',1300),
('pss-ct-v1-05','psp-ct-v1','CT-01L','LEGAL',1400),
('pss-ct-v1-06','psp-ct-v1','CT-02','LEGAL',1500),
('pss-ct-v1-07','psp-ct-v1','CT-03','LEGAL',1600),
('pss-ct-v1-08','psp-ct-v1','CT-04','LEGAL',1700),
('pss-ct-v1-09','psp-ct-v1','CT-05','LEGAL',1800),
('pss-ct-v1-10','psp-ct-v1','CT-06','LEGAL',1900),
('pss-ct-v1-11','psp-ct-v1','CT-07','LEGAL',2000),
('pss-ct-v1-12','psp-ct-v1','CT-07S','LEGAL',2100),
('pss-ct-v1-13','psp-ct-v1','CT-08','LEGAL',2200),
('pss-ct-v1-14','psp-ct-v1','CT-10','LEGAL',2300),
('pss-ct-v1-15','psp-ct-v1','CORE-FORMULAS-POST','CORE',2400),
('pss-ct-v1-16','psp-ct-v1','CT-09','LEGAL',2500),
('pss-ct-v1-17','psp-ct-v1','CORE-ACUMULADORES','CORE',2600);
UPDATE "PayrollSequencePlan" SET "status"='ACTIVO', "effectiveFrom"='1900-01-01', "activatedBy"='migracion-seq001', "activatedAt"=CURRENT_TIMESTAMP WHERE id='psp-ct-v1';
INSERT INTO "PayrollSequenceEvent" ("id","planId","action","detail","performedBy") VALUES
('pse-ct-v1-01','psp-ct-v1','ACTIVACION','{"origen":"orden vigente del motor C3.0","pasos":17}','migracion-seq001');
