-- CT-02: diez conceptos REPRESENTATIVOS (uno por formato F01–F10) del Código del Trabajo, clasificación LRE propuesta por
-- concepto y antecedentes Previred por trabajador (N° de FUN y tipo de trabajador). Migración ADITIVA: no modifica nóminas,
-- liquidaciones, cálculos ni históricos. Los conceptos quedan con su versión 1 «A prueba» (TESTING): enviarlos a aprobación,
-- aprobarlos (otra persona) y activarlos son actos humanos. Vigencia desde 2026-12-01 (posterior al último período cerrado).

-- 1. Clasificación LRE propuesta por concepto (la aprueba el mapeo LRE, no el concepto).
ALTER TABLE "PayrollConcept" ADD COLUMN "lreProposedCode" INTEGER;
-- Las propuestas de los MODELOS se registran en ct02_crear_representativos() (en una base nueva los modelos los crea el seed).

-- 1b. Semana corrida (art. 45 CT): el operador marca, concepto por concepto, qué remuneraciones variables principales y
--     ordinarias devengadas diariamente integran su base. Modelos: tratos (F04), comisiones (F06) y bono diario (F08);
--     el bono por tramos mensual (F07) no se devenga diariamente y no la integra.
ALTER TABLE "PayrollConcept" ADD COLUMN "weeklyRestBase" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "PayrollConcept" ADD CONSTRAINT "PayrollConcept_weeklyRest_check" CHECK (NOT "weeklyRestBase" OR ("type" = 'EARNING' AND "pensionTaxable" AND NOT "isEmployerContribution"));
-- La marca de los modelos se registra en ct02_crear_representativos().

-- 1c. Conceptos legales con regla propia (CT-02 v2 del motor): horas extraordinarias (art. 32) y semana corrida (art. 45).
--     Remuneración imponible y tributable; los calcula el motor (no admiten fórmula del operador).
INSERT INTO "PayrollConcept" ("id","code","name","type","category","isSystem","description","isActive","pensionTaxable","healthTaxable","afcTaxable","incomeTaxable","periodicity","lreProposedCode","createdBy","updatedBy","updatedAt")
SELECT x.id, x.code, x.name, 'EARNING', 'TAXABLE', true, x.descr, true, true, true, true, true, 'MENSUAL', x.lre, 'migracion', 'migracion', CURRENT_TIMESTAMP FROM (VALUES
  ('ct02-sys-he', 'HORAS_EXTRAORDINARIAS', 'Horas extraordinarias (art. 32)', 'Regla legal CT-02 v2: horas declaradas (ASI.HORAS_EXTRA) × sueldo convenido (o ingreso mínimo si es menor, proporcional a la jornada) × 7 / (30 × jornada semanal) × 1,5. Ej.: $900.000, 44 h, 10 h → $71.591.', 2102),
  ('ct02-sys-sc', 'SEMANA_CORRIDA', 'Semana corrida (art. 45)', 'Regla legal CT-02 v2: remuneración variable que integra la base ÷ días efectivamente trabajados (ASI.DIAS_TRABAJADOS) × domingos y festivos del período con contrato. Ej.: $600.000 / 24 × 6 = $150.000.', 2104)
) AS x(id, code, name, descr, lre) WHERE NOT EXISTS (SELECT 1 FROM "PayrollConcept" c WHERE c."code" = x.code);
UPDATE "PayrollConcept" SET "lreProposedCode" = 2102 WHERE "code" = 'HORAS_EXTRAORDINARIAS' AND "lreProposedCode" IS NULL;
UPDATE "PayrollConcept" SET "lreProposedCode" = 2104 WHERE "code" = 'SEMANA_CORRIDA' AND "lreProposedCode" IS NULL;
-- Concepto existente «1010 HORAS EXTRAS (N)» (novedad valorizada): solo se registra la propuesta LRE que ya tiene el
-- mapeo (2102). Así el motor detecta horas informadas dos veces (novedad + declaración de asistencia) y bloquea.
UPDATE "PayrollConcept" SET "lreProposedCode" = 2102 WHERE "code" = '1010' AND NOT "isSystem" AND "lreProposedCode" IS NULL AND "type" = 'EARNING' AND "pensionTaxable" AND "incomeTaxable";

