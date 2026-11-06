-- Ficha Persona: la fecha de nacimiento es una fecha sin hora. Se pasa de TIMESTAMP(3) a DATE para
-- eliminar cualquier desplazamiento por zona horaria. Conversión sin pérdida: todos los valores
-- existentes están a las 00:00 (verificado antes de migrar); ::date conserva el mismo día.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "Employee" WHERE "birthDate" IS NOT NULL AND "birthDate"::time <> '00:00') THEN
    RAISE EXCEPTION 'EMPLOYEE_BIRTHDATE_GUARD: existen fechas de nacimiento con hora distinta de 00:00; revisar antes de convertir';
  END IF;
END $$;

ALTER TABLE "Employee" ALTER COLUMN "birthDate" SET DATA TYPE DATE USING "birthDate"::date;
