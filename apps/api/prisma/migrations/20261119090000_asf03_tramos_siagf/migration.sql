-- ASF-03: cierre normativo de Asignación Familiar.
-- 1) Catálogo con atributos (semestre de ingresos de cada período de tramo; reglas de cada tipo de causante).
-- 2) Tipos de causante con los códigos SIAGF del Anexo N°1 de la Circular SUSESO 3844 (28-11-2024),
--    separados del parentesco familiar; relación parentesco → causantes admitidos.
-- 3) Retroactivos: monto original, ajuste, autorización y respaldo.
-- 4) Tramos oficiales SUSESO versionados (al final).
-- No modifica liquidaciones ni pagos.

ALTER TABLE "af_catalogo" ADD COLUMN "attributes" JSONB;

-- Los códigos provisionales de letras (ASF-02, "por verificar") se reemplazan por los SIAGF oficiales.
-- Solo se eliminan si ningún reconocimiento los usa (en la base real no había reconocimientos).
DELETE FROM "af_catalogo" c WHERE c."catalogType" = 'TIPO_CAUSANTE' AND c.code ~ '^[A-Z]{2}$'
  AND NOT EXISTS (SELECT 1 FROM "gp_carga_reconocimiento" r WHERE r."causanteTypeCode" = c.code);

