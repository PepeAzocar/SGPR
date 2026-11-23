export type OrgUnitStatus = "ACTIVE" | "INACTIVE";

export interface LegalEntity {
  id: string;
  code: string;
  name: string;
  description?: string | null;
  effectiveFrom: string;
  effectiveTo?: string | null;
  status: OrgUnitStatus;
  rut?: string | null;
  legalName?: string | null;
  address?: string | null;
  city?: string | null;
  legalRepresentativeName?: string | null;
  legalRepresentativeRut?: string | null;
}

export interface BusinessUnit {
  id: string;
  code: string;
  name: string;
  description?: string | null;
  effectiveFrom: string;
  effectiveTo?: string | null;
  status: OrgUnitStatus;
  legalEntityId: string;
  legalEntity?: LegalEntity;
}

export interface Division {
  id: string;
  code: string;
  name: string;
  description?: string | null;
  effectiveFrom: string;
  effectiveTo?: string | null;
  status: OrgUnitStatus;
  businessUnitId: string;
  businessUnit?: BusinessUnit;
  parentDivisionId?: string | null;
  parent?: Division | null;
}

export interface CostCenter {
  id: string;
  code: string;
  name: string;
  description?: string | null;
  effectiveFrom: string;
  effectiveTo?: string | null;
  status: OrgUnitStatus;
  legalEntityId?: string | null;
  legalEntity?: LegalEntity | null;
  parentId?: string | null;
  parent?: CostCenter | null;
  managerEmployeeId?: string | null;
}

export interface Cargo {
  id: string;
  code: string;
  name: string;
  description?: string | null;
  effectiveFrom: string;
  effectiveTo?: string | null;
  status: OrgUnitStatus;
}

export interface Department {
  id: string;
  code?: string | null;
  name: string;
  description?: string | null;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
  status?: OrgUnitStatus;
  divisionId?: string | null;
  division?: Division | null;
  costCenterId?: string | null;
  costCenter?: CostCenter | null;
  parentId: string | null;
}

export interface Position {
  id: string;
  code?: string | null;
  title: string;
  description?: string | null;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
  status?: OrgUnitStatus;
  departmentId: string;
  department?: Department;
  cargoId?: string | null;
  cargo?: Cargo | null;
  costCenterId?: string | null;
  costCenter?: CostCenter | null;
}

export interface AfpEntity {
  id: string;
  name: string;
  workerRate: string;
  isActive: boolean;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
}

export interface HealthInstitution {
  id: string;
  name: string;
  type: "FONASA" | "ISAPRE";
  isActive: boolean;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
}

export interface Mutuality {
  id: string;
  code: string;
  rut: string;
  legalName: string;
  tradeName?: string | null;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
  website?: string | null;
  previredCode?: string | null;
  isActive: boolean;
  effectiveFrom: string;
  effectiveTo?: string | null;
}

export interface Ccaf {
  id: string;
  code: string;
  rut: string;
  legalName: string;
  tradeName?: string | null;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
  website?: string | null;
  previredCode?: string | null;
  isActive: boolean;
  effectiveFrom: string;
  effectiveTo?: string | null;
}

export type AffiliationStatus = "ACTIVE" | "FINISHED" | "PENDING" | "ANNULLED";

export interface EmployeeAfp {
  id: string;
  employeeId: string;
  afpId: string;
  afp?: AfpEntity;
  affiliationDate: string;
  afpJoinDate: string;
  effectiveFrom: string;
  effectiveTo?: string | null;
  status: AffiliationStatus;
  fundType?: string | null;
  mandatoryContributionPct: string;
  afpCommissionPct?: string | null;
  additionalContributionPct?: string | null;
  heavyWork: boolean;
  heavyWorkPct?: string | null;
  notes?: string | null;
}

export interface HealthAffiliation {
  id: string;
  employeeId: string;
  healthInstitutionId: string;
  healthInstitution?: HealthInstitution;
  planUfValue?: string | null;
  effectiveFrom: string;
  effectiveTo?: string | null;
  status: AffiliationStatus;
  notes?: string | null;
}

export type PensionProductType =
  "APV" | "CAV" | "COTIZACION_VOLUNTARIA" | "DEPOSITO_CONVENIDO";
export type ContributionMode = "MONTO" | "PORCENTAJE";
export type PensionSavingStatus = "ACTIVE" | "SUSPENDED" | "FINISHED";

export interface EmployeePensionSaving {
  id: string;
  employeeId: string;
  productType: PensionProductType;
  institutionId: string;
  institution?: AfpEntity;
  taxRegime?: string | null;
  contributionMode: ContributionMode;
  amount?: string | null;
  percentage?: string | null;
  currency?: string | null;
  fundType?: string | null;
  effectiveFrom: string;
  effectiveTo?: string | null;
  status: PensionSavingStatus;
  payrollDeduction: boolean;
  contractNumber?: string | null;
  notes?: string | null;
}

export interface Bank {
  id: string;
  code: string;
  name: string;
  regulatorCode?: string | null;
  isActive: boolean;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
}

