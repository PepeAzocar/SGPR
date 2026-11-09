-- DP-02: columnas para cifrar el número de cuenta bancaria del colaborador (aditiva y compatible).
-- No modifica datos: las cuentas existentes siguen en claro hasta ejecutar scripts/encrypt-bank-accounts.mjs
-- (con autorización, respaldo recuperable y clave custodiada). Pagos e instrucciones históricas no se tocan.
ALTER TABLE "EmployeeBankAccount" ADD COLUMN "accountNumberEnc" TEXT;
ALTER TABLE "EmployeeBankAccount" ADD COLUMN "accountNumberHash" VARCHAR(64);
ALTER TABLE "EmployeeBankAccount" ADD COLUMN "accountLast4" VARCHAR(4);
CREATE INDEX "EmployeeBankAccount_accountNumberHash_idx" ON "EmployeeBankAccount"("accountNumberHash");
