-- GPR · CT-HAB-01 · Biblioteca de formatos de cálculo de haberes (Código del Trabajo).
-- Migración ADITIVA:
--   1. Cinco columnas nuevas en "PayrollConcept" (familia y formato de cálculo, marca de modelo, exigencia de documento
--      de respaldo y origen de una duplicación). Todas con valor por defecto neutro: no cambian ningún concepto existente.
--   2. Candados en la base: un MODELO de la biblioteca nunca se aprueba ni se activa (no entra al cálculo productivo),
--      su clasificación legal no se altera y no se borra; una novedad de un concepto que exige documento no se aprueba sin él.
--   3. Datos de la biblioteca: un parámetro (F06), una tabla de tramos (F07) y DIEZ conceptos modelo del régimen
--      Código del Trabajo, cada uno con su versión de fórmula 1 en BORRADOR.
-- No modifica fórmulas legales, nóminas, resultados ni otros regímenes.

-- ══ 1. Estructura ════════════════════════════════════════════════════════════════════════════════
ALTER TABLE "PayrollConcept"
  ADD COLUMN "calcFamily"            VARCHAR(40),
  ADD COLUMN "calcFormat"            VARCHAR(10),
  ADD COLUMN "isLibraryModel"        BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "requiresDocument"      BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "duplicatedFromId"      TEXT REFERENCES "PayrollConcept"("id") ON DELETE RESTRICT,
  ADD COLUMN "duplicatedFromVersion" INTEGER;
ALTER TABLE "PayrollConcept" ADD CONSTRAINT "PayrollConcept_calcFormat_check"
  CHECK ("calcFormat" IS NULL OR "calcFormat" IN ('F01','F02','F03','F04','F05','F06','F07','F08','F09','F10'));
ALTER TABLE "PayrollConcept" ADD CONSTRAINT "PayrollConcept_calcFamily_check"
  CHECK ("calcFamily" IS NULL OR "calcFamily" IN ('REMUNERACION_FIJA','REMUNERACION_OCASIONAL','REMUNERACION_CONDICIONADA','REMUNERACION_VARIABLE','NO_REMUNERACIONAL','AJUSTE_RETROACTIVO'));
ALTER TABLE "PayrollConcept" ADD CONSTRAINT "PayrollConcept_model_format_check" CHECK (NOT "isLibraryModel" OR "calcFormat" IS NOT NULL);
CREATE INDEX "PayrollConcept_duplicatedFrom_idx" ON "PayrollConcept" ("duplicatedFromId");

-- ══ 2. Candados ══════════════════════════════════════════════════════════════════════════════════
-- 2.1 Un modelo de la biblioteca es material de consulta y práctica: su fórmula llega como máximo a TESTING.
CREATE FUNCTION cthab_formula_modelo_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF NEW."status" IN ('PENDING_APPROVAL','APPROVED','ACTIVE') AND EXISTS (SELECT 1 FROM "PayrollConcept" c WHERE c."id" = NEW."conceptId" AND c."isLibraryModel") THEN
    RAISE EXCEPTION 'CTHAB: % es un modelo de la biblioteca de formatos: no se envía a aprobación ni se activa. Use «Duplicar concepto» y trabaje sobre la copia', (SELECT "code" FROM "PayrollConcept" WHERE "id" = NEW."conceptId");
  END IF;
  RETURN NEW; END $$;
CREATE TRIGGER cthab_formula_modelo_guard BEFORE INSERT OR UPDATE OF "status" ON "PayrollFormula" FOR EACH ROW EXECUTE FUNCTION cthab_formula_modelo_guard();