export interface BankAccountType {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
}

export interface PaymentMethod {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
}

export interface EmployeeBankAccount {
  id: string;
  employeeId: string;
  bankId: string;
  bank?: Bank;
  accountTypeId: string;
  accountType?: BankAccountType;
  paymentMethodId: string;
  paymentMethod?: PaymentMethod;
  accountNumber: string;
  accountHolderName: string;
  accountHolderRut: string;
  currencyCode: string;
  isPrimary: boolean;
  effectiveFrom: string;
  effectiveTo?: string | null;
  status: AffiliationStatus;
  employeeEventId?: string | null;
  notes?: string | null;
}

export interface Employee {
  id: string;
  documentType: string;
  documentNumber: string;
  rut?: string | null;
  firstName: string;
  lastName: string;
  secondLastName?: string | null;
  socialName?: string | null;
  /** Fecha sin hora (columna DATE): la API la entrega como 'AAAA-MM-DDT00:00:00.000Z'; usar solo el día. */
  birthDate?: string | null;
  nationality?: string | null;
  birthCountry?: string | null;
  birthRegion?: string | null;
  birthCommune?: string | null;
  photoUrl?: string | null;
  email?: string | null;
  /** Sexo registral (según documento de identidad). */
  gender?: string | null;
  maritalStatus?: string | null;
  status: "ACTIVE" | "ON_LEAVE" | "TERMINATED";
  afpAffiliations?: EmployeeAfp[];
  healthAffiliations?: HealthAffiliation[];
  pensionSavings?: EmployeePensionSaving[];
  bankAccounts?: EmployeeBankAccount[];
}

export type PayrollEngineRegime = "CODIGO_TRABAJO" | "ESTATUTO_DOCENTE" | "ASISTENTES_EDUCACION" | "APS_19378" | "HONORARIOS";

export interface LaborRegime {
  id: string;
  code: string;
  name: string;
  mainNorm?: string | null;
  /** Familia del motor de nómina (definida por migración, solo lectura). */
  engineRegime?: PayrollEngineRegime | null;
  isActive: boolean;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
}

export interface ContractType {
  id: string;
  code: string;
  name: string;
  laborRegimeId: string;
  laborRegime?: LaborRegime;
  requiresEndDate: boolean;
  allowsExtension: boolean;
  allowsIndefiniteConversion: boolean;
  payrollRelevant: boolean;
  isActive: boolean;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
}

/** Estamento de un régimen jurídico (D10). */
export interface StaffCategory {
  id: string;
  code: string;
  name: string;
  description?: string | null;
  laborRegimeId: string;
  laborRegime?: LaborRegime;
  isActive: boolean;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
  _count?: { contracts: number };
}

export interface Contract {
  /** POS-03: cobertura y versión de la posición utilizada. */
  coverageType?: 'TITULAR' | 'REEMPLAZO';
  replacesContractId?: string | null;
  coveredWeeklyHours?: string | null;
  coverageReason?: string | null;
  positionVersionId?: string | null;
  id: string;
  employeeId: string;
  positionId: string;
  legalEntityId: string;
  legalEntity?: LegalEntity;
  laborRegimeId: string;
  laborRegime?: LaborRegime;
  contractTypeId: string;
  contractType?: ContractType;
  staffCategoryId: string;
  staffCategory?: StaffCategory;
  contractNumber: string;
  sequenceNumber: number;
  startDate: string;
  endDate?: string | null;
  baseSalary: string;
  weeklyHours: number;
  isActive: boolean;
  employee?: Employee;
  position?: Position;
  /** NULL solo en contratos anteriores a la obligatoriedad (deuda histórica). */
  costCenterId?: string | null;
  costCenter?: CostCenter | null;
  matrixId?: string | null;
  matrix?: Pick<ContractMatrix, "id" | "code" | "name" | "documentType" | "status"> | null;
  eventReasonId?: string | null;
  eventReason?: EventReason | null;
  generatedDocuments?: GeneratedDocumentSummary[];
  _count?: { annexes: number };
  /** Vigencia calculada por el backend a partir de las fechas. */
  validity?: AgreementValidity;
  /** C2 (D8): modalidad de gratificación pactada. */
  gratificationMode?: 'ART_47' | 'ART_50' | null;
  workdayExemption?: 'ART_22_INC_2' | null;
  /** B4: sueldo base y jornada vigentes hoy (contrato + anexos + eventos con fecha). */
  effectiveTerms?: ContractEffectiveTerms | null;
}

export interface ContractEffectiveTerms {
  on: string;
  baseSalary: string | null;
  weeklyHours: number | null;
  baseSalarySource: string | null;
  weeklyHoursSource: string | null;
}

export type AgreementValidity = "VIGENTE" | "FUTURO" | "FINALIZADO" | "NO_VIGENTE" | "ANULADO";

export interface GeneratedDocumentSummary {
  id: string;
  documentNumber: string;
  documentType?: string;
  status: "GENERATED" | "CANCELLED";
  generatedAt: string;
  matrixCodeSnapshot?: string;
}

