-- ASF-04: fuente de pago única por colaborador y mes; conviviente civil como causante (Circular SUSESO 3882).

-- 1) Condiciones que acreditan al conviviente civil: AUC vigente (Registro Civil) y embarazo (quinto mes).
ALTER TABLE "gp_carga_condicion" DROP CONSTRAINT "gp_carga_condicion_kind_check";
ALTER TABLE "gp_carga_condicion" ADD CONSTRAINT "gp_carga_condicion_kind_check" CHECK ("kind" IN ('ESTUDIANTE', 'INVALIDEZ', 'VIVIR_A_EXPENSAS', 'TRAMO', 'AUC_VIGENTE', 'EMBARAZO'));

-- 2) Código 15 «Conviviente» (Circular SUSESO 3882, 25-09-2025, vigente desde el 01-10-2025; reconocimientos no anteriores a esa fecha).
INSERT INTO "af_catalogo"("catalogType", code, name, "siagfCode", "validFrom", "validTo", validated, "legalBasis", attributes, "createdBy") VALUES
 ('TIPO_CAUSANTE', '15', 'Conviviente civil', '15', '2025-10-01', NULL, true,
  'Circular SUSESO 3882 (25-09-2025), vigente 01-10-2025: AUC vigente, a expensas del beneficiario y renta < 50 % IMM (art. 5 DFL 150). Duplo con invalidez (4.2.3 Circ. 3844). Maternal con 5.º mes de embarazo: por analogía con código 22, por confirmar.',
  '{"relationships":["CONV_CIVIL"],"valuation":"SIMPLE","valuations":["SIMPLE","DUPLO","MATERNAL"],"benefit":"ASIGNACION_FAMILIAR","benefitByValuation":{"MATERNAL":"ASIGNACION_MATERNAL"},"requires":"AUC_VIGENTE","requiresByValuation":{"DUPLO":"INVALIDEZ","MATERNAL":"EMBARAZO"}}',
  'migracion-asf-04')
ON CONFLICT ("catalogType", code, version) DO NOTHING;

UPDATE "af_catalogo" SET name = 'Conviviente civil', "legalBasis" = 'Ley 20.830 (Acuerdo de Unión Civil). Causante desde el 01-10-2025 (Circular SUSESO 3882, código 15); antes de esa fecha solo el hijo del otro conviviente (códigos 29, 30, 31 y 36)'
 WHERE "catalogType" = 'PARENTESCO' AND code = 'CONV_CIVIL';

-- 3) Dos fuentes no pagan el mismo mes normal del colaborador (CCAF importado vs. determinación GPR/IPS).
CREATE OR REPLACE FUNCTION family_payment_single_source() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE other text;
BEGIN
  IF NEW.status <> 'APROBADO' OR NEW."movementType" <> 'NORMAL' THEN RETURN NEW; END IF;
  SELECT p.source INTO other FROM "af_pago_autorizado" p
   WHERE p."employeeId" = NEW."employeeId" AND p."originPeriod" = NEW."originPeriod" AND p.status = 'APROBADO' AND p."movementType" = 'NORMAL' AND p.id <> NEW.id
     AND (p.source <> NEW.source OR NEW.source = 'IPS_DIRECTO')
   LIMIT 1;
  IF other IS NOT NULL THEN
    RAISE EXCEPTION 'ASF_GUARD: ya existe un pago mensual aprobado (fuente %) para el colaborador y período %: dos fuentes no pagan el mismo beneficio', other, NEW."originPeriod";
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS af_pago_fuente_unica ON "af_pago_autorizado";
CREATE TRIGGER af_pago_fuente_unica BEFORE INSERT ON "af_pago_autorizado" FOR EACH ROW EXECUTE FUNCTION family_payment_single_source();
