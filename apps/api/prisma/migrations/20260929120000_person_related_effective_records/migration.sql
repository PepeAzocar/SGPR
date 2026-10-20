-- Ficha Persona: información asociada con fecha efectiva (domicilios y teléfonos).
-- Migración aditiva: no modifica ni elimina columnas existentes de "Employee".

-- CreateTable
CREATE TABLE "AddressType" (
    "id" TEXT NOT NULL,
    "code" VARCHAR(30) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AddressType_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmployeeAddress" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "addressTypeId" TEXT NOT NULL,
    "street" VARCHAR(150) NOT NULL,
    "streetNumber" VARCHAR(20),
    "unit" VARCHAR(50),
    "reference" VARCHAR(200),
    "postalCode" VARCHAR(20),
    "countryId" TEXT NOT NULL,
    "regionId" TEXT,
    "communeId" TEXT,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3),
    "status" "OrgUnitStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdBy" VARCHAR(150),
    "updatedBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmployeeAddress_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PhoneType" (
    "id" TEXT NOT NULL,
    "code" VARCHAR(30) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PhoneType_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmployeePhone" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "phoneTypeId" TEXT NOT NULL,
    "countryCode" VARCHAR(5),
    "number" VARCHAR(20) NOT NULL,
    "extension" VARCHAR(10),
    "contactName" VARCHAR(150),
    "notes" VARCHAR(300),
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3),
    "status" "OrgUnitStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdBy" VARCHAR(150),
    "updatedBy" VARCHAR(150),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmployeePhone_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AddressType_code_key" ON "AddressType"("code");

-- CreateIndex
CREATE INDEX "EmployeeAddress_employeeId_addressTypeId_effectiveFrom_idx" ON "EmployeeAddress"("employeeId", "addressTypeId", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "PhoneType_code_key" ON "PhoneType"("code");

-- CreateIndex
CREATE INDEX "EmployeePhone_employeeId_phoneTypeId_effectiveFrom_idx" ON "EmployeePhone"("employeeId", "phoneTypeId", "effectiveFrom");

-- AddForeignKey
ALTER TABLE "EmployeeAddress" ADD CONSTRAINT "EmployeeAddress_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeAddress" ADD CONSTRAINT "EmployeeAddress_addressTypeId_fkey" FOREIGN KEY ("addressTypeId") REFERENCES "AddressType"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeAddress" ADD CONSTRAINT "EmployeeAddress_countryId_fkey" FOREIGN KEY ("countryId") REFERENCES "Country"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeAddress" ADD CONSTRAINT "EmployeeAddress_regionId_fkey" FOREIGN KEY ("regionId") REFERENCES "Region"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeAddress" ADD CONSTRAINT "EmployeeAddress_communeId_fkey" FOREIGN KEY ("communeId") REFERENCES "Commune"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeePhone" ADD CONSTRAINT "EmployeePhone_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeePhone" ADD CONSTRAINT "EmployeePhone_phoneTypeId_fkey" FOREIGN KEY ("phoneTypeId") REFERENCES "PhoneType"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Rangos de vigencia coherentes (la regla también se valida en el backend).
ALTER TABLE "EmployeeAddress" ADD CONSTRAINT "EmployeeAddress_effective_range_check" CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom");
ALTER TABLE "EmployeePhone" ADD CONSTRAINT "EmployeePhone_effective_range_check" CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom");

-- Formato canónico del RUT de Persona ("12345678-K"). El dígito verificador
-- (Módulo 11) se valida en el dominio del backend; aquí se protege el formato
-- normalizado del que depende la unicidad. Los registros actuales ya lo cumplen.
ALTER TABLE "Employee" ADD CONSTRAINT "Employee_rut_canonical_format_check" CHECK ("rut" IS NULL OR "rut" ~ '^[1-9][0-9]{0,8}-[0-9K]$');

-- Catálogos iniciales (administrables en Utilidades > Catálogos).
INSERT INTO "AddressType" (id, code, name, "isActive", "createdAt", "updatedAt") VALUES
('addrtype_particular','PARTICULAR','Particular',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
('addrtype_laboral','LABORAL','Laboral',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
('addrtype_correspondencia','CORRESPONDENCIA','Correspondencia',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
('addrtype_otro','OTRO','Otro',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;

INSERT INTO "PhoneType" (id, code, name, "isActive", "createdAt", "updatedAt") VALUES
('phonetype_movil','MOVIL','Teléfono móvil',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
('phonetype_emergencia','EMERGENCIA','Teléfono de emergencia',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
('phonetype_fijo','FIJO','Teléfono particular/fijo',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
('phonetype_laboral','LABORAL','Teléfono laboral',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
('phonetype_otro','OTRO','Otro',true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;