export interface EventType {
  id: string;
  code: string;
  name: string;
  payrollRelevant: boolean;
  isActive: boolean;
}

export interface EventReason {
  id: string;
  code: string;
  name: string;
  eventTypeId: string;
  eventType?: EventType;
  isActive: boolean;
  displayName?: string;
}

export type EmployeeEventStatus = "APPLIED" | "CANCELLED";

export interface EmployeeEventChange {
  id: string;
  employeeEventId: string;
  fieldCode: string;
  oldValue?: string | null;
  newValue?: string | null;
  oldReferenceId?: string | null;
  newReferenceId?: string | null;
}

export interface EmployeeEvent {
  id: string;
  employeeId: string;
  employee?: Employee;
  effectiveDate: string;
  sequenceNumber: number;
  eventTypeId: string;
  eventType?: EventType;
  eventReasonId: string;
  eventReason?: EventReason;
  description?: string | null;
  documentReference?: string | null;
  laborRegimeId?: string | null;
  laborRegime?: LaborRegime;
  payrollRelevant: boolean;
  retroactive: boolean;
  status: EmployeeEventStatus;
  changes?: EmployeeEventChange[];
  createdBy?: string | null;
  createdAt: string;
}

export interface Leave {
  id: string;
  employeeId: string;
  type: "VACATION" | "SICK_LEAVE" | "PARENTAL" | "UNPAID" | "OTHER";
  status: "PENDING" | "APPROVED" | "REJECTED";
  startDate: string;
  endDate: string;
  days: number;
  reason?: string | null;
  employee?: Employee;
}

export interface PayrollPeriod {
  id: string;
  month: number;
  year: number;
  status: "OPEN" | "CALCULATED" | "CLOSED" | "PAID";
  paymentDate?: string | null;
  /** AAAA-MM, asignado por la base de datos. */
  code?: string | null;
  referenceDate?: string | null;
}

export interface PayrollConcept {
  id: string;
  code: string;
  name: string;
  description?: string | null;
  type: "EARNING" | "DEDUCTION";
  category: string;
  isSystem?: boolean;
  isActive?: boolean;
  inputMode?:
    | "NONE"
    | "AMOUNT"
    | "LOGICAL"
    | "DATE"
    | "QUANTITY"
    | "HOURS_MINUTES"
    | "EXTERNAL";
  calculationMode?: "MANUAL" | "FORMULA" | "FIXED_AMOUNT";
  allowsManualInput?: boolean;
  allowsInstallments?: boolean;
  requiresValidity?: boolean;
  pensionTaxable?: boolean;
  healthTaxable?: boolean;
  afcTaxable?: boolean;
  incomeTaxable?: boolean;
  debitAccount?: string | null;
  creditAccount?: string | null;
  clearingAccount?: string | null;
  requiresCostCenter?: boolean;
  budgetControlled?: boolean;
  budgetAmount?: string | null;
  budgetCommitted?: string;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
  createdBy?: string | null;
  updatedBy?: string | null;
  createdAt?: string;
  updatedAt?: string;
  laborRegimes?: Array<{
    id: string;
    laborRegimeId: string;
    laborRegime?: LaborRegime;
    isActive: boolean;
  }>;
}

// ---------------------------------------------------------------------------
// Resultados de nómina versionados (PayrollRun/PayrollResult) — nunca se
// sobrescriben; una corrección crea un resultado nuevo y dejar el anterior
// como SUPERSEDED, conservando ambos.
// ---------------------------------------------------------------------------

export type PayrollRunType =
  "REGULAR" | "CORRECTION" | "RETROACTIVE" | "OFF_CYCLE";
export type PayrollRunStatus =
  "RUNNING" | "COMPLETED" | "COMPLETED_WITH_ERRORS" | "FAILED";
export type PayrollRunScope = "GLOBAL" | "AREA" | "COST_CENTER" | "EMPLOYEE";
export type PayrollRunItemStatus = "PENDING" | "CALCULATED" | "INCONSISTENT";
export type PayrollResultStatus =
  "CALCULATED" | "SUPERSEDED" | "FINAL" | "CANCELLED";
export type PayrollCalculationMode = "FULL" | "DIFFERENCE";
export type PayrollDetailOrigin =
  | "CONTRACT"
  | "PERSON_MASTER"
  | "RECURRING_MOVEMENT"
  | "VARIABLE_MOVEMENT"
  | "ABSENCE"
  | "ATTENDANCE"
  | "SYSTEM_CALCULATION"
  | "RETROACTIVE"
  | "MANUAL"
  | "CORRECTION";

export interface PayrollRun {
  id: string;
  payrollPeriodId: string;
  runNumber: number;
  runType: PayrollRunType;
  correctionNumber?: number | null;
  description?: string | null;
  calculationDate?: string | null;
  status: PayrollRunStatus;
  scope: PayrollRunScope;
  scopeReferenceId?: string | null;
  scopeLabel?: string | null;
  selectedCount: number;
  calculatedCount: number;
  inconsistentCount: number;
  finishedAt?: string | null;
  items?: PayrollRunItem[];
  parentRunId?: string | null;
  createdAt: string;
}

