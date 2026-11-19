-- CONTAB-02 — Reglas de contabilización con lado de imputación (DEBE / HABER / SEGÚN OPERACIÓN), tipo de operación,
-- regla de importe, prioridad y condiciones; clasificación económica de las cuentas; revisión y reversa de
-- preasientos; catálogo inicial de cuentas en tránsito y asociación de los conceptos de clasificación inequívoca.
-- ADITIVA E IDEMPOTENTE. No modifica conceptos, fórmulas, parámetros legales, resultados ni procesos. No crea cuentas
-- financieras (el plan financiero definitivo de cada empleador lo registra la institución).
-- Reversión: docs/contabilidad/CONTAB-02_revertir.sql

-- ── 1. Esquema ───────────────────────────────────────────────────────────────────────────────────
ALTER TABLE "TransitAccount" ADD COLUMN IF NOT EXISTS "economicClass" VARCHAR(30);
ALTER TABLE "TransitAccount" DROP CONSTRAINT IF EXISTS "TransitAccount_economicClass_chk";
ALTER TABLE "TransitAccount" ADD CONSTRAINT "TransitAccount_economicClass_chk" CHECK ("economicClass" IS NULL OR "economicClass" IN (
  'REMUNERACION', 'INDEMNIZACION', 'AJUSTE', 'APORTE_PATRONAL', 'OBLIGACION_PREVISIONAL', 'OBLIGACION_TRIBUTARIA',
  'OBLIGACION_TERCEROS', 'RETENCION_JUDICIAL', 'LIQUIDO_POR_PAGAR', 'ANTICIPO', 'COMPENSACION'));
-- Rol de sistema adicional: saldo a cobrar al trabajador por remuneraciones pagadas en exceso (correcciones negativas).
ALTER TABLE "TransitAccount" DROP CONSTRAINT IF EXISTS "TransitAccount_systemRole_check";
ALTER TABLE "TransitAccount" ADD CONSTRAINT "TransitAccount_systemRole_check" CHECK ("systemRole" IS NULL OR "systemRole" IN ('LIQUIDO_POR_PAGAR', 'COBRO_TRABAJADOR'));

ALTER TABLE "PayrollConceptAccountRule"
  ADD COLUMN IF NOT EXISTS "side"          VARCHAR(16)   NOT NULL DEFAULT 'SEGUN_OPERACION',
  ADD COLUMN IF NOT EXISTS "operationType" VARCHAR(30),
  ADD COLUMN IF NOT EXISTS "amountRule"    VARCHAR(12)   NOT NULL DEFAULT 'TOTAL',
  ADD COLUMN IF NOT EXISTS "amountPercent" NUMERIC(7, 4) NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS "priority"      INTEGER       NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS "conditions"    JSONB         NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS "replacesRuleId" TEXT REFERENCES "PayrollConceptAccountRule"("id") ON DELETE RESTRICT;
ALTER TABLE "PayrollConceptAccountRule" DROP CONSTRAINT IF EXISTS "PayrollConceptAccountRule_side_chk";
ALTER TABLE "PayrollConceptAccountRule" ADD CONSTRAINT "PayrollConceptAccountRule_side_chk" CHECK ("side" IN ('DEBE', 'HABER', 'SEGUN_OPERACION'));
ALTER TABLE "PayrollConceptAccountRule" DROP CONSTRAINT IF EXISTS "PayrollConceptAccountRule_operation_chk";
ALTER TABLE "PayrollConceptAccountRule" ADD CONSTRAINT "PayrollConceptAccountRule_operation_chk" CHECK ("operationType" IS NULL OR "operationType" IN (
  'DEVENGO', 'AJUSTE_REGULARIZACION', 'COMPENSACION', 'DESCUENTO_LEGAL', 'RETENCION_VOLUNTARIA', 'DESCUENTO_JUDICIAL', 'APORTE_EMPLEADOR', 'ANTICIPO'));
ALTER TABLE "PayrollConceptAccountRule" DROP CONSTRAINT IF EXISTS "PayrollConceptAccountRule_amount_chk";
ALTER TABLE "PayrollConceptAccountRule" ADD CONSTRAINT "PayrollConceptAccountRule_amount_chk" CHECK (
  ("amountRule" = 'TOTAL' AND "amountPercent" = 100) OR ("amountRule" = 'PORCENTAJE' AND "amountPercent" > 0 AND "amountPercent" <= 100));
