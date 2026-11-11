-- GPR · LRE-02 · Asignación de aprobadores (propuesta del 10-11-2026, confirmada por el usuario).
-- Se ejecuta SOLO con autorización expresa, con respaldo previo y la API detenida. No contiene datos personales:
-- las cuentas se indican al ejecutar.
--
--   psql -d gpr -v ON_ERROR_STOP=1 \
--        -v aprobador=<correo de la cuenta N2> -v revisor=<correo de la cuenta N1> \
--        -v admin=<correo de la cuenta ADMIN> -v titular=<correo de la cuenta personal del titular del ADMIN> \
--        -v ejecutor=<correo de quien ejecuta> -f asignar_aprobadores_lre02.sql
--
-- Efecto:
--  1. Vincula la cuenta ADMIN al RUN de su titular (la segregación por persona deja de poder eludirse con dos cuentas).
--  2. N2 (aprobador): LRE_APPROVER, JUDICIAL_APPROVER, SEPARATION_APPROVER_L2, EXTRA_PAYMENT_APPROVER.
--  3. N1 (revisor):   LRE_REVIEWER, JUDICIAL_VERIFIER, SEPARATION_APPROVER_L1, EXTRA_PAYMENT_REVIEWER.
--  4. LEGAL_REVIEWER queda sin asignar (decisión del usuario: no hay asesor jurídico designado).
-- Se detiene si una cuenta no existe, está inactiva, no tiene RUN, si N1 y N2 son la misma persona, si alguna es el
-- titular del ADMIN, o si la asignación viola una incompatibilidad de roles vigente. No aprueba el mapeo LRE.

BEGIN;
CREATE TEMP TABLE _cuentas ON COMMIT DROP AS
SELECT 'APROBADOR'::text AS funcion, :'aprobador'::text AS email UNION ALL
SELECT 'REVISOR', :'revisor' UNION ALL SELECT 'ADMIN', :'admin' UNION ALL SELECT 'TITULAR', :'titular';

DO $$
DECLARE r record; v_rut text;
BEGIN
  FOR r IN SELECT c.funcion, c.email, u.id, u."isActive", u."personRut", u.role FROM _cuentas c LEFT JOIN "User" u ON lower(u.email) = lower(c.email) LOOP
    IF r.id IS NULL THEN RAISE EXCEPTION 'ASIGNACION: la cuenta % (%) no existe', r.funcion, r.email; END IF;
    IF NOT r."isActive" THEN RAISE EXCEPTION 'ASIGNACION: la cuenta % (%) está inactiva', r.funcion, r.email; END IF;
    IF r.funcion IN ('APROBADOR','REVISOR','TITULAR') AND r."personRut" IS NULL THEN RAISE EXCEPTION 'ASIGNACION: la cuenta % no tiene RUN vinculado', r.funcion; END IF;
    IF r.funcion = 'ADMIN' AND r.role <> 'ADMIN' THEN RAISE EXCEPTION 'ASIGNACION: la cuenta indicada como ADMIN no tiene el rol ADMIN'; END IF;
  END LOOP;
  SELECT u."personRut" INTO v_rut FROM "User" u JOIN _cuentas c ON lower(u.email) = lower(c.email) WHERE c.funcion = 'TITULAR';
  IF (SELECT count(DISTINCT upper(replace(u."personRut", '.', ''))) FROM "User" u JOIN _cuentas c ON lower(u.email) = lower(c.email) WHERE c.funcion IN ('APROBADOR','REVISOR','TITULAR')) < 3
    THEN RAISE EXCEPTION 'ASIGNACION: aprobador, revisor y titular del ADMIN deben ser tres personas distintas (RUN)'; END IF;
  IF EXISTS (SELECT 1 FROM "User" u JOIN _cuentas c ON lower(u.email) = lower(c.email) WHERE c.funcion = 'ADMIN' AND u."personRut" IS NOT NULL AND upper(replace(u."personRut", '.', '')) <> upper(replace(v_rut, '.', '')))
    THEN RAISE EXCEPTION 'ASIGNACION: la cuenta ADMIN ya tiene un RUN distinto del titular indicado'; END IF;
END $$;