export interface PayrollRunItem {
  id: string;
  payrollRunId: string;
  employeeId: string;
  employee?: Employee;
  contractId: string;
  status: PayrollRunItemStatus;
  errorCode?: string | null;
  errorMessage?: string | null;
  payrollResultId?: string | null;
  processedAt?: string | null;
}

export interface PayrollResultDetail {
  id: string;
  payrollResultId: string;
  conceptId: string;
  conceptCode: string;
  conceptName: string;
  conceptType: "EARNING" | "DEDUCTION";
  concept?: PayrollConcept;
  sequence?: number | null;
  quantity?: string | null;
  rate?: string | null;
  baseAmount?: string | null;
  amount: string;
  taxable: boolean;
  pensionable: boolean;
  healthTaxable: boolean;
  unemploymentTaxable: boolean;
  incomeTaxable: boolean;
  employerCost: boolean;
  origin?: PayrollDetailOrigin | null;
  sourceRecordId?: string | null;
}

export interface PayrollResultEmployment {
  id: string;
  payrollResultId: string;
  legalEntityId?: string | null;
  legalEntityName?: string | null;
  costCenterId?: string | null;
  costCenterName?: string | null;
  departmentId?: string | null;
  departmentName?: string | null;
  positionId?: string | null;
  positionTitle?: string | null;
  contractTypeId?: string | null;
  contractTypeName?: string | null;
  weeklyHours?: string | null;
  baseSalary?: string | null;
  validFrom?: string | null;
  validTo?: string | null;
}

export interface PayrollResult {
  id: string;
  payrollRunId: string;
  payrollRun?: PayrollRun;
  payrollPeriodId: string;
  payrollPeriod?: PayrollPeriod;
  employeeId: string;
  employee?: Employee;
  contractId: string;
  contract?: Contract;

  resultSequence: number;
  resultType: PayrollRunType;
  parentResultId?: string | null;
  parent?: PayrollResult | null;
  process?: { id: string; type: "REGULAR" | "CORRECTION"; correctionNumber: number | null; status: string } | null;

  effectiveDate?: string | null;
  calculationDate: string;
  calculationMode: PayrollCalculationMode;
  currencyCode: string;

  totalEarnings: string;
  taxableEarnings: string;
  nonTaxableEarnings: string;
  totalDeductions: string;
  totalLegalDeductions: string;
  totalOtherDeductions: string;
  totalTaxable: string;
  totalPensionable: string;
  totalHealthBase: string;
  netAmount: string;
  previousNetAmount?: string | null;
  differenceAmount?: string | null;

  status: PayrollResultStatus;
  isCurrent: boolean;

  details?: PayrollResultDetail[];
  employment?: PayrollResultEmployment | null;
  createdAt: string;
}

export interface Country {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
}

export interface Region {
  id: string;
  code?: string | null;
  name: string;
  isActive: boolean;
  countryId: string;
  country?: Country;
  displayName?: string;
}

export interface Commune {
  id: string;
  code?: string | null;
  name: string;
  isActive: boolean;
  regionId: string;
  region?: Region;
  displayName?: string;
}

export interface Nationality {
  id: string;
  code?: string | null;
  name: string;
  isActive: boolean;
}

export interface EconomicIndicator {
  id: string;
  period: string;
  ufValue: string;
  utmValue: string;
  minWage: string;
  afpHealthCapUf: string;
}

export interface TaxBracket {
  id: string;
  validFrom: string;
  fromUtm: string;
  toUtm: string | null;
  factor: string;
  deductionUtm: string;
}

export type PayrollVariableSource =
  "EMPLOYEE" | "CONTRACT" | "INDICATOR" | "PARAMETER" | "TABLE" | "SYSTEM";

export interface PayrollVariable {
  id: string;
  code: string;
  name: string;
  description?: string | null;
  source: PayrollVariableSource;
  isActive: boolean;
}

export interface PayrollParameterValue {
  id: string;
  parameterId: string;
  value: string;
  effectiveFrom: string;
  effectiveTo?: string | null;
}

export interface PayrollParameter {
  id: string;
  code: string;
  name: string;
  description?: string | null;
  isActive: boolean;
  values?: PayrollParameterValue[];
}

export interface PayrollTableRow {
  id: string;
  tableId: string;
  fromValue: string;
  toValue?: string | null;
  resultValue: string;
  effectiveFrom: string;
  effectiveTo?: string | null;
}

export interface PayrollTable {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
  rows?: PayrollTableRow[];
}

export type PayrollFormulaStatus =
  | "DRAFT"
  | "TESTING"
  | "PENDING_APPROVAL"
  | "APPROVED"
  | "ACTIVE"
  | "INACTIVE"
  | "REJECTED";