ALTER TABLE "PayrollConceptAccountRule" DROP CONSTRAINT IF EXISTS "PayrollConceptAccountRule_priority_chk";
ALTER TABLE "PayrollConceptAccountRule" ADD CONSTRAINT "PayrollConceptAccountRule_priority_chk" CHECK ("priority" BETWEEN 1 AND 999);

ALTER TABLE "PayrollJournalDraft"
  ADD COLUMN IF NOT EXISTS "journalType"     VARCHAR(10) NOT NULL DEFAULT 'NORMAL',
  ADD COLUMN IF NOT EXISTS "reversesDraftId" TEXT REFERENCES "PayrollJournalDraft"("id") ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS "periodCode"      VARCHAR(7),
  ADD COLUMN IF NOT EXISTS "reviewedBy"      VARCHAR(150),
  ADD COLUMN IF NOT EXISTS "reviewedAt"      TIMESTAMP(3);
ALTER TABLE "PayrollJournalDraft" DROP CONSTRAINT IF EXISTS "PayrollJournalDraft_status_check";
ALTER TABLE "PayrollJournalDraft" ADD CONSTRAINT "PayrollJournalDraft_status_check" CHECK ("status" IN ('BORRADOR', 'REVISADO', 'VALIDADO', 'REEMPLAZADO', 'REVERSADO'));
ALTER TABLE "PayrollJournalDraft" DROP CONSTRAINT IF EXISTS "PayrollJournalDraft_type_chk";
ALTER TABLE "PayrollJournalDraft" ADD CONSTRAINT "PayrollJournalDraft_type_chk" CHECK ("journalType" IN ('NORMAL', 'REVERSA') AND (("journalType" = 'REVERSA') = ("reversesDraftId" IS NOT NULL)));
CREATE UNIQUE INDEX IF NOT EXISTS "PayrollJournalDraft_one_reversal_key" ON "PayrollJournalDraft" ("reversesDraftId") WHERE "reversesDraftId" IS NOT NULL AND "status" <> 'REEMPLAZADO';

ALTER TABLE "PayrollJournalDraftLine"
  ADD COLUMN IF NOT EXISTS "operationType" VARCHAR(30),
  ADD COLUMN IF NOT EXISTS "resultIds"     TEXT[] NOT NULL DEFAULT '{}';

-- ── 2. Integridad ────────────────────────────────────────────────────────────────────────────────
-- 2.1 Cuenta: la clasificación económica tampoco cambia si la cuenta tiene referencias.
CREATE OR REPLACE FUNCTION contab_transit_account_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE used BOOLEAN;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CONTAB: las cuentas en tránsito no se eliminan; desactívela' USING ERRCODE = 'P0001';
  END IF;
  IF NEW."code" <> OLD."code" THEN
    RAISE EXCEPTION 'CONTAB: el código de una cuenta en tránsito no se modifica' USING ERRCODE = 'P0001';
  END IF;
  IF NEW."nature" <> OLD."nature" OR NEW."accountClass" <> OLD."accountClass" OR NEW."imputation" <> OLD."imputation"
     OR (OLD."economicClass" IS NOT NULL AND NEW."economicClass" IS DISTINCT FROM OLD."economicClass") THEN
    SELECT EXISTS (SELECT 1 FROM "PayrollConceptAccountRule" WHERE "transitAccountId" = OLD."id" OR "counterpartAccountId" = OLD."id")
        OR EXISTS (SELECT 1 FROM "TransitAccountMapping" WHERE "transitAccountId" = OLD."id")
        OR EXISTS (SELECT 1 FROM "PayrollJournalDraftLine" WHERE "transitAccountId" = OLD."id") INTO used;
    IF used THEN
      RAISE EXCEPTION 'CONTAB: la cuenta % tiene referencias: su naturaleza, tipo, imputación y clasificación económica no se modifican retroactivamente', OLD."code" USING ERRCODE = 'P0001';
    END IF;
  END IF;
  NEW."updatedAt" := CURRENT_TIMESTAMP;
  RETURN NEW;
END $$;

