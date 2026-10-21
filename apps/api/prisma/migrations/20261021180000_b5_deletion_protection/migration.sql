-- B5 (verificación previa a B6): protección ante eliminaciones. Los antecedentes de
-- un contrato cuya vigencia alcanza un proceso regular iniciado o cerrado no se purgan:
-- se conservan para reproducir esa nómina. Solo reemplaza funciones; no modifica datos.

CREATE OR REPLACE FUNCTION payroll_data_contract_reaches_started_process(p_contract_id text, p_from timestamp, p_to timestamp)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1
    FROM "Contract" c
    JOIN "PayrollProcess" p ON p."legalEntityId" = c."legalEntityId" AND p."laborRegimeId" = c."laborRegimeId"
                           AND p."type" = 'REGULAR' AND p."status" <> 'PLANNED'
    JOIN "PayrollPeriod" per ON per."id" = p."payrollPeriodId"
    WHERE c."id" = p_contract_id
      AND make_date(per."year", per."month", 1) <= COALESCE(p_to::date, 'infinity'::date)
      AND (make_date(per."year", per."month", 1) + interval '1 month' - interval '1 day')::date >= p_from::date
  );
$$;

CREATE OR REPLACE FUNCTION payroll_data_record_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  item "PayrollDataItem"%ROWTYPE;
  replaced "PayrollDataRecord"%ROWTYPE;
  contract_employee text;
  purge text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Solo se eliminan los antecedentes derivados de un contrato, colaborador o
    -- empleador que se está eliminando (sin liquidaciones), dentro de esa misma
    -- transacción. Cualquier otra eliminación queda prohibida: la historia se conserva.
    purge := current_setting('gpr.payroll_data_purge', true);
    IF purge IS NOT NULL AND purge <> '' AND purge IN (OLD."contractId", OLD."employeeId", OLD."legalEntityId") THEN
      -- B5: nunca se purga un antecedente contractual cuya vigencia alcanza una nómina
      -- regular iniciada o cerrada: es necesario para reproducirla (incluye lo superado).
      IF OLD."contractId" IS NOT NULL AND payroll_data_contract_reaches_started_process(OLD."contractId", OLD."validFrom", OLD."validTo") THEN
        RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el antecedente contractual alcanza una nómina regular iniciada o cerrada y no puede eliminarse';
      END IF;
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'PAYROLL_DATA_GUARD: los antecedentes de nómina no se eliminan; una corrección se registra como un nuevo registro que reemplaza al anterior';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    -- Única modificación permitida: marcar una vez el registro como superado.
    IF OLD."supersededAt" IS NOT NULL THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: un antecedente superado es historia y no puede modificarse';
    END IF;
    IF NEW."supersededAt" IS NULL
       OR (to_jsonb(NEW) - 'supersededAt' - 'supersedeReason') IS DISTINCT FROM (to_jsonb(OLD) - 'supersededAt' - 'supersedeReason') THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: un antecedente de nómina no se modifica; solo puede marcarse como superado';
    END IF;
    NEW."supersededAt" := (now() AT TIME ZONE 'UTC');
    IF NEW."supersededAt" < OLD."recordedAt" THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el antecedente fue registrado por una transacción concurrente posterior; reintente la operación';
    END IF;
    RETURN NEW;
  END IF;

  -- INSERT: el instante de registro lo fija la base (tiempo de la transacción, UTC).
  NEW."recordedAt" := (now() AT TIME ZONE 'UTC');
  IF NEW."supersededAt" IS NOT NULL THEN
    RAISE EXCEPTION 'PAYROLL_DATA_GUARD: un antecedente nace vigente (sin marca de superado)';
  END IF;

  SELECT * INTO item FROM "PayrollDataItem" WHERE "id" = NEW."dataItemId";
  IF item."id" IS NULL THEN
    RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el elemento de datos no existe';
  END IF;
  IF item."storage" <> 'COMMON' THEN
    RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el elemento % se almacena en su tabla especializada (%), no en la estructura común', item."code", item."referenceEntity";
  END IF;
  IF NOT item."isActive" THEN
    RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el elemento % no está activo', item."code";
  END IF;
  IF NEW."validFrom"::date < item."effectiveFrom"::date
     OR (item."effectiveTo" IS NOT NULL AND (NEW."validTo" IS NULL OR NEW."validTo"::date > item."effectiveTo"::date)) THEN
    RAISE EXCEPTION 'PAYROLL_DATA_GUARD: la vigencia del antecedente excede la vigencia del elemento %', item."code";
  END IF;

  -- Instancias (B5): solo los elementos multiInstance llevan instanceKey, y siempre.
  IF item."multiInstance" <> (NEW."instanceKey" IS NOT NULL) THEN
    RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el elemento % % instancia', item."code", CASE WHEN item."multiInstance" THEN 'requiere' ELSE 'no admite' END;
  END IF;

  -- Alcance: el sujeto del registro corresponde al alcance del elemento.
  IF item."scope" = 'CONTRACT' THEN
    IF NEW."contractId" IS NULL OR NEW."employeeId" IS NULL OR NEW."legalEntityId" IS NOT NULL THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el elemento % es contractual: requiere contrato y colaborador', item."code";
    END IF;
    SELECT c."employeeId" INTO contract_employee FROM "Contract" c WHERE c."id" = NEW."contractId";
    IF contract_employee IS DISTINCT FROM NEW."employeeId" THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el contrato no pertenece al colaborador indicado';
    END IF;
  ELSIF item."scope" = 'EMPLOYEE' THEN
    IF NEW."employeeId" IS NULL OR NEW."contractId" IS NOT NULL OR NEW."legalEntityId" IS NOT NULL THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el elemento % es del colaborador: requiere solo el colaborador', item."code";
    END IF;
  ELSE
    IF NEW."legalEntityId" IS NULL OR NEW."employeeId" IS NOT NULL OR NEW."contractId" IS NOT NULL THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el elemento % es del empleador: requiere solo el empleador', item."code";
    END IF;
  END IF;

  -- Tipo y reglas de validación del elemento.
  IF item."valueType" IN ('DECIMAL', 'INTEGER') THEN
    IF NEW."numericValue" IS NULL THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el elemento % requiere un valor numérico', item."code";
    END IF;
    IF item."valueType" = 'INTEGER' AND NEW."numericValue" <> trunc(NEW."numericValue") THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el elemento % requiere un valor entero', item."code";
    END IF;
    IF (item."minValue" IS NOT NULL AND NEW."numericValue" < item."minValue")
       OR (item."maxValue" IS NOT NULL AND NEW."numericValue" > item."maxValue") THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el valor de % está fuera del rango permitido', item."code";
    END IF;
  ELSIF item."valueType" = 'TEXT' THEN
    IF NEW."textValue" IS NULL OR btrim(NEW."textValue") = '' THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el elemento % requiere un texto', item."code";
    END IF;
    IF item."maxLength" IS NOT NULL AND length(NEW."textValue") > item."maxLength" THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el valor de % excede el largo máximo', item."code";
    END IF;
    IF cardinality(item."allowedValues") > 0 AND NOT (NEW."textValue" = ANY (item."allowedValues")) THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el valor de % no está entre los permitidos', item."code";
    END IF;
  ELSIF item."valueType" = 'DATE' THEN
    IF NEW."dateValue" IS NULL THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el elemento % requiere una fecha', item."code";
    END IF;
  ELSIF item."valueType" = 'BOOLEAN' THEN
    IF NEW."boolValue" IS NULL THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el elemento % requiere un valor lógico', item."code";
    END IF;
  ELSIF item."valueType" = 'REFERENCE' THEN
    IF NEW."refId" IS NULL THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el elemento % requiere una referencia', item."code";
    END IF;
  END IF;

  -- Reemplazo: refiere a un registro ya superado del mismo elemento y sujeto.
  IF NEW."replacesId" IS NOT NULL THEN
    SELECT * INTO replaced FROM "PayrollDataRecord" WHERE "id" = NEW."replacesId";
    IF replaced."id" IS NULL OR replaced."supersededAt" IS NULL
       OR replaced."dataItemId" <> NEW."dataItemId"
       OR replaced."instanceKey" IS DISTINCT FROM NEW."instanceKey"
       OR COALESCE(replaced."contractId", replaced."employeeId", replaced."legalEntityId")
          IS DISTINCT FROM COALESCE(NEW."contractId", NEW."employeeId", NEW."legalEntityId") THEN
      RAISE EXCEPTION 'PAYROLL_DATA_GUARD: el registro reemplazado debe estar superado y ser del mismo elemento y sujeto';
    END IF;
  END IF;
  RETURN NEW;
END $$;