INSERT INTO "af_catalogo"("catalogType", code, name, "siagfCode", "validFrom", "validTo", validated, "legalBasis", attributes, "createdBy") VALUES
 ('TIPO_CAUSANTE', '01', 'Cónyuge (mujer)', '01', '1900-01-01', '2022-03-09', true, 'Circular SUSESO 3844, Anexo N°1. Histórico: desde el 10-03-2022 (Ley 21.400) se usa el código 12 Cónyuge', '{"relationships":["CONYUGE"],"valuation":"SIMPLE","benefit":"ASIGNACION_FAMILIAR"}', 'migracion-asf-03'),
 ('TIPO_CAUSANTE', '02', 'Cónyuge (inválido)', '02', '1900-01-01', NULL, true, 'Circular SUSESO 3844, Anexo N°1', '{"relationships":["CONYUGE"],"valuation":"DUPLO","benefit":"ASIGNACION_FAMILIAR","requires":"INVALIDEZ"}', 'migracion-asf-03'),
 ('TIPO_CAUSANTE', '03', 'Cónyuge (varón)', '03', '1900-01-01', '2022-03-09', true, 'Circular SUSESO 3844, Anexo N°1. Histórico: desde el 10-03-2022 (Ley 21.400) se usa el código 12 Cónyuge', '{"relationships":["CONYUGE"],"valuation":"SIMPLE","benefit":"ASIGNACION_FAMILIAR"}', 'migracion-asf-03'),
 ('TIPO_CAUSANTE', '04', 'Hijo, incluido el adoptado y el hijastro, menor o igual a 18 años', '04', '1900-01-01', NULL, true, 'Circular SUSESO 3844, Anexo N°1', '{"relationships":["HIJO","HIJASTRO"],"valuation":"SIMPLE","benefit":"ASIGNACION_FAMILIAR","maxAge":18}', 'migracion-asf-03'),
 ('TIPO_CAUSANTE', '05', 'Hijo, incluido el adoptado y el hijastro, inválido sin límite de edad', '05', '1900-01-01', NULL, true, 'Circular SUSESO 3844, Anexo N°1', '{"relationships":["HIJO","HIJASTRO"],"valuation":"DUPLO","benefit":"ASIGNACION_FAMILIAR","requires":"INVALIDEZ"}', 'migracion-asf-03'),
 ('TIPO_CAUSANTE', '06', 'Hijo, incluido el adoptado y el hijastro, entre 18 y 24 años (estudiante)', '06', '1900-01-01', NULL, true, 'Circular SUSESO 3844, Anexo N°1', '{"relationships":["HIJO","HIJASTRO"],"valuation":"SIMPLE","benefit":"ASIGNACION_FAMILIAR","requires":"ESTUDIANTE"}', 'migracion-asf-03'),
 ('TIPO_CAUSANTE', '07', 'Nietos y bisnietos hasta 18 años, huérfanos de padre y madre o abandonados', '07', '1900-01-01', NULL, true, 'Circular SUSESO 3844, Anexo N°1', '{"relationships":["NIETO","BISNIETO"],"valuation":"SIMPLE","benefit":"ASIGNACION_FAMILIAR","maxAge":18}', 'migracion-asf-03'),
 ('TIPO_CAUSANTE', '08', 'Nietos y bisnietos inválidos sin límite de edad, huérfanos o abandonados', '08', '1900-01-01', NULL, true, 'Circular SUSESO 3844, Anexo N°1', '{"relationships":["NIETO","BISNIETO"],"valuation":"DUPLO","benefit":"ASIGNACION_FAMILIAR","requires":"INVALIDEZ"}', 'migracion-asf-03'),
 ('TIPO_CAUSANTE', '09', 'Madre viuda', '09', '1900-01-01', NULL, true, 'Circular SUSESO 3844, Anexo N°1', '{"relationships":["MADRE_VIU"],"valuation":"SIMPLE","benefit":"ASIGNACION_FAMILIAR"}', 'migracion-asf-03'),
 ('TIPO_CAUSANTE', '10', 'Ascendiente mayor de 65 años', '10', '1900-01-01', NULL, true, 'Circular SUSESO 3844, Anexo N°1', '{"relationships":["ASCEND"],"valuation":"SIMPLE","benefit":"ASIGNACION_FAMILIAR","minAge":65}', 'migracion-asf-03'),
 ('TIPO_CAUSANTE', '11', 'Ascendiente inválido sin límite de edad', '11', '1900-01-01', NULL, true, 'Circular SUSESO 3844, Anexo N°1', '{"relationships":["ASCEND"],"valuation":"DUPLO","benefit":"ASIGNACION_FAMILIAR","requires":"INVALIDEZ"}', 'migracion-asf-03'),
 ('TIPO_CAUSANTE', '12', 'Cónyuge', '12', '2022-03-10', NULL, true, 'Circular SUSESO 3844, Anexo N°1 (certificado de matrimonio desde el 10-03-2022)', '{"relationships":["CONYUGE"],"valuation":"SIMPLE","benefit":"ASIGNACION_FAMILIAR"}', 'migracion-asf-03'),
 ('TIPO_CAUSANTE', '17', 'Nietos y bisnietos huérfanos o abandonados entre 18 y 24 años (estudiante)', '17', '1900-01-01', NULL, true, 'Circular SUSESO 3844, Anexo N°1', '{"relationships":["NIETO","BISNIETO"],"valuation":"SIMPLE","benefit":"ASIGNACION_FAMILIAR","requires":"ESTUDIANTE"}', 'migracion-asf-03'),
 ('TIPO_CAUSANTE', '18', 'Niños huérfanos o abandonados menores de 18 años al cuidado de una institución', '18', '1900-01-01', NULL, true, 'Circular SUSESO 3844, Anexo N°1', '{"relationships":["MENOR_CARG"],"valuation":"SIMPLE","benefit":"ASIGNACION_FAMILIAR","maxAge":18}', 'migracion-asf-03'),
 ('TIPO_CAUSANTE', '19', 'Niños huérfanos o abandonados entre 18 y 24 años (estudiante) al cuidado de una institución', '19', '1900-01-01', NULL, true, 'Circular SUSESO 3844, Anexo N°1', '{"relationships":["MENOR_CARG"],"valuation":"SIMPLE","benefit":"ASIGNACION_FAMILIAR","requires":"ESTUDIANTE"}', 'migracion-asf-03'),
 ('TIPO_CAUSANTE', '20', 'Niños huérfanos o abandonados inválidos al cuidado de una institución', '20', '1900-01-01', NULL, true, 'Circular SUSESO 3844, Anexo N°1', '{"relationships":["MENOR_CARG"],"valuation":"DUPLO","benefit":"ASIGNACION_FAMILIAR","requires":"INVALIDEZ"}', 'migracion-asf-03'),
 ('TIPO_CAUSANTE', '21', 'Trabajadora embarazada', '21', '1900-01-01', NULL, true, 'Circular SUSESO 3844, Anexo N°1 (asignación maternal)', '{"relationships":["PROPIO"],"valuation":"MATERNAL","benefit":"ASIGNACION_MATERNAL"}', 'migracion-asf-03'),
 ('TIPO_CAUSANTE', '22', 'Cónyuge embarazada', '22', '1900-01-01', NULL, true, 'Circular SUSESO 3844, Anexo N°1 (asignación maternal)', '{"relationships":["CONYUGE"],"valuation":"MATERNAL","benefit":"ASIGNACION_MATERNAL"}', 'migracion-asf-03'),
 ('TIPO_CAUSANTE', '26', 'Menor a cargo de persona natural por medida de protección, menor o igual a 18 años', '26', '1900-01-01', NULL, true, 'Circular SUSESO 3844, Anexo N°1', '{"relationships":["MENOR_CARG"],"valuation":"SIMPLE","benefit":"ASIGNACION_FAMILIAR","maxAge":18}', 'migracion-asf-03'),
 ('TIPO_CAUSANTE', '27', 'Menor a cargo de persona natural por medida de protección, inválido de cualquier edad', '27', '1900-01-01', NULL, true, 'Circular SUSESO 3844, Anexo N°1', '{"relationships":["MENOR_CARG"],"valuation":"DUPLO","benefit":"ASIGNACION_FAMILIAR","requires":"INVALIDEZ"}', 'migracion-asf-03'),
 ('TIPO_CAUSANTE', '28', 'Menor a cargo de persona natural por medida de protección, entre 18 y 24 años (estudiante)', '28', '1900-01-01', NULL, true, 'Circular SUSESO 3844, Anexo N°1', '{"relationships":["MENOR_CARG"],"valuation":"SIMPLE","benefit":"ASIGNACION_FAMILIAR","requires":"ESTUDIANTE"}', 'migracion-asf-03'),
 ('TIPO_CAUSANTE', '29', 'Hijo del otro conviviente civil, menor o igual a 18 años', '29', '1900-01-01', NULL, true, 'Circular SUSESO 3844, Anexo N°1 (acuerdo de unión civil con el progenitor)', '{"relationships":["HIJO_CONV"],"valuation":"SIMPLE","benefit":"ASIGNACION_FAMILIAR","maxAge":18}', 'migracion-asf-03'),
 ('TIPO_CAUSANTE', '30', 'Hijo del otro conviviente civil, inválido sin límite de edad', '30', '1900-01-01', NULL, true, 'Circular SUSESO 3844, Anexo N°1 (acuerdo de unión civil con el progenitor)', '{"relationships":["HIJO_CONV"],"valuation":"DUPLO","benefit":"ASIGNACION_FAMILIAR","requires":"INVALIDEZ"}', 'migracion-asf-03'),
 ('TIPO_CAUSANTE', '31', 'Hijo del otro conviviente civil, entre 18 y 24 años (estudiante)', '31', '1900-01-01', NULL, true, 'Circular SUSESO 3844, Anexo N°1 (acuerdo de unión civil con el progenitor)', '{"relationships":["HIJO_CONV"],"valuation":"SIMPLE","benefit":"ASIGNACION_FAMILIAR","requires":"ESTUDIANTE"}', 'migracion-asf-03'),
 ('TIPO_CAUSANTE', '32', 'Hijo, incluido el adoptado y el hijastro, entre 18 y 24 años (estudiante trabajador)', '32', '1900-01-01', NULL, true, 'Circular SUSESO 3844, Anexo N°1 (jornada parcial alternativa)', '{"relationships":["HIJO","HIJASTRO"],"valuation":"SIMPLE","benefit":"ASIGNACION_FAMILIAR","requires":"ESTUDIANTE"}', 'migracion-asf-03'),
 ('TIPO_CAUSANTE', '33', 'Nietos y bisnietos huérfanos o abandonados entre 18 y 24 años (estudiante trabajador)', '33', '1900-01-01', NULL, true, 'Circular SUSESO 3844, Anexo N°1 (jornada parcial alternativa)', '{"relationships":["NIETO","BISNIETO"],"valuation":"SIMPLE","benefit":"ASIGNACION_FAMILIAR","requires":"ESTUDIANTE"}', 'migracion-asf-03'),
 ('TIPO_CAUSANTE', '34', 'Niños huérfanos o abandonados entre 18 y 24 años (estudiante trabajador) al cuidado de una institución', '34', '1900-01-01', NULL, true, 'Circular SUSESO 3844, Anexo N°1 (jornada parcial alternativa)', '{"relationships":["MENOR_CARG"],"valuation":"SIMPLE","benefit":"ASIGNACION_FAMILIAR","requires":"ESTUDIANTE"}', 'migracion-asf-03'),
 ('TIPO_CAUSANTE', '35', 'Menor a cargo de persona natural (art. 29 N°4 Ley 16.618), entre 18 y 24 años (estudiante trabajador)', '35', '1900-01-01', NULL, true, 'Circular SUSESO 3844, Anexo N°1 (jornada parcial alternativa)', '{"relationships":["MENOR_CARG"],"valuation":"SIMPLE","benefit":"ASIGNACION_FAMILIAR","requires":"ESTUDIANTE"}', 'migracion-asf-03'),
 ('TIPO_CAUSANTE', '36', 'Hijo del otro conviviente civil, entre 18 y 24 años (estudiante trabajador)', '36', '1900-01-01', NULL, true, 'Circular SUSESO 3844, Anexo N°1 (jornada parcial alternativa)', '{"relationships":["HIJO_CONV"],"valuation":"SIMPLE","benefit":"ASIGNACION_FAMILIAR","requires":"ESTUDIANTE"}', 'migracion-asf-03'),
 -- Parentescos que faltaban (parentesco ≠ condición legal de causante).
 ('PARENTESCO', 'HIJO_CONV', 'Hijo del otro conviviente civil', NULL, '1900-01-01', NULL, true, 'Circular SUSESO 3844, Anexo N°1 (códigos 29, 30, 31 y 36)', NULL, 'migracion-asf-03'),
 ('PARENTESCO', 'PROPIO', 'La propia trabajadora (asignación maternal)', NULL, '1900-01-01', NULL, true, 'Circular SUSESO 3844, Anexo N°1 (código 21)', NULL, 'migracion-asf-03')