export interface PayrollFormula {
  id: string;
  conceptId: string;
  concept?: PayrollConcept;
  version: number;
  formulaExpression: string;
  condition?: string | null;
  laborRegimeId?: string | null;
  laborRegime?: LaborRegime | null;
  legalEntityId?: string | null;
  legalEntity?: LegalEntity | null;
  priority: number;
  effectiveFrom: string;
  effectiveTo?: string | null;
  status: PayrollFormulaStatus;
  createdBy?: string | null;
  createdAt: string;
  approvedBy?: string | null;
  approvedAt?: string | null;
}

// ---------------------------------------------------------------------------
// Motor de Documentos Contractuales ("Gestión Contractual")
// ---------------------------------------------------------------------------

export type ContractDocumentType = "CONTRATO" | "ANEXO" | "CERTIFICADO";
export type ContractMatrixStatus = "DRAFT" | "ACTIVE" | "INACTIVE";
export type TemplateVersionStatus = "DRAFT" | "PUBLISHED" | "RETIRED";
export type ClauseVersionStatus = "DRAFT" | "PUBLISHED" | "RETIRED";
export type GeneratedDocumentStatus = "GENERATED" | "CANCELLED";

export interface ContractTemplateVersion {
  id: string;
  templateId: string;
  versionNumber: number;
  content: string;
  status: TemplateVersionStatus;
  validFrom?: string | null;
  validTo?: string | null;
  publishedAt?: string | null;
  publishedBy?: string | null;
  createdAt: string;
}

export interface ContractTemplate {
  id: string;
  code: string;
  name: string;
  documentType: ContractDocumentType;
  status: OrgUnitStatus;
  versions?: ContractTemplateVersion[];
}

export interface ClauseVersion {
  id: string;
  clauseId: string;
  versionNumber: number;
  content: string;
  status: ClauseVersionStatus;
  validFrom?: string | null;
  validTo?: string | null;
  publishedAt?: string | null;
  publishedBy?: string | null;
  createdAt: string;
}

export interface Clause {
  id: string;
  code: string;
  name: string;
  description?: string | null;
  status: OrgUnitStatus;
  versions?: ClauseVersion[];
}

export interface MatrixClause {
  id: string;
  matrixId: string;
  clauseId: string;
  clause?: Clause;
  sequence: number;
  mandatory: boolean;
}

export interface ContractMatrix {
  id: string;
  code: string;
  name: string;
  documentType: ContractDocumentType;
  legalRegimeId?: string | null;
  legalRegime?: LaborRegime | null;
  contractTypeId?: string | null;
  contractType?: ContractType | null;
  templateId: string;
  template?: ContractTemplate;
  priority: number;
  automaticGeneration: boolean;
  requiresApproval: boolean;
  requiresSignature: boolean;
  validFrom: string;
  validTo?: string | null;
  status: ContractMatrixStatus;
  clauses?: MatrixClause[];
  createdBy?: string | null;
  updatedBy?: string | null;
}

export type DocumentTokenDataType = "STRING" | "DATE" | "DECIMAL" | "BOOLEAN";

export interface DocumentTokenDefinition {
  id: string;
  code: string;
  namespace: string;
  name: string;
  dataType: DocumentTokenDataType;
  description?: string | null;
  sourceEntity?: string | null;
  required: boolean;
  sensitive: boolean;
  active: boolean;
}

export interface GeneratedDocumentToken {
  id: string;
  documentId: string;
  tokenCode: string;
  rawValue?: string | null;
  formattedValue?: string | null;
}

export interface GeneratedDocument {
  id: string;
  documentNumber: string;
  matrixId: string;
  matrix?: ContractMatrix;
  matrixCodeSnapshot: string;
  templateVersionId: string;
  templateVersion?: ContractTemplateVersion;
  employeeId: string;
  employee?: Employee;
  contractId: string;
  contract?: Contract;
  documentType: ContractDocumentType;
  documentDate: string;
  effectiveDate: string;
  generatedAt: string;
  generatedBy?: string | null;
  status: GeneratedDocumentStatus;
  content: string;
  contentHash: string;
  cancelledAt?: string | null;
  cancelledBy?: string | null;
  cancelReason?: string | null;
  tokens?: GeneratedDocumentToken[];
}

// ---------------------------------------------------------------------------
// Carrera Funcionaria APS (Ley N°19.378)
// ---------------------------------------------------------------------------

export interface ApsLaborInstitution {
  id: string;
  code: string;
  name: string;
  institutionType: string;
  aps: boolean;
  publicSector: boolean;
  effectiveFrom: string;
  effectiveTo?: string | null;
  active: boolean;
}

export type ApsServiceExclusionType =
  "UNPAID_LEAVE" | "UNRECOGNIZED_SERVICE" | "SERVICE_INTERRUPTION" | "OTHER";

export interface ApsServiceExclusion {
  id: string;
  serviceId: string;
  exclusionType: ApsServiceExclusionType;
  startDate: string;
  endDate: string;
  days: number;
  affectsBiennium: boolean;
  reason?: string | null;
  legalReference?: string | null;
}

