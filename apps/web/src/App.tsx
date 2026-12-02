import { BrowserRouter, Route, Routes } from "react-router-dom";
import { AuthProvider } from "./auth/AuthContext";
import { RequireAuth } from "./components/RequireAuth";
import { RequireRole } from "./components/RequireRole";
import { Layout } from "./components/Layout";
import { LoginPage } from "./pages/LoginPage";
import { DataClassesPage } from "./pages/DataClassesPage";
import { ConceptMasterPage } from "./pages/ConceptMasterPage";
import { PayrollAccountingPage } from "./pages/PayrollAccountingPage";
import { TargetGroupsPage } from "./pages/TargetGroupsPage";
import { AccumulatorsPage } from "./pages/AccumulatorsPage";
import { PayrollSimulatorPage } from "./pages/PayrollSimulatorPage";
import { PayrollTracePage } from "./pages/PayrollTracePage";
import { BienniumFactorsPage } from "./pages/BienniumFactorsPage";
import { BienniumControlPage } from "./pages/BienniumControlPage";
import { HrSupplementalPage } from "./pages/HrSupplementalPage";
import { EmployeesPage } from "./pages/EmployeesPage";
import { EmployeeDetailPage } from "./pages/EmployeeDetailPage";
import { EmployeeMovementsPage } from "./pages/EmployeeMovementsPage";
import { EmployeeBankAccountsPage } from "./pages/EmployeeBankAccountsPage";
import { LegalEntitiesPage } from "./pages/LegalEntitiesPage";
import { BusinessUnitsPage } from "./pages/BusinessUnitsPage";
import { DivisionsPage } from "./pages/DivisionsPage";
import { DepartmentsPage } from "./pages/DepartmentsPage";
import { OrgStructurePage } from "./pages/OrgStructurePage";
import { OrgDesignerPage } from "./pages/OrgDesignerPage";
import { OrgImportPage } from "./pages/OrgImportPage";
import { PositionCatalogsPage } from "./pages/PositionCatalogsPage";
import { UnionOrganizationsPage } from "./pages/UnionOrganizationsPage";
import { UnionsPage } from "./pages/UnionsPage";
import { CostCentersPage } from "./pages/CostCentersPage";
import { CargosPage } from "./pages/CargosPage";
import { SalaryBandsPage } from "./pages/SalaryBandsPage";
import { ProfessionsPage } from "./pages/ProfessionsPage";
import { PositionsPage } from "./pages/PositionsPage";
import { ContractsPage } from "./pages/ContractsPage";
import { ContractRegimesPage } from "./pages/ContractRegimesPage";
import { EventReasonConfigPage } from "./pages/EventReasonConfigPage";
import { PersonRelationsPage } from "./pages/PersonRelationsPage";
import { LeavesPage } from "./pages/LeavesPage";
import { MedicalLeavesPage } from "./pages/MedicalLeavesPage";
import { EconomicControlPage } from "./pages/EconomicControlPage";
import { FamilyGroupPage } from "./pages/FamilyGroupPage";
import { FamilyAllowanceImportPage } from "./pages/FamilyAllowanceImportPage";
import { FamilyAllowanceControlPage } from "./pages/FamilyAllowanceControlPage";
import { TeamRequestsPage } from "./pages/TeamRequestsPage";
import { PayrollPeriodsPage } from "./pages/PayrollPeriodsPage";
import { PayrollPeriodDetailPage } from "./pages/PayrollPeriodDetailPage";
import { CatalogsPage } from "./pages/CatalogsPage";
import { SystemParametersPage } from './pages/SystemParametersPage';
import { PayrollRegularizationsPage } from "./pages/PayrollRegularizationsPage";
import { BankFormatsPage, BankPaymentsPage } from "./pages/BankPaymentsPage";
import { ExtraPaymentsPage, PayrollMassPage } from "./pages/PayrollMassPage";
import { TaxDeclarationsPage } from "./pages/TaxDeclarationsPage";
import { PrivacyAssessmentsPage, PrivacyAuditPage, PrivacyIncidentsPage, PrivacyPoliciesPage, PrivacyRequestsPage, PrivacySecurityPage, PrivacyTreatmentsPage } from "./pages/PrivacyPage";
import { SeparationAuditPage, SeparationCalcPage, SeparationDetailPage, SeparationLegalPage, SeparationNoticesPage, SeparationPaymentsPage, SeparationRatificationPage, SeparationRequestsPage } from "./pages/SeparationsPage";
import { JudicialAuditPage, JudicialControlPage, JudicialDestinationsPage, JudicialOrderPage, JudicialOrdersPage, JudicialPaymentsPage, JudicialResolutionsPage } from "./pages/JudicialRetentionsPage";
import { HonorarioConfigPage, HonorarioExtraPage, HonorarioObligationPage, HonorarioPayrollPage, HonorariosPage } from "./pages/HonorariosPage";
import { HonorarioHistoryPage, HonorarioImputationsPage, HonorarioProviderPage, HonorarioProvidersPage, HonorarioQueuePage, HonorarioReadinessPage, HonorarioTransfersPage } from "./pages/HonorariosViews";
import { LegalParametersPage } from "./pages/LegalParametersPage";
import { PayrollCalendarPage } from "./pages/PayrollCalendarPage";
import { PayrollProcessesPage } from "./pages/PayrollProcessesPage";
import { IntegrationInboxPage } from "./pages/IntegrationInboxPage";
import { GeoCatalogsPage } from "./pages/GeoCatalogsPage";
import { PayrollFormulasPage } from "./pages/PayrollFormulasPage";
import { ContractDocumentsPage } from "./pages/ContractDocumentsPage";
import { GeneratedDocumentPreviewPage } from "./pages/GeneratedDocumentPreviewPage";
import { PayslipLookupPage } from "./pages/PayslipLookupPage";
import { HonorariosBookPage, LreConfigPage, LreExportPage, PayrollBookPage } from "./pages/PayrollBooksPage";
import { PreviredPage } from "./pages/PreviredPage";
import { PlaceholderPage } from "./pages/PlaceholderPage";
import { ApsCatalogsPage } from "./pages/ApsCatalogsPage";
import { ApsBienniumsPage } from "./pages/ApsBienniumsPage";
import { ApsTrainingYearsPage } from "./pages/ApsTrainingYearsPage";
import { ApsCareerPage } from "./pages/ApsCareerPage";
import { EarningsImputationPage } from "./pages/EarningsImputationPage";
import { ConceptCreationPage } from "./pages/ConceptCreationPage";
import { CalculationProcessPage } from "./pages/CalculationProcessPage";
import { CorrectionWizardPage } from "./pages/CorrectionWizardPage";
import { EmployeePortalPage } from "./pages/EmployeePortalPage";
import { SecurityPage } from "./pages/SecurityPage";
import { WorkRequestsPage } from "./pages/WorkRequestsPage";
import { DashboardPage } from "./pages/DashboardPage";
import { DocumentManagementPage } from "./pages/DocumentManagementPage";
import { ElectronicSignaturePage } from "./pages/ElectronicSignaturePage";
import { DOCUMENT_MODULES, ELECTRONIC_SIGNATURE } from "./navigation/documentModules";
import { useParams } from "react-router-dom";
import { PortalApp, VerifyCertificatePage } from "./colaborador/PortalApp";
import { AssistPortal } from "./colaborador/AssistPortal";
import { VacationsAdminPage } from "./pages/VacationsAdminPage";
import { DocumentVerificationPage } from "./pages/DocumentVerificationPage";