-- 2.2 Reglas: varias por concepto (líneas múltiples); se rechaza el duplicado exacto con vigencia traslapada.
--     Concepto, cuentas, lado, operación, importe, prioridad, condiciones e inicio de vigencia son inmutables.
CREATE OR REPLACE FUNCTION contab_concept_rule_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CONTAB: las asociaciones contables no se eliminan; ciérrelas o desactívelas' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW."conceptId" <> OLD."conceptId" OR NEW."transitAccountId" <> OLD."transitAccountId"
      OR NEW."counterpartAccountId" IS DISTINCT FROM OLD."counterpartAccountId" OR NEW."validFrom" <> OLD."validFrom"
      OR NEW."side" <> OLD."side" OR NEW."operationType" IS DISTINCT FROM OLD."operationType" OR NEW."amountRule" <> OLD."amountRule"
      OR NEW."amountPercent" <> OLD."amountPercent" OR NEW."priority" <> OLD."priority" OR NEW."conditions" <> OLD."conditions"
      OR NEW."replacesRuleId" IS DISTINCT FROM OLD."replacesRuleId") THEN
    RAISE EXCEPTION 'CONTAB: una asociación contable no se modifica retroactivamente: ciérrela y registre una nueva versión' USING ERRCODE = 'P0001';
  END IF;
  IF NEW."status" = 'ACTIVE' AND EXISTS (
    SELECT 1 FROM "PayrollConceptAccountRule" r
    WHERE r."id" <> NEW."id" AND r."status" = 'ACTIVE' AND r."conceptId" = NEW."conceptId"
      AND r."transitAccountId" = NEW."transitAccountId" AND r."counterpartAccountId" IS NOT DISTINCT FROM NEW."counterpartAccountId"
      AND r."side" = NEW."side" AND r."priority" = NEW."priority" AND r."conditions" = NEW."conditions"
      AND daterange(r."validFrom", COALESCE(r."validTo", 'infinity'::date), '[]') && daterange(NEW."validFrom", COALESCE(NEW."validTo", 'infinity'::date), '[]')
  ) THEN
    RAISE EXCEPTION 'CONTAB: ya existe la misma regla contable activa para el concepto con vigencia traslapada' USING ERRCODE = 'P0001';
  END IF;
  NEW."updatedAt" := CURRENT_TIMESTAMP;
  RETURN NEW;
END $$;