ON CONFLICT ("catalogType", code, version) DO NOTHING;

-- Conviviente civil: parentesco registrable, pero NO es causante legal de asignación familiar.
UPDATE "af_catalogo" SET name = 'Conviviente civil (no es causante de asignación familiar)', "legalBasis" = 'Circular SUSESO 3844, Anexo N°1: no existe código de causante para el conviviente civil; sí para el hijo del otro conviviente (29, 30, 31, 36)', validated = true
 WHERE "catalogType" = 'PARENTESCO' AND code = 'CONV_CIVIL';
UPDATE "af_catalogo" SET validated = true WHERE "catalogType" = 'PARENTESCO';

-- Tipos de beneficio: códigos según el orden del cuadro del Anexo (confirmar con SIAGF).
UPDATE "af_catalogo" SET "siagfCode" = '01', "legalBasis" = 'Circular SUSESO 3844, cuadro de códigos por tipo de beneficio (código por confirmar en SIAGF)' WHERE "catalogType" = 'TIPO_BENEFICIO' AND code = 'ASIGNACION_FAMILIAR';
UPDATE "af_catalogo" SET "siagfCode" = '02', "legalBasis" = 'Circular SUSESO 3844, cuadro de códigos por tipo de beneficio (código por confirmar en SIAGF)' WHERE "catalogType" = 'TIPO_BENEFICIO' AND code = 'ASIGNACION_MATERNAL';
UPDATE "af_catalogo" SET validated = true WHERE "catalogType" IN ('TIPO_VALORIZACION', 'ESTADO_RECONOCIMIENTO');