-- 1. RUN del titular en la cuenta ADMIN
UPDATE "User" a SET "personRut" = t."personRut", "updatedAt" = CURRENT_TIMESTAMP
FROM "User" t, _cuentas ca, _cuentas ct
WHERE ca.funcion = 'ADMIN' AND lower(a.email) = lower(ca.email) AND ct.funcion = 'TITULAR' AND lower(t.email) = lower(ct.email) AND a."personRut" IS NULL;

-- 2 y 3. Roles por función
CREATE TEMP TABLE _asignar ON COMMIT DROP AS
SELECT u.id AS "userId", x.role AS "roleId", c.funcion FROM (VALUES
  ('APROBADOR','role_lre_approver'),('APROBADOR','role_rj_approver'),('APROBADOR','role_fin_l2'),('APROBADOR','role_extra_approver'),
  ('REVISOR','role_lre_reviewer'),('REVISOR','role_rj_verifier'),('REVISOR','role_fin_l1'),('REVISOR','role_extra_reviewer')
) AS x(funcion, role) JOIN _cuentas c ON c.funcion = x.funcion JOIN "User" u ON lower(u.email) = lower(c.email);

-- Incompatibilidades vigentes, considerando los roles que cada cuenta YA tiene y los de todas las cuentas de la misma persona (RUN).
DO $$
DECLARE v text;
BEGIN
  WITH persona AS (
    SELECT DISTINCT a."userId" AS cuenta, o.id AS otra FROM _asignar a JOIN "User" u ON u.id = a."userId"
    JOIN "User" o ON o.id = u.id OR (u."personRut" IS NOT NULL AND upper(replace(o."personRut", '.', '')) = upper(replace(u."personRut", '.', '')))),
  roles AS (
    SELECT p.cuenta, ur."roleId" FROM persona p JOIN "UserAccessRole" ur ON ur."userId" = p.otra
    UNION SELECT a."userId", a."roleId" FROM _asignar a)
  SELECT string_agg(DISTINCT i.reason, '; ') INTO v FROM roles r1 JOIN roles r2 ON r1.cuenta = r2.cuenta
  JOIN seg_rol_incompatible i ON i.active AND i."roleAId" = r1."roleId" AND i."roleBId" = r2."roleId";
  IF v IS NOT NULL THEN RAISE EXCEPTION 'ASIGNACION: viola incompatibilidades vigentes: %', v; END IF;
END $$;

INSERT INTO "UserAccessRole" ("userId","roleId","assignedAt") SELECT "userId","roleId",CURRENT_TIMESTAMP FROM _asignar ON CONFLICT DO NOTHING;

-- Trazabilidad en la bitácora de seguridad
INSERT INTO "SecurityAuditLog" ("id","action","targetUserId","targetEmail","performedById","performedBy","detail","createdAt")
SELECT 'lre02-asig-' || md5(a."userId" || clock_timestamp()::text), 'ROLES_ASIGNADOS', a."userId", u.email, NULL, :'ejecutor',
       jsonb_build_object('origen', 'LRE-02 asignar_aprobadores_lre02.sql', 'funcion', min(a.funcion), 'roles', jsonb_agg(a."roleId" ORDER BY a."roleId")), CURRENT_TIMESTAMP
FROM _asignar a JOIN "User" u ON u.id = a."userId" GROUP BY a."userId", u.email;
INSERT INTO "SecurityAuditLog" ("id","action","targetUserId","targetEmail","performedById","performedBy","detail","createdAt")
SELECT 'lre02-run-' || md5(u.id || clock_timestamp()::text), 'RUN_VINCULADO', u.id, u.email, NULL, :'ejecutor', jsonb_build_object('origen', 'LRE-02', 'motivo', 'Segregación por persona: cuenta ADMIN vinculada al RUN de su titular'), CURRENT_TIMESTAMP
FROM "User" u JOIN _cuentas c ON c.funcion = 'ADMIN' AND lower(u.email) = lower(c.email);

SELECT c.funcion, u.email, u."personRut" IS NOT NULL AS con_run, string_agg(r.code, ', ' ORDER BY r.code) AS roles
FROM _cuentas c JOIN "User" u ON lower(u.email) = lower(c.email) LEFT JOIN "UserAccessRole" ur ON ur."userId" = u.id LEFT JOIN "AccessRole" r ON r.id = ur."roleId"
GROUP BY c.funcion, u.email, u."personRut" ORDER BY 1;
COMMIT;
