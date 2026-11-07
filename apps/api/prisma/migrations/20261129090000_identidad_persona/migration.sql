-- SEG-ID (prioridad 1 de la auditoría de seguridad): identidad real de la persona en cada cuenta.
-- * "User"."personRut": RUN de la persona dueña de la cuenta (formato canónico 12345678-K).
--   Varias cuentas de una misma persona (administrativa y personal) comparten el mismo RUN: así la
--   segregación de funciones compara PERSONAS y no cuentas.
-- * Relleno: solo las cuentas vinculadas a un colaborador toman el RUN de su ficha (dato derivado).
-- * Guardas: formato; coherencia con el colaborador vinculado; RUN inmutable una vez registrado.
-- * Circuito de correcciones: la base también compara por RUN (solicitante, calculador, beneficiarios).
-- No modifica remuneraciones, liquidaciones ni procesos.

ALTER TABLE "User" ADD COLUMN "personRut" VARCHAR(12);
CREATE INDEX "User_personRut_idx" ON "User" ("personRut");

UPDATE "User" u SET "personRut" = upper(replace(e."rut", '.', ''))
FROM "Employee" e
WHERE u."employeeId" = e."id" AND u."personRut" IS NULL AND e."rut" IS NOT NULL;

CREATE OR REPLACE FUNCTION seg_usuario_identidad_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE emp_rut text;
BEGIN
  IF NEW."employeeId" IS NOT NULL THEN
    SELECT upper(replace("rut", '.', '')) INTO emp_rut FROM "Employee" WHERE "id" = NEW."employeeId";
    IF NEW."personRut" IS NULL AND emp_rut IS NOT NULL THEN
      NEW."personRut" := emp_rut;
    END IF;
    IF emp_rut IS NOT NULL AND NEW."personRut" IS DISTINCT FROM emp_rut THEN
      RAISE EXCEPTION 'SEG_GUARD: el RUN de la cuenta no coincide con el del colaborador vinculado';
    END IF;
  END IF;
  IF NEW."personRut" IS NOT NULL AND NEW."personRut" !~ '^[1-9][0-9]{0,8}-[0-9K]$' THEN
    RAISE EXCEPTION 'SEG_GUARD: RUN de la persona con formato no canónico';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."personRut" IS NOT NULL AND NEW."personRut" IS DISTINCT FROM OLD."personRut" THEN
    RAISE EXCEPTION 'SEG_GUARD: la identidad (RUN) de una cuenta no se modifica; cree otra cuenta';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "seg_usuario_identidad_guard" BEFORE INSERT OR UPDATE ON "User"
  FOR EACH ROW EXECUTE FUNCTION seg_usuario_identidad_guard();

-- Circuito de correcciones: además del correo, compara la PERSONA (RUN).
CREATE OR REPLACE FUNCTION nomina_correccion_aprobacion_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p record; r record; approver_rut text;
BEGIN
  SELECT * INTO p FROM "PayrollProcess" WHERE "id" = NEW."processId";
  SELECT * INTO r FROM "PayrollRun" WHERE "id" = NEW."runId";
  IF p."type" <> 'CORRECTION' OR p."status" <> 'CALCULATED' THEN
    RAISE EXCEPTION 'PAYROLL_GUARD: solo se aprueba una corrección calculada';
  END IF;
  IF r."processId" IS DISTINCT FROM NEW."processId" THEN
    RAISE EXCEPTION 'PAYROLL_GUARD: la ejecución aprobada no pertenece a la corrección';
  END IF;
  IF lower(NEW."userEmail") = lower(COALESCE(p."createdBy", '')) OR lower(NEW."userEmail") = lower(COALESCE(r."createdBy", '')) THEN
    RAISE EXCEPTION 'PAYROLL_GUARD: quien solicita o calcula la corrección no puede aprobarla';
  END IF;
  SELECT "personRut" INTO approver_rut FROM "User" WHERE "id" = NEW."userId";
  IF approver_rut IS NULL THEN
    RAISE EXCEPTION 'PAYROLL_GUARD: la cuenta del aprobador no tiene identidad (RUN) registrada';
  END IF;
  IF EXISTS (SELECT 1 FROM "User" u WHERE u."personRut" = approver_rut AND lower(u."email") IN (lower(COALESCE(p."createdBy", '')), lower(COALESCE(r."createdBy", '')))) THEN
    RAISE EXCEPTION 'PAYROLL_GUARD: la misma persona (otra cuenta) solicitó o calculó la corrección';
  END IF;
  IF EXISTS (SELECT 1 FROM "nomina_correccion_aprobacion" a JOIN "User" u ON u."id" = a."userId" WHERE a."runId" = NEW."runId" AND u."personRut" = approver_rut) THEN
    RAISE EXCEPTION 'PAYROLL_GUARD: la misma persona ya decidió otro nivel de este cálculo';
  END IF;
  IF EXISTS (SELECT 1 FROM "nomina_correccion_colaborador" s JOIN "Employee" e ON e."id" = s."employeeId" WHERE s."processId" = NEW."processId" AND upper(replace(e."rut", '.', '')) = approver_rut) THEN
    RAISE EXCEPTION 'PAYROLL_GUARD: el aprobador está incluido en la corrección (beneficiario)';
  END IF;
  RETURN NEW;
END $$;