-- 2.3 Preasientos: BORRADOR → REVISADO → VALIDADO; BORRADOR/REVISADO → REEMPLAZADO; VALIDADO → REVERSADO solo con
--     su reversa validada. Un preasiento validado no se reemplaza: se reversa.
CREATE OR REPLACE FUNCTION contab_journal_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE keep TEXT[] := ARRAY['status', 'reviewedBy', 'reviewedAt', 'validatedBy', 'validatedAt', 'supersededAt'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CONTAB: los preasientos no se eliminan' USING ERRCODE = 'P0001';
  END IF;
  IF (to_jsonb(NEW) - keep) <> (to_jsonb(OLD) - keep) THEN
    RAISE EXCEPTION 'CONTAB: el contenido de un preasiento es inmutable (genere una nueva versión)' USING ERRCODE = 'P0001';
  END IF;
  IF NEW."status" <> OLD."status" AND NOT (
       (OLD."status" = 'BORRADOR' AND NEW."status" IN ('REVISADO', 'REEMPLAZADO'))
    OR (OLD."status" = 'REVISADO' AND NEW."status" IN ('VALIDADO', 'REEMPLAZADO'))
    OR (OLD."status" = 'VALIDADO' AND NEW."status" = 'REVERSADO')) THEN
    RAISE EXCEPTION 'CONTAB: transición de estado de preasiento no permitida (% → %)', OLD."status", NEW."status" USING ERRCODE = 'P0001';
  END IF;
  IF NEW."status" IN ('REVISADO', 'VALIDADO') AND NEW."status" <> OLD."status" AND NOT (NEW."readyForPosting" AND NEW."isBalanced" AND NEW."totalDebit" = NEW."totalCredit"
      AND NOT EXISTS (SELECT 1 FROM "PayrollJournalDraftLine" l WHERE l."draftId" = NEW."id" AND (l."financialAccountId" IS NULL OR l."transitAccountId" IS NULL OR l."pendingReason" IS NOT NULL))) THEN
    RAISE EXCEPTION 'CONTAB: un preasiento sin cuadratura, con inconsistencias o con líneas sin cuenta financiera válida no se revisa ni se valida' USING ERRCODE = 'P0001';
  END IF;
  IF NEW."status" = 'VALIDADO' AND NEW."status" <> OLD."status" AND (NEW."validatedBy" IS NULL OR NEW."validatedBy" = NEW."generatedBy" OR NEW."validatedBy" = NEW."reviewedBy") THEN
    RAISE EXCEPTION 'CONTAB: segregación de funciones: valida una persona distinta de quien preparó y de quien revisó' USING ERRCODE = 'P0001';
  END IF;
  IF NEW."status" = 'REVISADO' AND NEW."status" <> OLD."status" AND (NEW."reviewedBy" IS NULL OR NEW."reviewedBy" = NEW."generatedBy") THEN
    RAISE EXCEPTION 'CONTAB: segregación de funciones: revisa una persona distinta de quien preparó' USING ERRCODE = 'P0001';
  END IF;
  IF NEW."status" = 'REVERSADO' AND NOT EXISTS (SELECT 1 FROM "PayrollJournalDraft" r WHERE r."reversesDraftId" = NEW."id" AND r."status" = 'VALIDADO') THEN
    RAISE EXCEPTION 'CONTAB: un preasiento validado solo se marca reversado con su reversa validada' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

-- ── 3. Permisos y roles (segregación: administración, preparación, revisión, validación) ───────────
INSERT INTO "AccessPermission" (id, code, name, module, description, "createdAt") VALUES
('perm_contab_review', 'accounting.journal.review', 'Revisar preasientos de nómina', 'PAYROLL', 'Revisar la clasificación y cuadratura de un preasiento preparado por otra persona (control económico)', CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;

INSERT INTO "AccessRole" (id, code, name, description, "isActive", "createdAt", "updatedAt") VALUES
('role_contab_admin', 'ACCOUNTING_ADMIN', 'Administrador de cuentas contables de nómina', 'Plan de cuentas en tránsito, reglas de contabilización de conceptos y mapeo financiero por empleador', TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('role_contab_reviewer', 'ACCOUNTING_REVIEWER', 'Revisor de preasientos de nómina', 'Revisa preasientos preparados por otra persona', TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('role_contab_validator', 'ACCOUNTING_VALIDATOR', 'Validador de preasientos de nómina', 'Declara listos para contabilizar los preasientos revisados por otra persona', TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;

INSERT INTO "AccessRolePermission" ("roleId", "permissionId")
SELECT r.id, p.id FROM (VALUES
  ('ACCOUNTING_ADMIN', 'accounting.view'), ('ACCOUNTING_ADMIN', 'accounting.transit.manage'), ('ACCOUNTING_ADMIN', 'accounting.mapping.manage'),
  ('ACCOUNTING_REVIEWER', 'accounting.view'), ('ACCOUNTING_REVIEWER', 'accounting.journal.review'),
  ('ACCOUNTING_VALIDATOR', 'accounting.view'), ('ACCOUNTING_VALIDATOR', 'accounting.journal.validate'),
  -- Rol existente cuya función lo justifica: quien opera y calcula la nómina prepara sus preasientos.
  ('PAYROLL_OPERATOR', 'accounting.view'), ('PAYROLL_OPERATOR', 'accounting.journal.prepare')
) v(role, perm)
JOIN "AccessRole" r ON r.code = v.role JOIN "AccessPermission" p ON p.code = v.perm
ON CONFLICT DO NOTHING;

INSERT INTO seg_rol_incompatible (id, "roleAId", "roleBId", reason, active, "createdBy", "createdAt", "updatedAt")
SELECT 'inc_contab_' || md5(v.a || v.b), a.id, b.id, v.reason, TRUE, 'migracion:CONTAB-02', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM (VALUES
  ('PAYROLL_OPERATOR', 'ACCOUNTING_REVIEWER', 'Quien opera la nómina y prepara sus preasientos no los revisa'),
  ('PAYROLL_OPERATOR', 'ACCOUNTING_VALIDATOR', 'Quien opera la nómina y prepara sus preasientos no los valida'),
  ('ACCOUNTING_REVIEWER', 'ACCOUNTING_VALIDATOR', 'La revisión y la validación de un preasiento son funciones separadas'),
  ('ACCOUNTING_ADMIN', 'ACCOUNTING_VALIDATOR', 'Quien define cuentas y reglas contables no valida los preasientos que produce'),
  ('SYSTEM_ADMIN', 'ACCOUNTING_VALIDATOR', 'Quien administra la seguridad no valida operaciones económicas'),
  ('SYSTEM_ADMIN', 'ACCOUNTING_REVIEWER', 'Quien administra la seguridad no revisa operaciones económicas')
) v(a, b, reason)
JOIN "AccessRole" a ON a.code = v.a JOIN "AccessRole" b ON b.code = v.b
WHERE NOT EXISTS (SELECT 1 FROM seg_rol_incompatible i WHERE (i."roleAId" = a.id AND i."roleBId" = b.id) OR (i."roleAId" = b.id AND i."roleBId" = a.id));

-- ── 4. Catálogo inicial de cuentas en tránsito (cuentas técnicas internas; NO son cuentas del mayor) ─
-- Una cuenta por naturaleza contable compartida; no una por concepto.
INSERT INTO "TransitAccount" ("code", "name", "description", "nature", "accountClass", "imputation", "economicClass", "systemRole", "validFrom", "validTo", "status", "createdBy", "updatedBy")
SELECT v.code, v.name, v.descr, v.nature, v.cls, v.imp, v.econ,
       CASE WHEN v.role IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "TransitAccount" t WHERE t."systemRole" = v.role AND t."status" = 'ACTIVE') THEN v.role END,
       DATE '2026-01-01', DATE '9999-12-31', 'ACTIVE', 'parametrizacion:CONTAB-02', 'parametrizacion:CONTAB-02'
FROM (VALUES
  ('TR-REM-SUELDOS',    'Sueldos y salarios', 'Sueldo base, semana corrida y su ajuste por días de licencia (remuneración ordinaria)', 'DEUDORA', 'GASTO', 'CENTRO_COSTO', 'REMUNERACION', NULL),
  ('TR-REM-HHEE',       'Horas extraordinarias', 'Horas extraordinarias pactadas (art. 32 Código del Trabajo)', 'DEUDORA', 'GASTO', 'CENTRO_COSTO', 'REMUNERACION', NULL),
  ('TR-REM-BONOS',      'Bonificaciones, comisiones y aguinaldos', 'Remuneración variable o eventual: bonos, comisiones y aguinaldos', 'DEUDORA', 'GASTO', 'CENTRO_COSTO', 'REMUNERACION', NULL),
  ('TR-REM-GRATIF',     'Gratificaciones', 'Gratificación legal o convencional', 'DEUDORA', 'GASTO', 'CENTRO_COSTO', 'REMUNERACION', NULL),
  ('TR-REM-ASIG',       'Asignaciones imponibles', 'Asignaciones remuneracionales (p. ej., responsabilidad)', 'DEUDORA', 'GASTO', 'CENTRO_COSTO', 'REMUNERACION', NULL),
  ('TR-REM-ASIG-NOIMP', 'Asignaciones no imponibles', 'Colación y movilización (art. 41 Código del Trabajo: no constituyen remuneración)', 'DEUDORA', 'GASTO', 'CENTRO_COSTO', 'REMUNERACION', NULL),
  ('TR-REM-LICENCIAS',  'Licencias médicas de cargo del empleador', 'Remuneración de días de carencia y complemento de subsidio pagados por el empleador', 'DEUDORA', 'GASTO', 'CENTRO_COSTO', 'REMUNERACION', NULL),
  ('TR-REM-INDEMN',     'Indemnizaciones', 'Indemnizaciones por término de la relación laboral (sin conceptos de nómina asociados aún)', 'DEUDORA', 'GASTO', 'CENTRO_COSTO', 'INDEMNIZACION', NULL),
  ('TR-REM-AJUSTES',    'Ajustes y regularizaciones de remuneraciones', 'Diferencias retroactivas y regularizaciones de remuneraciones', 'DEUDORA', 'GASTO', 'CENTRO_COSTO', 'AJUSTE', NULL),
  ('TR-GTO-APORTES',    'Aportes y cotizaciones del empleador', 'Gasto por SIS, seguro de cesantía, Ley 21.735 y Ley 16.744 de cargo del empleador', 'DEUDORA', 'GASTO', 'CENTRO_COSTO', 'APORTE_PATRONAL', NULL),
  ('TR-PAS-AFP',        'AFP por pagar', 'Cotización obligatoria y comisión AFP descontadas al trabajador', 'ACREEDORA', 'PASIVO', 'EMPLEADOR', 'OBLIGACION_PREVISIONAL', NULL),
  ('TR-PAS-SALUD',      'Salud por pagar', 'Cotización de salud (Fonasa o Isapre), incluida la adicional del plan', 'ACREEDORA', 'PASIVO', 'EMPLEADOR', 'OBLIGACION_PREVISIONAL', NULL),
  ('TR-PAS-AFC',        'AFC por pagar', 'Seguro de cesantía: aporte del trabajador y del empleador', 'ACREEDORA', 'PASIVO', 'EMPLEADOR', 'OBLIGACION_PREVISIONAL', NULL),
  ('TR-PAS-APORTES',    'SIS y aportes previsionales del empleador por pagar', 'SIS y aportes de la Ley 21.735 de cargo del empleador', 'ACREEDORA', 'PASIVO', 'EMPLEADOR', 'OBLIGACION_PREVISIONAL', NULL),
  ('TR-PAS-MUTUAL',     'Mutualidad por pagar (Ley 16.744)', 'Cotizaciones básica, adicional, extraordinaria y Seguro SANNA', 'ACREEDORA', 'PASIVO', 'EMPLEADOR', 'OBLIGACION_PREVISIONAL', NULL),
  ('TR-PAS-IUT',        'Impuesto Único por pagar', 'Impuesto Único de Segunda Categoría retenido', 'ACREEDORA', 'PASIVO', 'EMPLEADOR', 'OBLIGACION_TRIBUTARIA', NULL),
  ('TR-PAS-APV',        'APV y ahorro voluntario por pagar', 'APV régimen A y B y ahorro voluntario (cuenta 2) descontados por mandato del trabajador', 'ACREEDORA', 'PASIVO', 'EMPLEADOR', 'OBLIGACION_PREVISIONAL', NULL),
  ('TR-PAS-RJ',         'Retenciones judiciales por pagar', 'Pensiones de alimentos, embargos y otras órdenes judiciales retenidas', 'ACREEDORA', 'PASIVO', 'TRABAJADOR', 'RETENCION_JUDICIAL', NULL),
  ('TR-PAS-TERCEROS',   'Préstamos y descuentos de terceros por pagar', 'Cuotas sindicales, préstamos y otros descuentos a favor de terceros', 'ACREEDORA', 'PASIVO', 'EMPLEADOR', 'OBLIGACION_TERCEROS', NULL),
  ('TR-ACT-ANTICIPOS',  'Anticipos de remuneraciones', 'Anticipos entregados al trabajador y su recuperación por descuento (sin concepto de nómina asociado aún)', 'DEUDORA', 'ACTIVO', 'TRABAJADOR', 'ANTICIPO', NULL),
  ('TR-PAS-LIQUIDO',    'Remuneraciones líquidas por pagar', 'Líquido a pagar de cada liquidación (una línea por liquidación)', 'ACREEDORA', 'PASIVO', 'TRABAJADOR', 'LIQUIDO_POR_PAGAR', 'LIQUIDO_POR_PAGAR'),
  ('TR-COMP-ASIGFAM',   'Asignación familiar por compensar', 'Pagada por cuenta del Fondo Único de Prestaciones Familiares (DFL 150) y compensada en la declaración de cotizaciones', 'DEUDORA', 'ACTIVO', 'EMPLEADOR', 'COMPENSACION', NULL),
  ('TR-COMP-SUBSIDIOS', 'Subsidios por incapacidad anticipados por recuperar', 'Subsidio anticipado por el empleador, recuperable de la entidad pagadora', 'DEUDORA', 'ACTIVO', 'TRABAJADOR', 'COMPENSACION', NULL),
  ('TR-ACT-COBRO-TRAB', 'Remuneraciones pagadas en exceso por recuperar', 'Saldo a cobrar al trabajador cuando una corrección reduce lo ya pagado (cobro registrado)', 'DEUDORA', 'ACTIVO', 'TRABAJADOR', 'COMPENSACION', 'COBRO_TRABAJADOR')
) v(code, name, descr, nature, cls, imp, econ, role)
ON CONFLICT ("code") DO NOTHING;

INSERT INTO mantenedor_auditoria (id, entity, "entityId", action, after, reason, "performedBy", "performedAt")
SELECT gen_random_uuid()::text, 'TransitAccount', t.id, 'CREACION', to_jsonb(t), 'Catálogo inicial CONTAB-02', 'parametrizacion:CONTAB-02', CURRENT_TIMESTAMP
FROM "TransitAccount" t
WHERE t."createdBy" = 'parametrizacion:CONTAB-02'
  AND NOT EXISTS (SELECT 1 FROM mantenedor_auditoria a WHERE a.entity = 'TransitAccount' AND a."entityId" = t.id AND a.action = 'CREACION');

-- ── 5. Reglas de los conceptos de clasificación inequívoca ─────────────────────────────────────────
-- Haberes: Debe a su gasto (el líquido va al Haber de líquidos por pagar, una línea por liquidación).
-- Descuentos del trabajador: Haber a la obligación correspondiente. Aportes del empleador: Debe gasto / Haber pasivo.
-- Solo para conceptos sin ninguna regla previa (no se sobrescribe configuración existente).
INSERT INTO "PayrollConceptAccountRule" ("conceptId", "transitAccountId", "counterpartAccountId", "side", "operationType", "amountRule", "amountPercent", "priority", "conditions", "validFrom", "validTo", "status", "notes", "createdBy", "updatedBy")
SELECT c.id, ta.id, cp.id, v.side, v.op, 'TOTAL', 100, 100, '{}'::jsonb, DATE '2026-01-01', DATE '9999-12-31', 'ACTIVE', v.note, 'parametrizacion:CONTAB-02', 'parametrizacion:CONTAB-02'
FROM (VALUES
  ('SUELDO_BASE', 'TR-REM-SUELDOS', NULL, 'DEBE', 'DEVENGO', 'Remuneración ordinaria'),
  ('SEMANA_CORRIDA', 'TR-REM-SUELDOS', NULL, 'DEBE', 'DEVENGO', 'Art. 45: remuneración ordinaria de domingos y festivos'),
  ('LICENCIA_MEDICA_AJUSTE', 'TR-REM-SUELDOS', NULL, 'SEGUN_OPERACION', 'DEVENGO', 'Monto negativo: reduce el sueldo por los días cubiertos por el subsidio (invierte el lado)'),
  ('HORAS_EXTRAORDINARIAS', 'TR-REM-HHEE', NULL, 'DEBE', 'DEVENGO', 'Art. 32'),
  ('1010', 'TR-REM-HHEE', NULL, 'DEBE', 'DEVENGO', 'Horas extras (N) por cantidad'),
  ('HAB_F02_AGUINALDO', 'TR-REM-BONOS', NULL, 'DEBE', 'DEVENGO', NULL),
  ('HAB_F03_BONO_ASISTENCIA', 'TR-REM-BONOS', NULL, 'DEBE', 'DEVENGO', NULL),
  ('HAB_F04_BONO_PRODUCCION', 'TR-REM-BONOS', NULL, 'DEBE', 'DEVENGO', NULL),
  ('HAB_F06_COMISION_VENTAS', 'TR-REM-BONOS', NULL, 'DEBE', 'DEVENGO', NULL),
  ('HAB_F07_BONO_PRODUCTIVIDAD', 'TR-REM-BONOS', NULL, 'DEBE', 'DEVENGO', NULL),
  ('HAB_F08_BONO_DIARIO', 'TR-REM-BONOS', NULL, 'DEBE', 'DEVENGO', NULL),
  ('GRATIFICACION', 'TR-REM-GRATIF', NULL, 'DEBE', 'DEVENGO', NULL),
  ('HAB_F01_ASIG_RESPONSABILIDAD', 'TR-REM-ASIG', NULL, 'DEBE', 'DEVENGO', NULL),
  ('HAB_F05_ASIG_RESP_PCT', 'TR-REM-ASIG', NULL, 'DEBE', 'DEVENGO', NULL),
  ('COLACION', 'TR-REM-ASIG-NOIMP', NULL, 'DEBE', 'DEVENGO', NULL),
  ('MOVILIZACION', 'TR-REM-ASIG-NOIMP', NULL, 'DEBE', 'DEVENGO', NULL),
  ('LICENCIA_MEDICA_CARENCIA', 'TR-REM-LICENCIAS', NULL, 'DEBE', 'DEVENGO', 'Días de carencia pagados por el empleador'),
  ('LICENCIA_MEDICA_COMPLEMENTO_TOPE', 'TR-REM-LICENCIAS', NULL, 'DEBE', 'DEVENGO', 'Complemento sobre el tope del subsidio'),
  ('HAB_F10_DIFERENCIA_RETRO', 'TR-REM-AJUSTES', NULL, 'DEBE', 'AJUSTE_REGULARIZACION', 'Diferencia retroactiva de sueldo'),
  ('ASIGNACION_FAMILIAR', 'TR-COMP-ASIGFAM', NULL, 'DEBE', 'COMPENSACION', 'No es gasto del empleador: se compensa en la declaración de cotizaciones'),
  ('ASIGNACION_FAMILIAR_RETROACTIVA', 'TR-COMP-ASIGFAM', NULL, 'DEBE', 'COMPENSACION', 'Idem asignación familiar'),
  ('LICENCIA_MEDICA_SUBSIDIO_ANTICIPADO', 'TR-COMP-SUBSIDIOS', NULL, 'DEBE', 'COMPENSACION', 'Recuperable de la entidad pagadora del subsidio'),
  ('AFP', 'TR-PAS-AFP', NULL, 'HABER', 'DESCUENTO_LEGAL', NULL),
  ('AFP_COMISION', 'TR-PAS-AFP', NULL, 'HABER', 'DESCUENTO_LEGAL', NULL),
  ('SALUD', 'TR-PAS-SALUD', NULL, 'HABER', 'DESCUENTO_LEGAL', NULL),
  ('SALUD_ADICIONAL', 'TR-PAS-SALUD', NULL, 'HABER', 'DESCUENTO_LEGAL', NULL),
  ('AFC', 'TR-PAS-AFC', NULL, 'HABER', 'DESCUENTO_LEGAL', 'Aporte del trabajador'),
  ('IMPUESTO_UNICO', 'TR-PAS-IUT', NULL, 'HABER', 'DESCUENTO_LEGAL', NULL),
  ('APV_A', 'TR-PAS-APV', NULL, 'HABER', 'RETENCION_VOLUNTARIA', NULL),
  ('APV_B', 'TR-PAS-APV', NULL, 'HABER', 'RETENCION_VOLUNTARIA', NULL),
  ('AHORRO_VOLUNTARIO', 'TR-PAS-APV', NULL, 'HABER', 'RETENCION_VOLUNTARIA', 'Cuenta 2'),
  ('SIN_2200', 'TR-PAS-TERCEROS', NULL, 'HABER', 'RETENCION_VOLUNTARIA', 'Cuota sindical'),
  ('RJ_PENSION_ALIMENTOS', 'TR-PAS-RJ', NULL, 'HABER', 'DESCUENTO_JUDICIAL', NULL),
  ('RJ_EMBARGO', 'TR-PAS-RJ', NULL, 'HABER', 'DESCUENTO_JUDICIAL', NULL),
  ('RJ_OTRA', 'TR-PAS-RJ', NULL, 'HABER', 'DESCUENTO_JUDICIAL', NULL),
  ('SIS_EMPLEADOR', 'TR-GTO-APORTES', 'TR-PAS-APORTES', 'DEBE', 'APORTE_EMPLEADOR', NULL),
  ('APORTE_21735_CCI', 'TR-GTO-APORTES', 'TR-PAS-APORTES', 'DEBE', 'APORTE_EMPLEADOR', NULL),
  ('APORTE_21735_CEV', 'TR-GTO-APORTES', 'TR-PAS-APORTES', 'DEBE', 'APORTE_EMPLEADOR', NULL),
  ('APORTE_21735_CRP', 'TR-GTO-APORTES', 'TR-PAS-APORTES', 'DEBE', 'APORTE_EMPLEADOR', NULL),
  ('AFC_EMPLEADOR', 'TR-GTO-APORTES', 'TR-PAS-AFC', 'DEBE', 'APORTE_EMPLEADOR', 'Aporte del empleador'),
  ('MUTUAL_BASICA', 'TR-GTO-APORTES', 'TR-PAS-MUTUAL', 'DEBE', 'APORTE_EMPLEADOR', NULL),
  ('MUTUAL_ADICIONAL', 'TR-GTO-APORTES', 'TR-PAS-MUTUAL', 'DEBE', 'APORTE_EMPLEADOR', NULL),
  ('MUTUAL_EXTRAORDINARIA', 'TR-GTO-APORTES', 'TR-PAS-MUTUAL', 'DEBE', 'APORTE_EMPLEADOR', NULL),
  ('MUTUAL_SANNA', 'TR-GTO-APORTES', 'TR-PAS-MUTUAL', 'DEBE', 'APORTE_EMPLEADOR', 'Ley 21.010')
) v(concept, account, counterpart, side, op, note)
JOIN "PayrollConcept" c ON c.code = v.concept
JOIN "TransitAccount" ta ON ta.code = v.account AND ta."status" = 'ACTIVE'
LEFT JOIN "TransitAccount" cp ON cp.code = v.counterpart
WHERE (v.counterpart IS NULL OR cp.id IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM "PayrollConceptAccountRule" r WHERE r."conceptId" = c.id);

INSERT INTO mantenedor_auditoria (id, entity, "entityId", action, after, reason, "performedBy", "performedAt")
SELECT gen_random_uuid()::text, 'PayrollConceptAccountRule', r.id, 'CREACION', to_jsonb(r) || jsonb_build_object('conceptCode', c.code), 'Parametrización inicial CONTAB-02', 'parametrizacion:CONTAB-02', CURRENT_TIMESTAMP
FROM "PayrollConceptAccountRule" r JOIN "PayrollConcept" c ON c.id = r."conceptId"
WHERE r."createdBy" = 'parametrizacion:CONTAB-02'
  AND NOT EXISTS (SELECT 1 FROM mantenedor_auditoria a WHERE a.entity = 'PayrollConceptAccountRule' AND a."entityId" = r.id AND a.action = 'CREACION');