export interface ApsRecognizedService {
  id: string;
  employeeId: string;
  institutionId: string;
  institution?: ApsLaborInstitution;
  bienniumId?: string | null;
  serviceType: string;
  legalRelationship?: string | null;
  positionName?: string | null;
  startDate: string;
  endDate?: string | null;
  calendarDays: number;
  recognizedDays: number;
  excludedDays: number;
  apsService: boolean;
  publicService: boolean;
  municipalService: boolean;
  recognized: boolean;
  recognitionDate?: string | null;
  resolutionNumber?: string | null;
  effectiveFrom: string;
  effectiveTo?: string | null;
  status: string;
  exclusions?: ApsServiceExclusion[];
}

export type ApsBienniumStatus =
  "IN_PROGRESS" | "COMPLETED" | "RECOGNIZED" | "SUSPENDED" | "ANNULLED";

export interface ApsBiennium {
  id: string;
  employeeId: string;
  employee?: {
    id: string;
    firstName: string;
    lastName: string;
    secondLastName?: string | null;
    rut?: string | null;
  };
  bienniumNumber: number;
  periodStartDate: string;
  periodEndDate?: string | null;
  recognizedServiceDays: number;
  excludedDays: number;
  completionDate?: string | null;
  effectiveDate?: string | null;
  experiencePoints?: string | null;
  recognitionResolution?: string | null;
  recognitionDate?: string | null;
  status: ApsBienniumStatus;
  recognizedServices?: ApsRecognizedService[];
}

export interface ApsTrainingType {
  id: string;
  code: string;
  name: string;
}

export interface ApsTrainingTechnicalLevel {
  id: string;
  code: string;
  name: string;
  factor: string;
}

export interface EducationInstitution {
  id: string;
  code: string;
  name: string;
}

export interface ApsTrainingActivity {
  id: string;
  code: string;
  name: string;
  trainingTypeId: string;
  trainingType?: ApsTrainingType;
  institutionId: string;
  institution?: EducationInstitution;
  pedagogicalHours: number;
  technicalLevelId: string;
  technicalLevel?: ApsTrainingTechnicalLevel;
  status: string;
  /** Art. 45 DS 1.889: incluida en el Programa de Capacitación Municipal. */
  includedInMunicipalProgram?: boolean;
}

export type ApsTrainingParticipationStatus =
  | "REGISTERED"
  | "IN_PROGRESS"
  | "APPROVED"
  | "FAILED"
  | "RECOGNIZED"
  | "REJECTED";

export interface EmployeeApsTraining {
  id: string;
  employeeId: string;
  trainingActivityId: string;
  trainingActivity?: ApsTrainingActivity;
  trainingYearId: string;
  registrationDate: string;
  attendancePercentage?: string | null;
  finalGrade?: string | null;
  approved?: boolean | null;
  durationPoints?: string | null;
  evaluationFactor?: string | null;
  technicalFactor?: string | null;
  calculatedPoints?: string | null;
  recognizedPoints?: string | null;
  careerYear: number;
  status: ApsTrainingParticipationStatus;
  /** APS-01: resultado del motor de puntajes (solo lectura). */
  calcStatus?: 'SIN_CALCULO' | 'CALCULADO' | 'PENDIENTE' | 'NO_COMPUTABLE';
  calcReasons?: string[] | null;
  registeredBy?: string | null;
  technicalValidatedBy?: string | null;
  recognizedBy?: string | null;
  recognitionResolution?: string | null;
  rejectionReason?: string | null;
}

export interface ApsEmployeeTrainingYear {
  id: string;
  employeeId: string;
  employee?: {
    id: string;
    firstName: string;
    lastName: string;
    secondLastName?: string | null;
    rut?: string | null;
  };
  year: number;
  earnedPoints: string;
  recognizedPoints: string;
  computablePoints: string;
  annualLimit?: string | null;
  careerAccumulatedPoints: string;
  closed: boolean;
  closingDate?: string | null;
  trainings?: EmployeeApsTraining[];
  /** APS-01: libro anual (art. 54) asentado por el motor. */
  carriedInPoints?: string;
  pendingExcessPoints?: string;
  careerCapExcessPoints?: string;
  blockedPoints?: string;
  ledgerVersion?: number;
}

export interface ApsHealthFacility {
  id: string;
  code: string;
  name: string;
}

export interface ApsEmployeeCategory {
  id: string;
  code: string;
  name: string;
}

export interface ApsContractProfile {
  id: string;
  contractId: string;
  categoryId: string;
  category?: ApsEmployeeCategory;
  careerLevel: number;
  facilityId: string;
  facility?: ApsHealthFacility;
  weeklyHours: number;
  baseSalaryAmount: string;
  primaryCareAssignmentAmount?: string | null;
  zonePercentage?: string | null;
  zoneAmount?: string | null;
  difficultPerformancePercentage?: string | null;
  difficultPerformanceAmount?: string | null;
  responsibilityPercentage?: string | null;
  responsibilityAmount?: string | null;
  meritPercentage?: string | null;
  meritAmount?: string | null;
  specialAssignmentAmount?: string | null;
  postgraduateAssignmentAmount?: string | null;
  totalApsAssignments: string;
  effectiveFrom: string;
  effectiveTo?: string | null;
  version: number;
  status: string;
}