-- Retroactivos: monto original (ya aprobado para el mismo período de origen), ajuste y respaldo.
ALTER TABLE "af_pago_retroactivo_detalle"
  ADD COLUMN "originalAmount" NUMERIC(15,0) NOT NULL DEFAULT 0,
  ADD COLUMN "adjustmentAmount" NUMERIC(15,0),
  ADD COLUMN "authorizationRef" VARCHAR(200),
  ADD COLUMN "isDifference" BOOLEAN NOT NULL DEFAULT false;
UPDATE "af_pago_retroactivo_detalle" SET "adjustmentAmount" = "authorizedAmount" WHERE "adjustmentAmount" IS NULL;
ALTER TABLE "af_pago_retroactivo_detalle" ALTER COLUMN "adjustmentAmount" SET NOT NULL;
ALTER TABLE "af_pago_autorizado" ADD COLUMN "authorizationRef" VARCHAR(200);

-- ASF-03: tramos oficiales de Asignación Familiar (SUSESO, períodos 202102 a 202603) como parámetros
-- legales versionados: una versión por cambio de valor (sin repetir valores por mes), aprobadas con fuente
-- oficial. El tramo D (sobre el límite del tramo C) no tiene monto. Duplo = 2 × simple (lo aplica el cálculo).
INSERT INTO "LegalParameter"(id, "parameterCode", "parameterName", category, "numericValue", "effectiveFrom", "effectiveTo", "legalReference", version, "isActive", "scopeKey", unit, periodicity, status, "isExample",
  "sourceName", "sourceUrl", "sourceDocument", "verifiedAt", "verificationNotes", "normativeStatus", "verifiedBy", "approvedBy", "approvedAt", "approvalOrigin", "loadBatch", "createdBy", "updatedBy", "updatedAt")
SELECT gen_random_uuid()::text, v.code, v.name, 'ASIGNACION_FAMILIAR', v.value, v.f::date, v.t::date, v.law, v.version, true, 'GLOBAL', 'CLP', 'RANGE', 'APPROVED', false,
  'SUSESO — Valores de los tramos de la Asignación Familiar', 'https://www.suseso.gob.cl/606/w3-article-498133.html', v.doc, now(), 'Valores de la tabla oficial SUSESO por período (identificación y semestre de ingresos en af_catalogo PERIODO_TRAMO)', 'VERIFIED',
  'migracion-asf-03', 'migracion-asf-03', now(), 'IMPLEMENTATION_LOAD', 'ASF-03-SUSESO-2026-11-04', 'migracion-asf-03', 'migracion-asf-03', now()