-- 1d. Declaración de asistencia: días efectivamente trabajados del período (divisor de la semana corrida).
--     Se crea en ct02_crear_representativos() (en una base nueva la clase ASI la crea el seed).

-- 2. Antecedentes Previred que GPR no registraba (versionados e inalterables).
CREATE TABLE "prev_trabajador" (
  "id" TEXT PRIMARY KEY, "employeeId" TEXT NOT NULL REFERENCES "Employee"("id") ON DELETE RESTRICT,
  "funNumber" VARCHAR(16), "workerType" VARCHAR(1) CHECK ("workerType" IS NULL OR "workerType" IN ('0','1','2','3','8','9')),
  "validFrom" DATE NOT NULL, "basis" VARCHAR(1000) NOT NULL,
  "createdBy" VARCHAR(150) NOT NULL, "createdByUserId" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "prev_trabajador_algo" CHECK ("funNumber" IS NOT NULL OR "workerType" IS NOT NULL));
CREATE INDEX "prev_trabajador_employeeId_validFrom_idx" ON "prev_trabajador"("employeeId","validFrom");
CREATE TRIGGER prev_trabajador_inmutable BEFORE UPDATE OR DELETE ON "prev_trabajador" FOR EACH ROW EXECUTE FUNCTION gd_inmutable();