-- 2.2 La identidad y la clasificación legal de un modelo no se alteran y el modelo no se borra.
CREATE FUNCTION cthab_concepto_modelo_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."isLibraryModel" THEN RAISE EXCEPTION 'CTHAB: un modelo de la biblioteca no se elimina (%)', OLD."code"; END IF;
    RETURN OLD;
  END IF;
  IF OLD."isLibraryModel" AND (NEW."isLibraryModel" IS DISTINCT FROM OLD."isLibraryModel" OR NEW."code" IS DISTINCT FROM OLD."code"
     OR NEW."type" IS DISTINCT FROM OLD."type" OR NEW."category" IS DISTINCT FROM OLD."category"
     OR NEW."pensionTaxable" IS DISTINCT FROM OLD."pensionTaxable" OR NEW."healthTaxable" IS DISTINCT FROM OLD."healthTaxable"
     OR NEW."afcTaxable" IS DISTINCT FROM OLD."afcTaxable" OR NEW."incomeTaxable" IS DISTINCT FROM OLD."incomeTaxable"
     OR NEW."calcFormat" IS DISTINCT FROM OLD."calcFormat" OR NEW."calcFamily" IS DISTINCT FROM OLD."calcFamily") THEN
    RAISE EXCEPTION 'CTHAB: la identidad y la clasificación legal del modelo % están protegidas', OLD."code";
  END IF;
  IF NOT OLD."isLibraryModel" AND NEW."isLibraryModel" THEN RAISE EXCEPTION 'CTHAB: un concepto existente no se convierte en modelo de la biblioteca'; END IF;
  RETURN NEW; END $$;
CREATE TRIGGER cthab_concepto_modelo_guard BEFORE UPDATE OR DELETE ON "PayrollConcept" FOR EACH ROW EXECUTE FUNCTION cthab_concepto_modelo_guard();

-- 2.3 Novedades: un modelo de la biblioteca no recibe novedades reales (solo se practica en el simulador, con novedades
--     en memoria); y una novedad de un concepto que exige documento no se aprueba sin su respaldo.
CREATE FUNCTION cthab_novedad_documento_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF EXISTS (SELECT 1 FROM "PayrollConcept" c WHERE c."id" = NEW."conceptId" AND c."isLibraryModel") THEN
    RAISE EXCEPTION 'CTHAB: un modelo de la biblioteca de formatos no recibe novedades reales: practique en el simulador o duplíquelo';
  END IF;
  IF NEW."status" = 'APPROVED' AND coalesce(btrim(NEW."documentReference"), '') = ''
     AND EXISTS (SELECT 1 FROM "PayrollConcept" c WHERE c."id" = NEW."conceptId" AND c."requiresDocument") THEN
    RAISE EXCEPTION 'CTHAB: el concepto exige el documento de respaldo (N° de boleta, factura o comprobante) para aprobar la novedad';
  END IF;
  RETURN NEW; END $$;
CREATE TRIGGER cthab_novedad_documento_guard BEFORE INSERT OR UPDATE ON "PayrollInput" FOR EACH ROW EXECUTE FUNCTION cthab_novedad_documento_guard();