FROM (VALUES
  ('ASIG_FAM_TRAMO_A_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo A', 353356, '2021-07-01', '2021-12-31', 'Ley 21.360', 1, 'Períodos SUSESO 202102'),
  ('ASIG_FAM_TRAMO_A_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo A', 366987, '2022-01-01', '2022-04-30', 'Ley 21.360', 2, 'Períodos SUSESO 202201'),
  ('ASIG_FAM_TRAMO_A_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo A', 398443, '2022-05-01', '2022-07-31', 'Ley 21.456', 3, 'Períodos SUSESO 202202, 202203'),
  ('ASIG_FAM_TRAMO_A_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo A', 419414, '2022-08-01', '2022-12-31', 'Ley 21.456', 4, 'Períodos SUSESO 202204'),
  ('ASIG_FAM_TRAMO_A_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo A', 429899, '2023-01-01', '2023-04-30', 'Ley 21.456', 5, 'Períodos SUSESO 202301'),
  ('ASIG_FAM_TRAMO_A_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo A', 515879, '2023-05-01', '2023-08-31', 'Ley 21.550', 6, 'Períodos SUSESO 202302, 202303'),
  ('ASIG_FAM_TRAMO_A_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo A', 539328, '2023-09-01', '2024-06-30', 'Ley 21.578', 7, 'Períodos SUSESO 202304'),
  ('ASIG_FAM_TRAMO_A_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo A', 586227, '2024-07-01', '2024-12-31', 'Ley 21.685', 8, 'Períodos SUSESO 202401'),
  ('ASIG_FAM_TRAMO_A_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo A', 598698, '2025-01-01', '2025-04-30', 'Ley 21.578', 9, 'Períodos SUSESO 202501'),
  ('ASIG_FAM_TRAMO_A_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo A', 620251, '2025-05-01', '2025-12-31', 'Ley 21.751', 10, 'Períodos SUSESO 202502, 202503, 202504'),
  ('ASIG_FAM_TRAMO_A_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo A', 631976, '2026-01-01', '2026-04-30', 'Ley 21.751', 11, 'Períodos SUSESO 202601'),
  ('ASIG_FAM_TRAMO_A_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo A', 649039, '2026-05-01', NULL, 'Ley 21.830', 12, 'Períodos SUSESO 202602, 202603'),
  ('ASIG_FAM_TRAMO_A_MONTO_CLP', 'Asignación familiar — monto por carga simple del tramo A', 13832, '2021-07-01', '2021-12-31', 'Ley 21.360', 1, 'Períodos SUSESO 202102'),
  ('ASIG_FAM_TRAMO_A_MONTO_CLP', 'Asignación familiar — monto por carga simple del tramo A', 14366, '2022-01-01', '2022-04-30', 'Ley 21.360', 2, 'Períodos SUSESO 202201'),
  ('ASIG_FAM_TRAMO_A_MONTO_CLP', 'Asignación familiar — monto por carga simple del tramo A', 15597, '2022-05-01', '2022-07-31', 'Ley 21.456', 3, 'Períodos SUSESO 202202, 202203'),
  ('ASIG_FAM_TRAMO_A_MONTO_CLP', 'Asignación familiar — monto por carga simple del tramo A', 16418, '2022-08-01', '2022-12-31', 'Ley 21.456', 4, 'Períodos SUSESO 202204'),
  ('ASIG_FAM_TRAMO_A_MONTO_CLP', 'Asignación familiar — monto por carga simple del tramo A', 16828, '2023-01-01', '2023-04-30', 'Ley 21.456', 5, 'Períodos SUSESO 202301'),
  ('ASIG_FAM_TRAMO_A_MONTO_CLP', 'Asignación familiar — monto por carga simple del tramo A', 20328, '2023-05-01', '2024-06-30', 'Ley 21.550 / Ley 21.578', 6, 'Períodos SUSESO 202302, 202303, 202304'),
  ('ASIG_FAM_TRAMO_A_MONTO_CLP', 'Asignación familiar — monto por carga simple del tramo A', 21243, '2024-07-01', '2025-04-30', 'Ley 21.685 / Ley 21.578', 7, 'Períodos SUSESO 202401, 202501'),
  ('ASIG_FAM_TRAMO_A_MONTO_CLP', 'Asignación familiar — monto por carga simple del tramo A', 22007, '2025-05-01', '2026-04-30', 'Ley 21.751', 8, 'Períodos SUSESO 202502, 202503, 202504, 202601'),
  ('ASIG_FAM_TRAMO_A_MONTO_CLP', 'Asignación familiar — monto por carga simple del tramo A', 22601, '2026-05-01', NULL, 'Ley 21.830', 9, 'Períodos SUSESO 202602, 202603'),
  ('ASIG_FAM_TRAMO_B_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo B', 516114, '2021-07-01', '2021-12-31', 'Ley 21.360', 1, 'Períodos SUSESO 202102'),
  ('ASIG_FAM_TRAMO_B_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo B', 536023, '2022-01-01', '2022-04-30', 'Ley 21.360', 2, 'Períodos SUSESO 202201'),
  ('ASIG_FAM_TRAMO_B_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo B', 581968, '2022-05-01', '2022-07-31', 'Ley 21.456', 3, 'Períodos SUSESO 202202, 202203'),
  ('ASIG_FAM_TRAMO_B_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo B', 612598, '2022-08-01', '2022-12-31', 'Ley 21.456', 4, 'Períodos SUSESO 202204'),
  ('ASIG_FAM_TRAMO_B_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo B', 627913, '2023-01-01', '2023-04-30', 'Ley 21.456', 5, 'Períodos SUSESO 202301'),
  ('ASIG_FAM_TRAMO_B_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo B', 753496, '2023-05-01', '2023-08-31', 'Ley 21.550', 6, 'Períodos SUSESO 202302, 202303'),
  ('ASIG_FAM_TRAMO_B_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo B', 787746, '2023-09-01', '2024-06-30', 'Ley 21.578', 7, 'Períodos SUSESO 202304'),
  ('ASIG_FAM_TRAMO_B_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo B', 856247, '2024-07-01', '2024-12-31', 'Ley 21.685', 8, 'Períodos SUSESO 202401'),
  ('ASIG_FAM_TRAMO_B_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo B', 874460, '2025-01-01', '2025-04-30', 'Ley 21.578', 9, 'Períodos SUSESO 202501'),
  ('ASIG_FAM_TRAMO_B_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo B', 905941, '2025-05-01', '2025-12-31', 'Ley 21.751', 10, 'Períodos SUSESO 202502, 202503, 202504'),
  ('ASIG_FAM_TRAMO_B_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo B', 923067, '2026-01-01', '2026-04-30', 'Ley 21.751', 11, 'Períodos SUSESO 202601'),
  ('ASIG_FAM_TRAMO_B_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo B', 947990, '2026-05-01', NULL, 'Ley 21.830', 12, 'Períodos SUSESO 202602, 202603'),
  ('ASIG_FAM_TRAMO_B_MONTO_CLP', 'Asignación familiar — monto por carga simple del tramo B', 8488, '2021-07-01', '2021-12-31', 'Ley 21.360', 1, 'Períodos SUSESO 202102'),
  ('ASIG_FAM_TRAMO_B_MONTO_CLP', 'Asignación familiar — monto por carga simple del tramo B', 8815, '2022-01-01', '2022-04-30', 'Ley 21.360', 2, 'Períodos SUSESO 202201'),
  ('ASIG_FAM_TRAMO_B_MONTO_CLP', 'Asignación familiar — monto por carga simple del tramo B', 9571, '2022-05-01', '2022-07-31', 'Ley 21.456', 3, 'Períodos SUSESO 202202, 202203'),
  ('ASIG_FAM_TRAMO_B_MONTO_CLP', 'Asignación familiar — monto por carga simple del tramo B', 10075, '2022-08-01', '2022-12-31', 'Ley 21.456', 4, 'Períodos SUSESO 202204'),
  ('ASIG_FAM_TRAMO_B_MONTO_CLP', 'Asignación familiar — monto por carga simple del tramo B', 10327, '2023-01-01', '2023-04-30', 'Ley 21.456', 5, 'Períodos SUSESO 202301'),
  ('ASIG_FAM_TRAMO_B_MONTO_CLP', 'Asignación familiar — monto por carga simple del tramo B', 12475, '2023-05-01', '2024-06-30', 'Ley 21.550 / Ley 21.578', 6, 'Períodos SUSESO 202302, 202303, 202304'),
  ('ASIG_FAM_TRAMO_B_MONTO_CLP', 'Asignación familiar — monto por carga simple del tramo B', 13036, '2024-07-01', '2025-04-30', 'Ley 21.685 / Ley 21.578', 7, 'Períodos SUSESO 202401, 202501'),
  ('ASIG_FAM_TRAMO_B_MONTO_CLP', 'Asignación familiar — monto por carga simple del tramo B', 13505, '2025-05-01', '2026-04-30', 'Ley 21.751', 8, 'Períodos SUSESO 202502, 202503, 202504, 202601'),
  ('ASIG_FAM_TRAMO_B_MONTO_CLP', 'Asignación familiar — monto por carga simple del tramo B', 13870, '2026-05-01', NULL, 'Ley 21.830', 9, 'Períodos SUSESO 202602, 202603'),
  ('ASIG_FAM_TRAMO_C_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo C', 804962, '2021-07-01', '2021-12-31', 'Ley 21.360', 1, 'Períodos SUSESO 202102'),
  ('ASIG_FAM_TRAMO_C_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo C', 836014, '2022-01-01', '2022-04-30', 'Ley 21.360', 2, 'Períodos SUSESO 202201'),
  ('ASIG_FAM_TRAMO_C_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo C', 907672, '2022-05-01', '2022-07-31', 'Ley 21.456', 3, 'Períodos SUSESO 202202, 202203'),
  ('ASIG_FAM_TRAMO_C_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo C', 955444, '2022-08-01', '2022-12-31', 'Ley 21.456', 4, 'Períodos SUSESO 202204'),
  ('ASIG_FAM_TRAMO_C_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo C', 979330, '2023-01-01', '2023-04-30', 'Ley 21.456', 5, 'Períodos SUSESO 202301'),
  ('ASIG_FAM_TRAMO_C_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo C', 1175196, '2023-05-01', '2023-08-31', 'Ley 21.550', 6, 'Períodos SUSESO 202302, 202303'),
  ('ASIG_FAM_TRAMO_C_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo C', 1228614, '2023-09-01', '2024-06-30', 'Ley 21.578', 7, 'Períodos SUSESO 202304'),
  ('ASIG_FAM_TRAMO_C_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo C', 1335450, '2024-07-01', '2024-12-31', 'Ley 21.685', 8, 'Períodos SUSESO 202401'),
  ('ASIG_FAM_TRAMO_C_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo C', 1363858, '2025-01-01', '2025-04-30', 'Ley 21.578', 9, 'Períodos SUSESO 202501'),
  ('ASIG_FAM_TRAMO_C_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo C', 1412957, '2025-05-01', '2025-12-31', 'Ley 21.751', 10, 'Períodos SUSESO 202502, 202503, 202504'),
  ('ASIG_FAM_TRAMO_C_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo C', 1439668, '2026-01-01', '2026-04-30', 'Ley 21.751', 11, 'Períodos SUSESO 202601'),
  ('ASIG_FAM_TRAMO_C_LIMITE_CLP', 'Asignación familiar — ingreso máximo del tramo C', 1478539, '2026-05-01', NULL, 'Ley 21.830', 12, 'Períodos SUSESO 202602, 202603'),
  ('ASIG_FAM_TRAMO_C_MONTO_CLP', 'Asignación familiar — monto por carga simple del tramo C', 2683, '2021-07-01', '2021-12-31', 'Ley 21.360', 1, 'Períodos SUSESO 202102'),
  ('ASIG_FAM_TRAMO_C_MONTO_CLP', 'Asignación familiar — monto por carga simple del tramo C', 2786, '2022-01-01', '2022-04-30', 'Ley 21.360', 2, 'Períodos SUSESO 202201'),
  ('ASIG_FAM_TRAMO_C_MONTO_CLP', 'Asignación familiar — monto por carga simple del tramo C', 3025, '2022-05-01', '2022-07-31', 'Ley 21.456', 3, 'Períodos SUSESO 202202, 202203'),
  ('ASIG_FAM_TRAMO_C_MONTO_CLP', 'Asignación familiar — monto por carga simple del tramo C', 3184, '2022-08-01', '2022-12-31', 'Ley 21.456', 4, 'Períodos SUSESO 202204'),
  ('ASIG_FAM_TRAMO_C_MONTO_CLP', 'Asignación familiar — monto por carga simple del tramo C', 3264, '2023-01-01', '2023-04-30', 'Ley 21.456', 5, 'Períodos SUSESO 202301'),
  ('ASIG_FAM_TRAMO_C_MONTO_CLP', 'Asignación familiar — monto por carga simple del tramo C', 3942, '2023-05-01', '2024-06-30', 'Ley 21.550 / Ley 21.578', 6, 'Períodos SUSESO 202302, 202303, 202304'),
  ('ASIG_FAM_TRAMO_C_MONTO_CLP', 'Asignación familiar — monto por carga simple del tramo C', 4119, '2024-07-01', '2025-04-30', 'Ley 21.685 / Ley 21.578', 7, 'Períodos SUSESO 202401, 202501'),
  ('ASIG_FAM_TRAMO_C_MONTO_CLP', 'Asignación familiar — monto por carga simple del tramo C', 4267, '2025-05-01', '2026-04-30', 'Ley 21.751', 8, 'Períodos SUSESO 202502, 202503, 202504, 202601'),
  ('ASIG_FAM_TRAMO_C_MONTO_CLP', 'Asignación familiar — monto por carga simple del tramo C', 4382, '2026-05-01', NULL, 'Ley 21.830', 9, 'Períodos SUSESO 202602, 202603')
) AS v(code, name, value, f, t, law, version, doc)
WHERE NOT EXISTS (SELECT 1 FROM "LegalParameter" x WHERE x."parameterCode" = v.code AND x."scopeKey" = 'GLOBAL' AND x.status <> 'ANNULLED');