-- 3. Conceptos representativos: copia de cada modelo, con parámetro y tabla propios para F06 y F07. Idempotente; el seed
--    la vuelve a invocar en una base nueva (donde los modelos se crean en el seed).
CREATE FUNCTION ct02_crear_representativos() RETURNS text LANGUAGE plpgsql AS $$
DECLARE r record; m record; f record; v_from DATE := DATE '2026-12-01';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "PayrollConcept" WHERE "isLibraryModel") THEN RETURN 'pendiente: no existe la biblioteca de modelos'; END IF;
  -- Idempotente (migración y seed): elemento de asistencia, propuestas LRE y marca de semana corrida de los modelos.
  INSERT INTO "PayrollDataItem" ("id","code","classId","name","description","valueType","scope","storage","nature","required","minValue","allowedValues","effectiveFrom","isActive","multiInstance","updatedAt")
  SELECT 'pdi-asi-trabajados', 'ASI.DIAS_TRABAJADOS', "classId", 'Días efectivamente trabajados del período', 'Declaración del período (vigencia = mes). Divisor de la semana corrida (art. 45 CT)', 'INTEGER', "scope", "storage", "nature", false, 0, '{}', "effectiveFrom", true, false, CURRENT_TIMESTAMP
  FROM "PayrollDataItem" WHERE "code" = 'ASI.DIAS_AUSENCIA' AND NOT EXISTS (SELECT 1 FROM "PayrollDataItem" WHERE "code" = 'ASI.DIAS_TRABAJADOS');
  UPDATE "PayrollConcept" SET "lreProposedCode" = x.code FROM (VALUES
    ('MOD_F01_ASIG_RESPONSABILIDAD', 2111), ('MOD_F02_AGUINALDO_NAVIDAD', 2110), ('MOD_F03_BONO_ASISTENCIA', 2113), ('MOD_F04_BONO_UNIDAD_PRODUCIDA', 2112),
    ('MOD_F05_ASIG_RESPONSABILIDAD_PCT', 2111), ('MOD_F06_COMISION_VENTAS', 2103), ('MOD_F07_BONO_PRODUCTIVIDAD', 2113), ('MOD_F08_BONO_DIARIO_FAENA', 2113),
    ('MOD_F09_REEMBOLSO_GASTOS', 2306)) AS x(concept, code) WHERE "PayrollConcept"."code" = x.concept;
  UPDATE "PayrollConcept" SET "weeklyRestBase" = true WHERE "code" IN ('MOD_F04_BONO_UNIDAD_PRODUCIDA', 'MOD_F06_COMISION_VENTAS', 'MOD_F08_BONO_DIARIO_FAENA');
  IF EXISTS (SELECT 1 FROM "PayrollConcept" WHERE "code" LIKE 'HAB_F__\_%' ESCAPE '\') THEN RETURN 'ya existe'; END IF;
  -- Parámetro F06 y tabla F07 propios (los del modelo son solo de práctica).
  INSERT INTO "PayrollParameter" SELECT (jsonb_populate_record(NULL::"PayrollParameter", to_jsonb(p) || jsonb_build_object('id', 'ct02-par-f06', 'code', 'HAB_F06_COMISION_PCT', 'name', 'F06 · Porcentaje de comisión por ventas (concepto representativo)', 'updatedAt', now()))).*
    FROM "PayrollParameter" p WHERE p."id" = 'cthab-par-f06';
  INSERT INTO "PayrollParameterValue" SELECT (jsonb_populate_record(NULL::"PayrollParameterValue", to_jsonb(v) || jsonb_build_object('id', 'ct02-par-f06-v1', 'parameterId', 'ct02-par-f06', 'effectiveFrom', v_from))).*
    FROM "PayrollParameterValue" v WHERE v."id" = 'cthab-par-f06-v1';
  INSERT INTO "PayrollTable" SELECT (jsonb_populate_record(NULL::"PayrollTable", to_jsonb(t) || jsonb_build_object('id', 'ct02-tab-f07', 'code', 'HAB_F07_TRAMOS_PRODUCTIVIDAD', 'name', 'F07 · Tramos del bono de productividad (concepto representativo)', 'updatedAt', now()))).*
    FROM "PayrollTable" t WHERE t."id" = 'cthab-tab-f07';
  INSERT INTO "PayrollTableRow" SELECT (jsonb_populate_record(NULL::"PayrollTableRow", to_jsonb(x) || jsonb_build_object('id', replace(x."id", 'cthab-tab-f07', 'ct02-tab-f07'), 'tableId', 'ct02-tab-f07', 'effectiveFrom', v_from))).*
    FROM "PayrollTableRow" x WHERE x."tableId" = 'cthab-tab-f07';
  FOR r IN SELECT * FROM (VALUES
    ('F01', 'HAB_F01_ASIG_RESPONSABILIDAD', 'Asignación de responsabilidad', 'F01 · Fijo y fiel: el mismo monto cada mes; solo se achica si el contrato no cubre el mes. Ej.: $50.000; ingreso el 11 → $33.333.'),
    ('F02', 'HAB_F02_AGUINALDO', 'Aguinaldo por evento', 'F02 · Un evento, un pago: cada novedad aprobada paga el monto fijo; sin evento no hay pago. Ej.: 2 eventos → $120.000.'),
    ('F03', 'HAB_F03_BONO_ASISTENCIA', 'Bono de asistencia', 'F03 · Todo o nada: paga solo si se cumple la condición (sin ausencias ni atrasos); sin dato, bloquea. Ej.: $30.000 o $0.'),
    ('F04', 'HAB_F04_BONO_PRODUCCION', 'Bono por unidad producida', 'F04 · Cantidad por tarifa: unidades informadas × valor unitario. Ej.: 40 unidades × $1.500 = $60.000.'),
    ('F05', 'HAB_F05_ASIG_RESP_PCT', 'Asignación de responsabilidad porcentual', 'F05 · Porcentaje de una base: % del sueldo base pactado, proporcional a los días con contrato. Ej.: 10 % de $900.000 = $90.000.'),
    ('F06', 'HAB_F06_COMISION_VENTAS', 'Comisión por ventas', 'F06 · Comisión: monto vendido × % vigente (parámetro HAB_F06_COMISION_PCT). Ej.: $2.000.000 × 3 % = $60.000.'),
    ('F07', 'HAB_F07_BONO_PRODUCTIVIDAD', 'Bono de productividad por tramos', 'F07 · Escalera: el monto depende del tramo de la cantidad (tabla HAB_F07_TRAMOS_PRODUCTIVIDAD). Ej.: 160 unidades → $60.000.'),
    ('F08', 'HAB_F08_BONO_DIARIO', 'Bono diario de faena', 'F08 · Por día: días reconocidos (máximo los del mes) × valor diario. Ej.: 12 días × $8.000 = $96.000.'),
    ('F09', 'HAB_F09_REEMBOLSO_GASTOS', 'Reembolso de gastos laborales', 'F09 · Devuelvo hasta el tope: reembolsa el gasto documentado sin superar el límite (3 UF); no es remuneración. Ej.: gasto $200.000 → tope.'),
    ('F10', 'HAB_F10_DIFERENCIA_RETRO', 'Diferencia retroactiva de sueldo', 'F10 · Lo que faltó: meses × valor correcto − lo ya pagado, nunca negativo. Ej.: 3 × $950.000 − $2.700.000 = $150.000.')
  ) AS x(fmt, code, name, descr) LOOP
    SELECT * INTO m FROM "PayrollConcept" WHERE "isLibraryModel" AND "calcFormat" = r.fmt;
    IF m IS NULL THEN CONTINUE; END IF;
    INSERT INTO "PayrollConcept" SELECT (jsonb_populate_record(NULL::"PayrollConcept", to_jsonb(m) || jsonb_build_object(
      'id', 'ct02-' || lower(r.fmt), 'code', r.code, 'name', r.name, 'description', r.descr, 'isLibraryModel', false, 'duplicatedFromId', m."id", 'duplicatedFromVersion', 1,
      'effectiveFrom', v_from, 'effectiveTo', NULL, 'isActive', true, 'treatmentValidatedAt', NULL, 'treatmentValidatedBy', NULL, 'treatmentValidationRef', NULL,
      'createdBy', 'migracion', 'updatedBy', 'migracion', 'createdAt', now(), 'updatedAt', now()))).*;
    INSERT INTO "PayrollConceptLaborRegime" SELECT (jsonb_populate_record(NULL::"PayrollConceptLaborRegime", to_jsonb(l) || jsonb_build_object('id', 'ct02-reg-' || lower(r.fmt), 'conceptId', 'ct02-' || lower(r.fmt), 'effectiveFrom', v_from))).*
      FROM "PayrollConceptLaborRegime" l WHERE l."conceptId" = m."id" AND l."isActive";
    SELECT * INTO f FROM "PayrollFormula" WHERE "conceptId" = m."id" AND "version" = 1;
    INSERT INTO "PayrollFormula" SELECT (jsonb_populate_record(NULL::"PayrollFormula", to_jsonb(f) || jsonb_build_object(
      'id', 'ct02-frm-' || lower(r.fmt), 'conceptId', 'ct02-' || lower(r.fmt), 'version', 1, 'status', 'TESTING', 'effectiveFrom', v_from, 'effectiveTo', NULL,
      'formulaExpression', replace(replace(f."formulaExpression", 'MOD_F06_COMISION_PCT', 'HAB_F06_COMISION_PCT'), 'MOD_F07_TRAMOS_PRODUCTIVIDAD', 'HAB_F07_TRAMOS_PRODUCTIVIDAD'),
      'approvedBy', NULL, 'approvedAt', NULL, 'createdBy', 'migracion', 'createdAt', now(), 'updatedAt', now()))).*;
  END LOOP;
  RETURN 'creados';
END $$;
SELECT ct02_crear_representativos();