-- ══ 3. Datos de la biblioteca ═══════════════════════════════════════════════════════════════════
-- La creación es una función idempotente: la invoca esta migración (base existente) y el seed (instalación nueva, donde
-- los regímenes se crean después de las migraciones). Sin el régimen CODIGO_TRABAJO, queda pendiente sin fallar.
CREATE FUNCTION cthab_crear_biblioteca() RETURNS text LANGUAGE plpgsql AS $$
DECLARE ct TEXT;
BEGIN
  SELECT "id" INTO ct FROM "LaborRegime" WHERE "code" = 'CODIGO_TRABAJO';
  IF ct IS NULL THEN RETURN 'pendiente: no existe el régimen CODIGO_TRABAJO (el seed la creará)'; END IF;
  IF EXISTS (SELECT 1 FROM "PayrollConcept" WHERE "isLibraryModel") THEN RETURN 'ya existe'; END IF;

  -- Parámetro del F06 (porcentaje de comisión) y tabla de tramos del F07, con vigencia.
  INSERT INTO "PayrollParameter" ("id","code","name","description","isActive","updatedAt") VALUES
    ('cthab-par-f06', 'MOD_F06_COMISION_PCT', 'Modelo F06 · Porcentaje de comisión por ventas', 'Parámetro del modelo F06 (biblioteca de formatos). Porcentaje sobre el monto vendido informado en la novedad.', true, CURRENT_TIMESTAMP);
  INSERT INTO "PayrollParameterValue" ("id","parameterId","value","effectiveFrom") VALUES ('cthab-par-f06-v1', 'cthab-par-f06', 3, '2026-01-01');
  INSERT INTO "PayrollTable" ("id","code","name","isActive","updatedAt") VALUES
    ('cthab-tab-f07', 'MOD_F07_TRAMOS_PRODUCTIVIDAD', 'Modelo F07 · Tramos del bono de productividad (unidades → monto)', true, CURRENT_TIMESTAMP);
  INSERT INTO "PayrollTableRow" ("id","tableId","fromValue","toValue","resultValue","effectiveFrom") VALUES
    ('cthab-tab-f07-1', 'cthab-tab-f07',   0,   99.9999,      0, '2026-01-01'),
    ('cthab-tab-f07-2', 'cthab-tab-f07', 100,  149.9999,  30000, '2026-01-01'),
    ('cthab-tab-f07-3', 'cthab-tab-f07', 150,  199.9999,  60000, '2026-01-01'),
    ('cthab-tab-f07-4', 'cthab-tab-f07', 200,      NULL, 100000, '2026-01-01');

  -- Diez conceptos modelo (haberes del Código del Trabajo).
  INSERT INTO "PayrollConcept" ("id","code","name","type","category","isSystem","dataClassCode","description","isActive","inputMode","calculationMode","allowsManualInput",
     "pensionTaxable","healthTaxable","afcTaxable","incomeTaxable","periodicity","benefitOrigin","legalInstrument","responsible","calcFamily","calcFormat","isLibraryModel","requiresDocument","createdBy","updatedBy") VALUES
  ('cthab-mod-f01','MOD_F01_ASIG_RESPONSABILIDAD','Modelo F01 · Asignación de responsabilidad (monto fijo mensual)','EARNING','TAXABLE',false,NULL,
   'F01 monto fijo mensual. Fórmula MONTO_BASE (monto fijo), proporcional a los días trabajados.',true,'NONE','FORMULA',false,true,true,true,true,'MENSUAL','CONTRACTUAL',
   'Remuneración (art. 41 CT): imponible (DL 3.500 art. 14) y tributable (LIR art. 42 N°1). LRE propuesto 2111 (pendiente).','Biblioteca CT-HAB-01','REMUNERACION_FIJA','F01',true,false,'migracion','migracion'),
  ('cthab-mod-f02','MOD_F02_AGUINALDO_NAVIDAD','Modelo F02 · Aguinaldo de Navidad (monto fijo por evento)','EARNING','TAXABLE',false,'HAB',
   'F02 monto fijo por evento. Cada novedad aprobada del evento paga MONTO_BASE; no se proporciona.',true,'LOGICAL','FORMULA',true,true,true,true,true,'EVENTUAL','POLITICA_INSTITUCIONAL',
   'Remuneración ocasional (art. 41 CT): imponible y tributable; por ser ocasional no integra la base de subsidios (DFL 44 art. 10). LRE propuesto 2110 (pendiente).','Biblioteca CT-HAB-01','REMUNERACION_OCASIONAL','F02',true,false,'migracion','migracion'),
  ('cthab-mod-f03','MOD_F03_BONO_ASISTENCIA','Modelo F03 · Bono de asistencia (monto fijo condicionado)','EARNING','TAXABLE',false,'ASI',
   'F03 monto fijo condicionado: paga MONTO_BASE solo si el período no registra ausencias ni atrasos (declaración de asistencia).',true,'NONE','FORMULA',false,true,true,true,true,'MENSUAL','CONTRACTUAL',
   'Remuneración (art. 41 CT) condicionada a la asistencia: imponible y tributable. LRE propuesto 2113 (pendiente).','Biblioteca CT-HAB-01','REMUNERACION_CONDICIONADA','F03',true,false,'migracion','migracion'),
  ('cthab-mod-f04','MOD_F04_BONO_UNIDAD_PRODUCIDA','Modelo F04 · Bono por unidad producida (cantidad × tarifa)','EARNING','TAXABLE',false,'HAB',
   'F04 cantidad × tarifa: CANTIDAD de unidades informada en la novedad × MONTO_BASE (tarifa por unidad).',true,'QUANTITY','FORMULA',true,true,true,true,true,'MENSUAL','CONTRACTUAL',
   'Remuneración variable por trato (art. 42 CT): imponible y tributable. Revisar semana corrida (art. 45). LRE propuesto 2112 (pendiente).','Biblioteca CT-HAB-01','REMUNERACION_VARIABLE','F04',true,false,'migracion','migracion'),
  ('cthab-mod-f05','MOD_F05_ASIG_RESPONSABILIDAD_PCT','Modelo F05 · Asignación de responsabilidad porcentual (base × %)','EARNING','TAXABLE',false,NULL,
   'F05 base × porcentaje: MONTO_BASE = % del sueldo base pactado (reajustabilidad «Porcentaje del sueldo base»), proporcional a los días trabajados.',true,'NONE','FORMULA',false,true,true,true,true,'MENSUAL','CONTRACTUAL',
   'Remuneración (art. 41 CT): imponible y tributable. LRE propuesto 2111 (pendiente).','Biblioteca CT-HAB-01','REMUNERACION_FIJA','F05',true,false,'migracion','migracion'),
  ('cthab-mod-f06','MOD_F06_COMISION_VENTAS','Modelo F06 · Comisión por ventas (monto comercial × comisión)','EARNING','TAXABLE',false,'HAB',
   'F06 monto comercial × comisión: MONTO_IMPUTADO (ventas de la novedad) × MOD_F06_COMISION_PCT / 100.',true,'AMOUNT','FORMULA',true,true,true,true,true,'MENSUAL','CONTRACTUAL',
   'Comisión (art. 42 letra c CT): remuneración imponible y tributable. Revisar semana corrida (art. 45). LRE propuesto 2103 (pendiente).','Biblioteca CT-HAB-01','REMUNERACION_VARIABLE','F06',true,false,'migracion','migracion'),
  ('cthab-mod-f07','MOD_F07_BONO_PRODUCTIVIDAD','Modelo F07 · Bono de productividad (escala de tramos)','EARNING','TAXABLE',false,'HAB',
   'F07 escala de tramos: LOOKUP(MOD_F07_TRAMOS_PRODUCTIVIDAD, CANTIDAD) — el monto depende del tramo en que cae la cantidad informada.',true,'QUANTITY','FORMULA',true,true,true,true,true,'MENSUAL','CONTRACTUAL',
   'Remuneración variable (art. 41 CT): imponible y tributable. Revisar semana corrida (art. 45). LRE propuesto 2113 (pendiente).','Biblioteca CT-HAB-01','REMUNERACION_VARIABLE','F07',true,false,'migracion','migracion'),
  ('cthab-mod-f08','MOD_F08_BONO_DIARIO_FAENA','Modelo F08 · Bono diario de faena (días × valor diario)','EARNING','TAXABLE',false,'HAB',
   'F08 días reconocidos × valor diario: MIN(CANTIDAD, DIAS_MES) × MONTO_BASE (valor diario).',true,'QUANTITY','FORMULA',true,true,true,true,true,'MENSUAL','CONTRACTUAL',
   'Remuneración variable (art. 41 CT): imponible y tributable. Revisar semana corrida (art. 45). LRE propuesto 2113 (pendiente).','Biblioteca CT-HAB-01','REMUNERACION_VARIABLE','F08',true,false,'migracion','migracion'),
  ('cthab-mod-f09','MOD_F09_REEMBOLSO_GASTOS','Modelo F09 · Reembolso de gastos laborales (documentado, con tope)','EARNING','NON_TAXABLE',false,'HAB',
   'F09 reembolso documentado sujeto a límite: MIN(MONTO_IMPUTADO, MONTO_BASE) con MONTO_BASE = tope en UF. La novedad exige documento de respaldo.',true,'AMOUNT','FORMULA',true,false,false,false,false,'EVENTUAL','POLITICA_INSTITUCIONAL',
   'No remuneracional: devolución de gastos por causa del trabajo (art. 41 inc. 2 CT); no imponible ni tributable mientras sea razonable y esté acreditada. LRE propuesto 2306 (pendiente).','Biblioteca CT-HAB-01','NO_REMUNERACIONAL','F09',true,true,'migracion','migracion'),
  ('cthab-mod-f10','MOD_F10_DIFERENCIA_RETRO_SUELDO','Modelo F10 · Diferencia retroactiva de sueldo (correcto − pagado)','EARNING','TAXABLE',false,'HAB',
   'F10 diferencia: MAX(0, CANTIDAD × VALOR_UNITARIO − MONTO_IMPUTADO) = meses × valor correcto − total pagado.',true,'AMOUNT','FORMULA',true,true,true,true,true,'EVENTUAL','CONTRACTUAL',
   'Remuneración retroactiva: imponible y tributable, POR VALIDAR. Para meses ya cerrados GPR usa la nómina de corrección (cotización e impuesto del mes devengado, LIR art. 46). LRE pendiente.','Biblioteca CT-HAB-01','AJUSTE_RETROACTIVO','F10',true,false,'migracion','migracion');

  INSERT INTO "PayrollConceptLaborRegime" ("id","conceptId","laborRegimeId","effectiveFrom","isActive")
    SELECT 'cthab-reg-' || right(c."id", 3), c."id", ct, '2026-01-01', true FROM "PayrollConcept" c WHERE c."id" LIKE 'cthab-mod-f%';

  -- Versión 1 de cada fórmula, en BORRADOR, limitada al régimen Código del Trabajo (cobertura y versión).
  INSERT INTO "PayrollFormula" ("id","conceptId","version","formulaExpression","laborRegimeId","priority","effectiveFrom","status","createdBy","updatedAt",
     "conditions","coverage","adjustment","rounding","dependsOn","proportional","notes","segmentation","stage") VALUES
  ('cthab-frm-f01','cthab-mod-f01',1,'MONTO_BASE',ct,500,'2026-01-01','DRAFT','migracion',CURRENT_TIMESTAMP,
   '[]'::jsonb, jsonb_build_object('laborRegimeIds', jsonb_build_array(ct)), '{"mode":"FIXED","amount":50000}'::jsonb,'PESO','{}',true,
   'Modelo F01: monto fijo mensual de $50.000 proporcional a los días trabajados.','PROPORCIONAL_SEGMENTO','PRE'),
  ('cthab-frm-f02','cthab-mod-f02',1,'MONTO_BASE',ct,500,'2026-01-01','DRAFT','migracion',CURRENT_TIMESTAMP,
   '[]'::jsonb, jsonb_build_object('laborRegimeIds', jsonb_build_array(ct)), '{"mode":"FIXED","amount":60000}'::jsonb,'PESO','{}',false,
   'Modelo F02: $60.000 por cada evento aprobado (novedad Sí). Sin proporcionalidad.','OCURRENCIA','PRE'),
  ('cthab-frm-f03','cthab-mod-f03',1,'MONTO_BASE',ct,500,'2026-01-01','DRAFT','migracion',CURRENT_TIMESTAMP,
   '[{"code":"SIN_AUSENCIAS","label":"Sin días de ausencia en el período","expression":"DIAS_AUSENCIA(PERIODO) = 0"},{"code":"SIN_ATRASOS","label":"Sin minutos de atraso en el período","expression":"MINUTOS_ATRASO(PERIODO) = 0"}]'::jsonb,
   jsonb_build_object('laborRegimeIds', jsonb_build_array(ct)), '{"mode":"FIXED","amount":30000}'::jsonb,'PESO','{}',false,
   'Modelo F03: $30.000 si el mes no registra ausencias ni atrasos. Todo o nada (sin proporcionalidad).','NO_AFECTADO','PRE'),
  ('cthab-frm-f04','cthab-mod-f04',1,'CANTIDAD * MONTO_BASE',ct,500,'2026-01-01','DRAFT','migracion',CURRENT_TIMESTAMP,
   '[]'::jsonb, jsonb_build_object('laborRegimeIds', jsonb_build_array(ct)), '{"mode":"FIXED","amount":1500}'::jsonb,'PESO','{}',false,
   'Modelo F04: unidades informadas × $1.500 por unidad.','OCURRENCIA','PRE'),
  ('cthab-frm-f05','cthab-mod-f05',1,'MONTO_BASE',ct,500,'2026-01-01','DRAFT','migracion',CURRENT_TIMESTAMP,
   '[]'::jsonb, jsonb_build_object('laborRegimeIds', jsonb_build_array(ct)), '{"mode":"PERCENT_SUELDO","amount":10}'::jsonb,'PESO','{}',true,
   'Modelo F05: 10 % del sueldo base pactado, proporcional a los días trabajados.','PROPORCIONAL_SEGMENTO','PRE'),
  ('cthab-frm-f06','cthab-mod-f06',1,'MONTO_IMPUTADO * MOD_F06_COMISION_PCT / 100',ct,500,'2026-01-01','DRAFT','migracion',CURRENT_TIMESTAMP,
   '[]'::jsonb, jsonb_build_object('laborRegimeIds', jsonb_build_array(ct)), NULL,'PESO','{}',false,
   'Modelo F06: ventas informadas × 3 % (parámetro MOD_F06_COMISION_PCT, con vigencia).','OCURRENCIA','PRE'),
  ('cthab-frm-f07','cthab-mod-f07',1,'LOOKUP(MOD_F07_TRAMOS_PRODUCTIVIDAD, CANTIDAD)',ct,500,'2026-01-01','DRAFT','migracion',CURRENT_TIMESTAMP,
   '[]'::jsonb, jsonb_build_object('laborRegimeIds', jsonb_build_array(ct)), NULL,'PESO','{}',false,
   'Modelo F07: 0–99 → $0; 100–149 → $30.000; 150–199 → $60.000; 200 o más → $100.000 (tabla MOD_F07_TRAMOS_PRODUCTIVIDAD).','OCURRENCIA','PRE'),
  ('cthab-frm-f08','cthab-mod-f08',1,'MIN(CANTIDAD, DIAS_MES) * MONTO_BASE',ct,500,'2026-01-01','DRAFT','migracion',CURRENT_TIMESTAMP,
   '[]'::jsonb, jsonb_build_object('laborRegimeIds', jsonb_build_array(ct)), '{"mode":"FIXED","amount":8000}'::jsonb,'PESO','{}',false,
   'Modelo F08: días de faena reconocidos (máximo 30) × $8.000 diarios.','OCURRENCIA','PRE'),
  ('cthab-frm-f09','cthab-mod-f09',1,'MIN(MONTO_IMPUTADO, MONTO_BASE)',ct,500,'2026-01-01','DRAFT','migracion',CURRENT_TIMESTAMP,
   '[]'::jsonb, jsonb_build_object('laborRegimeIds', jsonb_build_array(ct)), '{"mode":"UF","amount":3}'::jsonb,'PESO','{}',false,
   'Modelo F09: reembolsa el gasto documentado con tope de 3 UF por novedad.','OCURRENCIA','PRE'),
  ('cthab-frm-f10','cthab-mod-f10',1,'MAX(0, CANTIDAD * VALOR_UNITARIO - MONTO_IMPUTADO)',ct,500,'2026-01-01','DRAFT','migracion',CURRENT_TIMESTAMP,
   '[]'::jsonb, jsonb_build_object('laborRegimeIds', jsonb_build_array(ct)), NULL,'PESO','{}',false,
   'Modelo F10: CANTIDAD = meses; VALOR_UNITARIO = sueldo mensual correcto; MONTO_IMPUTADO = total pagado en esos meses.','OCURRENCIA','PRE');
  RETURN 'creada';
END $$;

SELECT cthab_crear_biblioteca();