/** Catálogo de atributos de Persona servido por GET /employees/options. */
export interface PersonOption {
  value: string;
  label: string;
  chileanRun?: boolean;
}

export interface PersonOptions {
  documentTypes: PersonOption[];
  sexes: PersonOption[];
  maritalStatuses: PersonOption[];
}

export interface CodeNameCatalog {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
}

/** Campos comunes de los registros asociados a Persona con fecha efectiva. */
export interface EffectiveRecord {
  id: string;
  employeeId: string;
  effectiveFrom: string;
  effectiveTo?: string | null;
  status: "ACTIVE" | "INACTIVE";
  createdBy?: string | null;
  updatedBy?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EmployeeAddress extends EffectiveRecord {
  addressTypeId: string;
  addressType?: CodeNameCatalog;
  street: string;
  streetNumber?: string | null;
  unit?: string | null;
  reference?: string | null;
  postalCode?: string | null;
  countryId: string;
  country?: Country;
  regionId?: string | null;
  region?: Region | null;
  communeId?: string | null;
  commune?: Commune | null;
}

export interface EmployeePhone extends EffectiveRecord {
  phoneTypeId: string;
  phoneType?: CodeNameCatalog;
  countryCode?: string | null;
  number: string;
  extension?: string | null;
  contactName?: string | null;
  notes?: string | null;
}

export type AnnexManagementMode = "ANNEX_MAINTAINER" | "READ_ONLY" | "EXTERNAL_MODULE";

export interface ContractAnnexType {
  id: string;
  code: string;
  name: string;
  managementMode: AnnexManagementMode;
  managingModule?: string | null;
  requiresCostCenter: boolean;
  isActive: boolean;
}

export interface ContractAnnex {
  id: string;
  contractId: string;
  annexTypeId: string;
  annexType: ContractAnnexType;
  matrixId?: string | null;
  matrix?: Pick<ContractMatrix, "id" | "code" | "name"> | null;
  generatedDocumentId?: string | null;
  generatedDocument?: GeneratedDocumentSummary | null;
  costCenterId?: string | null;
  costCenter?: CostCenter | null;
  eventReasonId?: string | null;
  eventReason?: EventReason | null;
  description?: string | null;
  effectiveFrom: string;
  effectiveTo?: string | null;
  status: "ACTIVE" | "INACTIVE";
  validity: AgreementValidity;
  /** Texto de solo lectura cuando el tipo lo administra otro módulo (ej. Extensión Horaria). */
  readOnlyReason: string | null;
  createdBy?: string | null;
  createdAt: string;
}

// ---------------------------------------------------------------------------
// Parámetros legales y económicos (Fase 13 / B2)
// ---------------------------------------------------------------------------
export type LegalParameterStatus = "DRAFT" | "APPROVED" | "ANNULLED";
export type LegalParameterPeriodicity = "DAILY" | "MONTHLY" | "RANGE";
export type LegalParameterFailure = "UNKNOWN_PARAMETER" | "NOT_CALCULABLE" | "NOT_FOUND" | "NOT_APPROVED" | "EXAMPLE_ONLY" | "EXPIRED";

export interface TaxBracketRow {
  id?: string;
  fromUtm: string;
  toUtm: string | null;
  factor: string;
  deductionUtm: string;
}

export interface LegalParameterVersion {
  id: string;
  parameterCode: string;
  parameterName: string;
  category?: string | null;
  scopeKey: string;
  version: number;
  numericValue: string | null;
  unit?: string | null;
  periodicity: LegalParameterPeriodicity;
  effectiveFrom: string;
  effectiveTo: string | null;
  status: LegalParameterStatus;
  isExample: boolean;
  legalReference?: string | null;
  articleNumber?: string | null;
  sourceName?: string | null;
  sourceUrl?: string | null;
  sourceDocument?: string | null;
  sourcePublishedAt?: string | null;
  verificationNotes?: string | null;
  approvedBy?: string | null;
  approvedAt?: string | null;
  annulledBy?: string | null;
  annulledAt?: string | null;
  annulReason?: string | null;
  lockedAt?: string | null;
  lockedThrough?: string | null;
  normativeStatus: "UNVERIFIED" | "VERIFIED";
  verifiedBy?: string | null;
  verifiedAt?: string | null;
  approvalOrigin?: "MAINTAINER" | "IMPLEMENTATION_LOAD" | null;
  loadBatch?: string | null;
  ratifiedBy?: string | null;
  ratifiedAt?: string | null;
  createdBy?: string | null;
  createdAt: string;
  taxBrackets?: TaxBracketRow[];
}

/** Tabla mensual del Impuesto Único en pesos, generada con la UTM del mes y la tabla normativa. */
export interface IuscMonthlyTable {
  period: string;
  utm: { value: string; parameterId: string; version: number; sourceName: string | null };
  normative: { parameterId: string; version: number; effectiveFrom: string; effectiveTo: string | null; sourceName: string | null; sourceUrl: string | null };
  rounding: string;
  rows: Array<{ order: number; fromUtm: string; toUtm: string | null; factor: string; deductionUtm: string; fromClp: string; toClp: string | null; deductionClp: string; exempt: boolean }>;
}

export interface LegalParameterCatalogScope {
  scopeRef: string | null;
  label: string;
  current: {
    id: string; version: number; numericValue: string | null; effectiveFrom: string; effectiveTo: string | null; sourceName: string | null; lockedAt: string | null;
    normativeStatus: "UNVERIFIED" | "VERIFIED"; approvalOrigin: "MAINTAINER" | "IMPLEMENTATION_LOAD" | null; loadBatch: string | null; ratifiedAt: string | null;
  } | null;
  failure: LegalParameterFailure | null;
  failureMessage: string | null;
  /** Versiones aprobadas ya terminadas (solo parámetros por rango). */
  history: LegalParameterBrief[];
  /** Versiones aprobadas que comienzan después de la fecha consultada. */
  future: LegalParameterBrief[];
  /** Motivos por los que requiere actualización (vacío = al día, sigue rigiendo). */
  needsUpdate: Array<{ reason: string; blocking: boolean; message: string }>;
}

export interface LegalParameterBrief {
  id: string; version: number; numericValue: string | null; effectiveFrom: string; effectiveTo: string | null; status: LegalParameterStatus; sourceName: string | null; sourceUrl: string | null;
}

export type LegalParameterNature = "PERIODICO" | "PROLONGADO" | "ANUAL" | "GRADUAL";

export interface LegalParameterChange {
  id: string; legalParameterId: string; parameterCode: string; version: number; field: string; oldValue: string | null; newValue: string | null; reason: string | null; changedBy: string | null; changedAt: string;
}

export interface LegalParameterCatalogEntry {
  /** UF y UTM: la fuente oficial la asigna el sistema (solo se piden valor y fecha). */
  autoSource?: { name: string; url: string };
  code: string;
  name: string;
  category: string;
  unit: string;
  periodicity: LegalParameterPeriodicity;
  valueType: "NUMBER" | "TABLE";
  scope: "GLOBAL" | "AFP" | "LEGAL_ENTITY";
  decimals: number;
  officialSource: string;
  legalBasisHint: string;
  description: string;
  role?: "RATE" | "CONTROL_TOTAL" | "DEPRECATED";
  nature: LegalParameterNature;
  reviewAfterMonths: number | null;
  drafts: number;
  examples: number;
  scopes: LegalParameterCatalogScope[];
}

export interface LegalParameterCatalog {
  asOf: string;
  categories: Record<string, string>;
  natures: Record<LegalParameterNature, string>;
  parameters: LegalParameterCatalogEntry[];
}

// ---------------------------------------------------------------------------
// Calendario y procesos de nómina (Fase 13 / B3)
// ---------------------------------------------------------------------------
export interface PayrollCalendar {
  id: string;
  payrollPeriodId: string;
  legalEntityId: string | null;
  laborRegimeId: string | null;
  integrationFrom: string;
  integrationTo: string;
  regularFrom: string;
  regularTo: string;
  correctionFrom: string;
  correctionTo: string;
  notes?: string | null;
  payrollPeriod?: { id: string; code: string | null; month: number; year: number };
  legalEntity?: { id: string; code: string; name: string } | null;
  laborRegime?: { id: string; code: string; name: string } | null;
}

export type PayrollProcessStatus = "PLANNED" | "INTEGRATION_OPEN" | "CALCULATION_OPEN" | "CALCULATED" | "DRAFT" | "APPROVED" | "CLOSED" | "CANCELLED";

export interface PayrollGate {
  allowed: boolean;
  reasons: string[];
}

export interface PayrollProcessView {
  id: string;
  type: "REGULAR" | "CORRECTION";
  correctionNumber: number | null;
  status: PayrollProcessStatus;
  statusLabel: string;
  description?: string | null;
  payrollPeriodId: string;
  legalEntityId: string;
  laborRegimeId: string;
  paymentLockedAt: string | null;
  closedAt: string | null;
  closedBy: string | null;
  activeRunId: string | null;
  today: string;
  payrollPeriod: { id: string; code: string | null; month: number; year: number };
  legalEntity: { id: string; code: string; name: string };
  laborRegime: { id: string; code: string; name: string; engineRegime: string | null };
  _count: { results: number; corrections: number };
  regularProcess?: { id: string; status: PayrollProcessStatus } | null;
  calendar: null | {
    id: string;
    scope: "COMUN" | "ESPECIFICA";
    integration: { from: string; to: string };
    regular: { from: string; to: string };
    correction: { from: string; to: string };
  };
  gates: { integration: PayrollGate; regularCalculation: PayrollGate; close: PayrollGate; correction: PayrollGate };
  operations: { openIntegration: boolean; openCalculation: boolean; calculate: boolean; close: boolean; createCorrection: boolean; cancel: boolean };
  events?: Array<{ id: string; fromStatus: PayrollProcessStatus | null; toStatus: PayrollProcessStatus; reason: string | null; createdBy: string | null; createdAt: string }>;
}