function VerifyRoute() { const { code = "" } = useParams(); return <VerifyCertificatePage code={code} />; }

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          {/* Portal del Colaborador: sesión propia por cookie, separada del panel administrativo. */}
          <Route path="/colaborador/*" element={<PortalApp />} />
          <Route path="/verificar/:code" element={<VerifyRoute />} />
          {/* DOC-01: verificación pública de documentos (destino del QR) */}
          <Route path="/verificar-documento/:code" element={<DocumentVerificationPage />} />
          <Route path="/verificar-documento" element={<DocumentVerificationPage />} />
          <Route
            element={
              <RequireAuth>
                <Layout />
              </RequireAuth>
            }
          >
            <Route
              path="/"
              element={
                <RequireRole roles={["ADMIN", "RRHH"]} permission="people.view">
                  <DashboardPage />
                </RequireRole>
              }
            />
            <Route
              path="/employees"
              element={
                <RequireRole roles={["ADMIN", "RRHH"]} permission="people.view">
                  <EmployeesPage />
                </RequireRole>
              }
            />
            <Route path="/portal" element={<EmployeePortalPage />} />
            <Route path="/portal/asistencia/*" element={<RequireRole roles={["ADMIN"]} permission="portal.assist"><AssistPortal /></RequireRole>} />
            <Route path="/vacations/admin" element={<RequireRole roles={["ADMIN"]} permission="vacations.view"><VacationsAdminPage /></RequireRole>} />
            <Route path="/employees/:id" element={<EmployeeDetailPage />} />
            <Route path="/movements" element={<EmployeeMovementsPage />} />
            <Route
              path="/bank-accounts"
              element={<EmployeeBankAccountsPage />}
            />
            <Route
              path="/legal-entities"
              element={
                <RequireRole roles={["ADMIN"]} permission="people.manage">
                  <LegalEntitiesPage />
                </RequireRole>
              }
            />
            <Route
              path="/business-units"
              element={
                <RequireRole roles={["ADMIN"]} permission="people.manage">
                  <BusinessUnitsPage />
                </RequireRole>
              }
            />
            <Route
              path="/divisions"
              element={
                <RequireRole roles={["ADMIN"]} permission="people.manage">
                  <DivisionsPage />
                </RequireRole>
              }
            />
            <Route path="/org-designer" element={<OrgDesignerPage />} />
            <Route path="/org-import" element={<RequireRole roles={["ADMIN"]}><OrgImportPage /></RequireRole>} />
            <Route path="/position-catalogs" element={<PositionCatalogsPage />} />
            <Route path="/salary-bands" element={<SalaryBandsPage />} />
            <Route path="/professions" element={<ProfessionsPage />} />
            <Route path="/union-organizations" element={<UnionOrganizationsPage />} />
            <Route path="/unions" element={<UnionsPage />} />
            <Route path="/org-structure" element={<RequireRole roles={["ADMIN", "RRHH"]}><OrgStructurePage /></RequireRole>} />
            <Route path="/departments" element={<DepartmentsPage />} />
            <Route
              path="/cost-centers"
              element={
                <RequireRole roles={["ADMIN"]} permission="payroll.manage" maintainer="/cost-centers">
                  <CostCentersPage />
                </RequireRole>
              }
            />
            <Route
              path="/cargos"
              element={
                <RequireRole roles={["ADMIN"]} permission="people.manage" maintainer="/cargos">
                  <CargosPage />
                </RequireRole>
              }
            />
            <Route path="/positions" element={<PositionsPage />} />
            <Route path="/contracts" element={<ContractsPage />} />
            <Route path="/contract-regimes" element={<ContractRegimesPage />} />
            <Route path="/event-reason-config" element={<EventReasonConfigPage />} />
            <Route path="/vinculaciones" element={<PersonRelationsPage />} />
            <Route path="/leaves" element={<LeavesPage />} />
            <Route path="/medical-leaves" element={<MedicalLeavesPage />} />
            <Route path="/medical-leaves/economic-control" element={<EconomicControlPage />} />
            <Route path="/family-group" element={<FamilyGroupPage />} />
            <Route path="/family-allowance/import" element={<FamilyAllowanceImportPage />} />
            <Route path="/family-allowance/control" element={<FamilyAllowanceControlPage />} />
            <Route path="/work-requests" element={<WorkRequestsPage />} />
            <Route path="/team-requests" element={<TeamRequestsPage />} />
            <Route path="/payroll-periods" element={<PayrollPeriodsPage />} />
            <Route
              path="/payroll-periods/:id"
              element={<PayrollPeriodDetailPage />}
            />
            <Route path="/catalogs" element={<CatalogsPage />} />
            <Route path="/system-parameters" element={<SystemParametersPage />} />
            <Route path="/legal-parameters" element={<LegalParametersPage />} />
            <Route path="/payroll-calendar" element={<PayrollCalendarPage />} />
            <Route path="/payroll-processes" element={<PayrollProcessesPage />} />
            <Route path="/payroll-corrections/:id" element={<CorrectionWizardPage />} />
            <Route path="/payroll-regularizations" element={<PayrollRegularizationsPage />} />
            <Route path="/payroll-regularizations/:id" element={<PayrollRegularizationsPage />} />
            <Route path="/bank-formats" element={<BankFormatsPage />} />
            <Route path="/bank-payments" element={<BankPaymentsPage />} />
            <Route path="/bank-payments/:id" element={<BankPaymentsPage />} />
            <Route path="/payroll-mass" element={<PayrollMassPage />} />
            <Route path="/payroll-mass/:id" element={<PayrollMassPage />} />
            <Route path="/extra-payments" element={<ExtraPaymentsPage />} />
            <Route path="/extra-payments/:id" element={<ExtraPaymentsPage />} />
            <Route path="/privacy/tratamientos" element={<PrivacyTreatmentsPage />} />
            <Route path="/privacy/politicas" element={<PrivacyPoliciesPage />} />
            <Route path="/privacy/derechos" element={<PrivacyRequestsPage />} />
            <Route path="/privacy/seguridad" element={<PrivacySecurityPage />} />
            <Route path="/privacy/incidentes" element={<PrivacyIncidentsPage />} />
            <Route path="/privacy/evaluaciones" element={<PrivacyAssessmentsPage />} />
            <Route path="/privacy/auditoria" element={<PrivacyAuditPage />} />
            <Route path="/separations/solicitudes" element={<SeparationRequestsPage />} />
            <Route path="/separations/detalle/:id" element={<SeparationDetailPage />} />
            <Route path="/separations/evaluacion" element={<SeparationLegalPage />} />
            <Route path="/separations/evaluacion/:id" element={<SeparationLegalPage />} />
            <Route path="/separations/calculo" element={<SeparationCalcPage />} />
            <Route path="/separations/calculo/:id" element={<SeparationCalcPage />} />
            <Route path="/separations/cartas" element={<SeparationNoticesPage />} />
            <Route path="/separations/cartas/:id" element={<SeparationNoticesPage />} />
            <Route path="/separations/ratificacion" element={<SeparationRatificationPage />} />
            <Route path="/separations/ratificacion/:id" element={<SeparationRatificationPage />} />
            <Route path="/separations/pagos" element={<SeparationPaymentsPage />} />
            <Route path="/separations/auditoria" element={<SeparationAuditPage />} />
            <Route path="/judicial-retentions/expedientes" element={<JudicialOrdersPage />} />
            <Route path="/judicial-retentions/expedientes/:id" element={<JudicialOrderPage />} />
            <Route path="/judicial-retentions/resoluciones" element={<JudicialResolutionsPage />} />
            <Route path="/judicial-retentions/destinatarios" element={<JudicialDestinationsPage />} />
            <Route path="/judicial-retentions/control" element={<JudicialControlPage />} />
            <Route path="/judicial-retentions/pagos" element={<JudicialPaymentsPage />} />
            <Route path="/judicial-retentions/auditoria" element={<JudicialAuditPage />} />
            <Route path="/honorarios" element={<HonorariosPage />} />
            <Route path="/honorarios/contratos/:id" element={<HonorariosPage />} />
            <Route path="/honorarios/obligaciones/:id" element={<HonorarioObligationPage />} />
            <Route path="/honorarios/prestadores" element={<HonorarioProvidersPage />} />
            <Route path="/honorarios/prestadores/:id" element={<HonorarioProviderPage />} />
            <Route path="/honorarios/boletas" element={<HonorarioQueuePage kind="boletas" />} />
            <Route path="/honorarios/informes" element={<HonorarioQueuePage kind="informes" />} />
            <Route path="/honorarios/recepcion" element={<HonorarioQueuePage kind="recepcion" />} />
            <Route path="/honorarios/imputaciones" element={<HonorarioImputationsPage />} />
            <Route path="/honorarios/transferencias" element={<HonorarioTransfersPage />} />
            <Route path="/honorarios/preparacion-pagos" element={<HonorarioReadinessPage />} />
            <Route path="/honorarios/historial" element={<HonorarioHistoryPage />} />
            <Route path="/honorarios/nomina" element={<HonorarioPayrollPage />} />
            <Route path="/honorarios/extraordinarios" element={<HonorarioExtraPage />} />
            <Route path="/honorarios/configuracion" element={<HonorarioConfigPage />} />
            <Route path="/tax-declarations" element={<TaxDeclarationsPage />} />
            <Route path="/tax-declarations/:id" element={<TaxDeclarationsPage />} />
            <Route path="/integration-inbox" element={<IntegrationInboxPage />} />
            <Route path="/geo-catalogs" element={<GeoCatalogsPage />} />
            <Route path="/payroll-formulas" element={<PayrollFormulasPage />} />
            <Route path="/data-classes" element={<DataClassesPage />} />
            <Route path="/concept-master" element={<ConceptMasterPage />} />
            <Route path="/payroll-accounting" element={<RequireRole roles={["ADMIN"]} permission="accounting.view"><PayrollAccountingPage /></RequireRole>} />
            <Route path="/target-groups" element={<TargetGroupsPage />} />
            <Route path="/accumulators" element={<AccumulatorsPage />} />
            <Route path="/payroll-simulator" element={<PayrollSimulatorPage />} />
            <Route path="/payroll-trace" element={<PayrollTracePage />} />
            <Route path="/biennium-factors" element={<BienniumFactorsPage />} />
            <Route path="/biennium-control" element={<BienniumControlPage />} />
            <Route path="/hr-supplemental" element={<HrSupplementalPage />} />
            <Route
              path="/contract-documents"
              element={<ContractDocumentsPage />}
            />
            <Route
              path="/contract-documents/:id/preview"
              element={<GeneratedDocumentPreviewPage />}
            />
            <Route path="/aps-catalogs" element={<ApsCatalogsPage />} />
            <Route path="/aps-bienniums" element={<ApsBienniumsPage />} />
            <Route path="/aps-career" element={<ApsCareerPage />} />
            <Route
              path="/aps-training-years"
              element={<ApsTrainingYearsPage />}
            />
            <Route
              path="/earnings-imputation"
              element={
                <RequireRole roles={["ADMIN"]} permission="payroll.manage">
                  <EarningsImputationPage />
                </RequireRole>
              }
            />
            <Route
              path="/deductions-imputation"
              element={
                <RequireRole roles={["ADMIN"]} permission="payroll.manage">
                  <PlaceholderPage title="Imputación de Descuentos" />
                </RequireRole>
              }
            />
            <Route
              path="/concept-creation"
              element={
                <RequireRole roles={["ADMIN"]} permission="payroll.manage">
                  <ConceptCreationPage />
                </RequireRole>
              }
            />
            <Route
              path="/calculation-process"
              element={
                <RequireRole roles={["ADMIN"]} permission="payroll.manage">
                  <CalculationProcessPage />
                </RequireRole>
              }
            />
            <Route
              path="/consistency-tests"
              element={
                <RequireRole roles={["ADMIN"]} permission="payroll.manage">
                  <PlaceholderPage title="Test de Consistencias" />
                </RequireRole>
              }
            />
            <Route
              path="/previred-file"
              element={
<PreviredPage />
              }
            />
            <Route
              path="/social-credits"
              element={
                <RequireRole roles={["ADMIN"]} permission="payroll.manage">
                  <PlaceholderPage title="Créditos Sociales" />
                </RequireRole>
              }
            />
            <Route
              path="/attendance-records"
              element={
                <RequireRole roles={["ADMIN"]} permission="payroll.manage">
                  <PlaceholderPage title="Reg. Atrasos e Inasistencia" />
                </RequireRole>
              }
            />
            <Route path="/payslip-lookup" element={<PayslipLookupPage />} />
            <Route path="/payroll-books/remuneraciones" element={<PayrollBookPage />} />
            <Route path="/payroll-books/lre" element={<LreExportPage />} />
            <Route path="/payroll-books/configuracion" element={<LreConfigPage />} />
            <Route path="/payroll-books/honorarios" element={<HonorariosBookPage />} />
            <Route path="/security/roles" element={<SecurityPage mode="roles" />} />
            <Route path="/security/users" element={<SecurityPage mode="users" />} />
            {/* GPR-GD Gestión Documental y GPR-FE Firma Electrónica: cada opción abre su vista; acceso por permiso RBAC del módulo. */}
            {DOCUMENT_MODULES.flatMap((section) =>
              section.options.map((option) => (
                <Route
                  key={option.path}
                  path={option.path}
                  element={
                    <RequireRole roles={["ADMIN"]} permission={option.permission ?? section.permission}>
                      {section === ELECTRONIC_SIGNATURE
                        ? <ElectronicSignaturePage view={option.view} />
                        : <DocumentManagementPage view={option.view} />}
                    </RequireRole>
                  }
                />
              )),
            )}
          </Route>
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}