-- Períodos de tramo SUSESO: identificación, vigencia, ley y semestre de ingresos aplicable.
INSERT INTO "af_catalogo"("catalogType", code, name, "siagfCode", "validFrom", "validTo", validated, "legalBasis", attributes, "createdBy") VALUES
  ('PERIODO_TRAMO', '202102', 'Tramos 202102: 2021-07-01 a 2021-12-31 — ingresos ene–jun 2021', '202102', '2021-07-01', '2021-12-31', true, 'Ley 21.360; SUSESO — Valores de los tramos de la Asignación Familiar', '{"semester":["2021-01","2021-06"],"law":"21.360"}'::jsonb, 'migracion-asf-03'),
  ('PERIODO_TRAMO', '202201', 'Tramos 202201: 2022-01-01 a 2022-04-30 — ingresos ene–jun 2021', '202201', '2022-01-01', '2022-04-30', true, 'Ley 21.360; SUSESO — Valores de los tramos de la Asignación Familiar', '{"semester":["2021-01","2021-06"],"law":"21.360"}'::jsonb, 'migracion-asf-03'),
  ('PERIODO_TRAMO', '202202', 'Tramos 202202: 2022-05-01 a 2022-06-30 — ingresos ene–jun 2021', '202202', '2022-05-01', '2022-06-30', true, 'Ley 21.456; SUSESO — Valores de los tramos de la Asignación Familiar', '{"semester":["2021-01","2021-06"],"law":"21.456"}'::jsonb, 'migracion-asf-03'),
  ('PERIODO_TRAMO', '202203', 'Tramos 202203: 2022-07-01 a 2022-07-31 — ingresos ene–jun 2022', '202203', '2022-07-01', '2022-07-31', true, 'Ley 21.456; SUSESO — Valores de los tramos de la Asignación Familiar', '{"semester":["2022-01","2022-06"],"law":"21.456"}'::jsonb, 'migracion-asf-03'),
  ('PERIODO_TRAMO', '202204', 'Tramos 202204: 2022-08-01 a 2022-12-31 — ingresos ene–jun 2022', '202204', '2022-08-01', '2022-12-31', true, 'Ley 21.456; SUSESO — Valores de los tramos de la Asignación Familiar', '{"semester":["2022-01","2022-06"],"law":"21.456"}'::jsonb, 'migracion-asf-03'),
  ('PERIODO_TRAMO', '202301', 'Tramos 202301: 2023-01-01 a 2023-04-30 — ingresos ene–jun 2022', '202301', '2023-01-01', '2023-04-30', true, 'Ley 21.456; SUSESO — Valores de los tramos de la Asignación Familiar', '{"semester":["2022-01","2022-06"],"law":"21.456"}'::jsonb, 'migracion-asf-03'),
  ('PERIODO_TRAMO', '202302', 'Tramos 202302: 2023-05-01 a 2023-06-30 — ingresos ene–jun 2022', '202302', '2023-05-01', '2023-06-30', true, 'Ley 21.550; SUSESO — Valores de los tramos de la Asignación Familiar', '{"semester":["2022-01","2022-06"],"law":"21.550"}'::jsonb, 'migracion-asf-03'),
  ('PERIODO_TRAMO', '202303', 'Tramos 202303: 2023-07-01 a 2023-08-31 — ingresos ene–jun 2023', '202303', '2023-07-01', '2023-08-31', true, 'Ley 21.550; SUSESO — Valores de los tramos de la Asignación Familiar', '{"semester":["2023-01","2023-06"],"law":"21.550"}'::jsonb, 'migracion-asf-03'),
  ('PERIODO_TRAMO', '202304', 'Tramos 202304: 2023-09-01 a 2024-06-30 — ingresos ene–jun 2023', '202304', '2023-09-01', '2024-06-30', true, 'Ley 21.578; SUSESO — Valores de los tramos de la Asignación Familiar', '{"semester":["2023-01","2023-06"],"law":"21.578"}'::jsonb, 'migracion-asf-03'),
  ('PERIODO_TRAMO', '202401', 'Tramos 202401: 2024-07-01 a 2024-12-31 — ingresos ene–jun 2024', '202401', '2024-07-01', '2024-12-31', true, 'Ley 21.685; SUSESO — Valores de los tramos de la Asignación Familiar', '{"semester":["2024-01","2024-06"],"law":"21.685"}'::jsonb, 'migracion-asf-03'),
  ('PERIODO_TRAMO', '202501', 'Tramos 202501: 2025-01-01 a 2025-04-30 — ingresos ene–jun 2024', '202501', '2025-01-01', '2025-04-30', true, 'Ley 21.578; SUSESO — Valores de los tramos de la Asignación Familiar', '{"semester":["2024-01","2024-06"],"law":"21.578"}'::jsonb, 'migracion-asf-03'),
  ('PERIODO_TRAMO', '202502', 'Tramos 202502: 2025-05-01 a 2025-06-30 — ingresos ene–jun 2024', '202502', '2025-05-01', '2025-06-30', true, 'Ley 21.751; SUSESO — Valores de los tramos de la Asignación Familiar', '{"semester":["2024-01","2024-06"],"law":"21.751"}'::jsonb, 'migracion-asf-03'),
  ('PERIODO_TRAMO', '202503', 'Tramos 202503: 2025-07-01 a 2025-11-30 — ingresos ene–jun 2025', '202503', '2025-07-01', '2025-11-30', true, 'Ley 21.751; SUSESO — Valores de los tramos de la Asignación Familiar', '{"semester":["2025-01","2025-06"],"law":"21.751"}'::jsonb, 'migracion-asf-03'),
  ('PERIODO_TRAMO', '202504', 'Tramos 202504: 2025-12-01 a 2025-12-31 — ingresos ene–jun 2025', '202504', '2025-12-01', '2025-12-31', true, 'Ley 21.751; SUSESO — Valores de los tramos de la Asignación Familiar', '{"semester":["2025-01","2025-06"],"law":"21.751"}'::jsonb, 'migracion-asf-03'),
  ('PERIODO_TRAMO', '202601', 'Tramos 202601: 2026-01-01 a 2026-04-30 — ingresos ene–jun 2025', '202601', '2026-01-01', '2026-04-30', true, 'Ley 21.751; SUSESO — Valores de los tramos de la Asignación Familiar', '{"semester":["2025-01","2025-06"],"law":"21.751"}'::jsonb, 'migracion-asf-03'),
  ('PERIODO_TRAMO', '202602', 'Tramos 202602: 2026-05-01 a 2026-06-30 — ingresos ene–jun 2025', '202602', '2026-05-01', '2026-06-30', true, 'Ley 21.830; SUSESO — Valores de los tramos de la Asignación Familiar', '{"semester":["2025-01","2025-06"],"law":"21.830"}'::jsonb, 'migracion-asf-03'),
  ('PERIODO_TRAMO', '202603', 'Tramos 202603: 2026-07-01 a sin término — ingresos ene–jun 2026', '202603', '2026-07-01', NULL, true, 'Ley 21.830; SUSESO — Valores de los tramos de la Asignación Familiar', '{"semester":["2026-01","2026-06"],"law":"21.830"}'::jsonb, 'migracion-asf-03')
ON CONFLICT ("catalogType", code, version) DO NOTHING;
