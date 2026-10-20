import { useEffect, useMemo, useState, type FormEvent } from "react";
import { api, ApiError } from "../api/client";
import type {
  CostCenter,
  Department,
  Employee,
  PayrollPeriod,
  PayrollRun,
  PayrollRunScope,
} from "../api/types";

type PayrollRunType =
  | "REGULAR"
  | "CORRECTION"
  | "RETROACTIVE"
  | "OFF_CYCLE";

const MONTHS = [
  "Enero",
  "Febrero",
  "Marzo",
  "Abril",
  "Mayo",
  "Junio",
  "Julio",
  "Agosto",
  "Septiembre",
  "Octubre",
  "Noviembre",
  "Diciembre",
];

const SCOPE_LABEL: Record<PayrollRunScope, string> = {
  GLOBAL: "Proc/Global",
  AREA: "Proc/Área",
  COST_CENTER: "Proc/C.costo",
  EMPLOYEE: "Proc/Colaborador",
};

const RUN_TYPE_LABEL: Record<PayrollRunType, string> = {
  REGULAR: "Nómina regular",
  CORRECTION: "Nómina de corrección",
  RETROACTIVE: "Proceso retroactivo",
  OFF_CYCLE: "Proceso fuera de ciclo",
};

const STATUS_LABEL: Record<string, string> = {
  RUNNING: "En proceso",
  COMPLETED: "Completado",
  COMPLETED_WITH_ERRORS: "Completado con inconsistencias",
  FAILED: "Fallido",
  PENDING: "Pendiente",
  CALCULATED: "Calculado",
  INCONSISTENT: "Inconsistente",
};

export function CalculationProcessPage() {
  const [periods, setPeriods] = useState<PayrollPeriod[]>([]);
  const [periodId, setPeriodId] = useState("");
  const [runType, setRunType] = useState<PayrollRunType>("REGULAR");
  const [scope, setScope] = useState<PayrollRunScope>("GLOBAL");
  const [referenceId, setReferenceId] = useState("");

  const [departments, setDepartments] = useState<Department[]>([]);
  const [costCenters, setCostCenters] = useState<CostCenter[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [runs, setRuns] = useState<PayrollRun[]>([]);

  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  async function loadRuns(id: string) {
    if (!id) {
      setRuns([]);
      return;
    }

    setRuns(
      await api.get<PayrollRun[]>(`/payroll-periods/${id}/runs`),
    );
  }

  useEffect(() => {
    Promise.all([
      api.get<PayrollPeriod[]>("/payroll-periods"),
      api.get<Department[]>("/departments"),
      api.get<CostCenter[]>("/cost-centers"),
      api.get<Employee[]>("/employees"),
    ])
      .then(([p, d, c, e]) => {
        setPeriods(p);
        setDepartments(d);
        setCostCenters(c);
        setEmployees(e.filter((x) => x.status === "ACTIVE"));

        if (p[0]) {
          setPeriodId(p[0].id);
        }
      })
      .catch((err) =>
        setError(
          err instanceof ApiError
            ? err.message
            : "Error al cargar el proceso",
        ),
      );
  }, []);

  useEffect(() => {
    loadRuns(periodId).catch((err) =>
      setError(
        err instanceof ApiError
          ? err.message
          : "Error al cargar historial",
      ),
    );
  }, [periodId]);

  useEffect(() => {
    setReferenceId("");
  }, [scope]);

  const period = periods.find((p) => p.id === periodId);

  const options = useMemo(
    () =>
      scope === "AREA"
        ? departments.map((x) => ({
            id: x.id,
            label: `${x.code ? `${x.code} - ` : ""}${x.name}`,
          }))
        : scope === "COST_CENTER"
          ? costCenters.map((x) => ({
              id: x.id,
              label: `${x.code} - ${x.name}`,
            }))
          : scope === "EMPLOYEE"
            ? employees.map((x) => ({
                id: x.id,
                label: `${x.documentNumber} - ${x.firstName} ${x.lastName}`,
              }))
            : [],
    [scope, departments, costCenters, employees],
  );

  async function execute(e: FormEvent) {
    e.preventDefault();

    setError(null);
    setMessage(null);

    if (!periodId) {
      setError("Debe seleccionar un período.");
      return;
    }

    if (scope !== "GLOBAL" && !referenceId) {
      setError("Seleccione el registro correspondiente al alcance.");
      return;
    }

    setBusy(true);

    try {
      const r = await api.post<{
        runId: string;
        runNumber: number;
        runType: PayrollRunType;
        selected: number;
        calculated: number;
        inconsistent: number;
        status: string;
      }>(`/payroll-periods/${periodId}/calculate`, {
        runType,
        scope,
        scopeReferenceId:
          scope === "GLOBAL" ? undefined : referenceId,
        description: description.trim() || undefined,
      });

      setMessage(
        `Proceso N° ${r.runNumber} (${RUN_TYPE_LABEL[r.runType] ?? r.runType}) finalizado: ` +
          `${r.calculated} calculados de ${r.selected}; ` +
          `${r.inconsistent} inconsistencias.`,
      );

      setDescription("");
      await loadRuns(periodId);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "No se pudo ejecutar el proceso",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <h1>Proceso de Cálculo</h1>

      <p className="muted">
        Ejecución controlada de remuneraciones. Cada proceso conserva su
        historial y las inconsistencias quedan aisladas por colaborador,
        permitiendo continuar con los registros consistentes.
      </p>

      {error && <p className="error">{error}</p>}
      {message && <p className="success">{message}</p>}

      <form className="card" onSubmit={execute}>
        <h2>Selección del proceso</h2>

        <div className="form-grid">
          <label>
            Período
            <select
              value={periodId}
              onChange={(e) => setPeriodId(e.target.value)}
            >
              {periods.map((p) => (
                <option key={p.id} value={p.id}>
                  {MONTHS[p.month - 1]} {p.year} — {p.status}
                </option>
              ))}
            </select>
          </label>

          <label>
            Tipo de proceso
            <select
              value={runType}
              onChange={(e) =>
                setRunType(e.target.value as PayrollRunType)
              }
            >
              <option value="REGULAR">Nómina regular</option>
              <option value="CORRECTION">Nómina de corrección</option>
              <option value="RETROACTIVE">Proceso retroactivo</option>
              <option value="OFF_CYCLE">Proceso fuera de ciclo</option>
            </select>
          </label>

          <label>
            Alcance
            <select
              value={scope}
              onChange={(e) =>
                setScope(e.target.value as PayrollRunScope)
              }
            >
              {Object.entries(SCOPE_LABEL).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>

          {scope !== "GLOBAL" && (
            <label>
              {SCOPE_LABEL[scope]}
              <select
                value={referenceId}
                onChange={(e) => setReferenceId(e.target.value)}
              >
                <option value="">Seleccione...</option>

                {options.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          )}

          <label style={{ gridColumn: "1 / -1" }}>
            Descripción / referencia
            <input
              value={description}
              maxLength={255}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Opcional: motivo o referencia del proceso"
            />
          </label>
        </div>

        <div className="row-actions">
          <button
            type="submit"
            disabled={
              busy ||
              !periodId ||
              period?.status === "CLOSED" ||
              period?.status === "PAID"
            }
          >
            {busy ? "Procesando..." : "Ejecutar cálculo"}
          </button>
        </div>
      </form>

      <h2>Historial de procesos</h2>

      <table className="table">
        <thead>
          <tr>
            <th>N°</th>
            <th>Tipo</th>
            <th>Alcance</th>
            <th>Estado</th>
            <th>Seleccionados</th>
            <th>Calculados</th>
            <th>Inconsistencias</th>
            <th>Fecha</th>
          </tr>
        </thead>

        <tbody>
          {runs.map((r) => {
            const type = r.runType as PayrollRunType;

            return (
              <tr key={r.id}>
                <td>{r.runNumber}</td>

                <td>
                  {type === "CORRECTION"
                    ? `Nómina de corrección N° ${r.correctionNumber ?? "-"}`
                    : RUN_TYPE_LABEL[type] ?? r.runType}
                </td>

                <td>
                  {SCOPE_LABEL[r.scope] ?? r.scope}
                  {r.scopeLabel ? ` — ${r.scopeLabel}` : ""}
                </td>

                <td>
                  <span className={`badge ${r.status.toLowerCase()}`}>
                    {STATUS_LABEL[r.status] ?? r.status}
                  </span>
                </td>

                <td>{r.selectedCount}</td>
                <td>{r.calculatedCount}</td>
                <td>{r.inconsistentCount}</td>

                <td>
                  {new Date(r.createdAt).toLocaleString("es-CL")}
                </td>
              </tr>
            );
          })}

          {runs.length === 0 && (
            <tr>
              <td colSpan={8} className="empty">
                Sin procesos ejecutados para este período.
              </td>
            </tr>
          )}
        </tbody>
      </table>

      {runs.some((r) =>
        r.items?.some((i) => i.status === "INCONSISTENT"),
      ) && (
        <>
          <h2>Registro de inconsistencias</h2>

          <table className="table">
            <thead>
              <tr>
                <th>Proceso</th>
                <th>Colaborador</th>
                <th>Estado</th>
                <th>Código</th>
                <th>Detalle</th>
              </tr>
            </thead>

            <tbody>
              {runs.flatMap((r) =>
                (r.items ?? [])
                  .filter((i) => i.status === "INCONSISTENT")
                  .map((i) => (
                    <tr key={i.id}>
                      <td>#{r.runNumber}</td>

                      <td>
                        {i.employee
                          ? `${i.employee.documentNumber} - ${i.employee.firstName} ${i.employee.lastName}`
                          : i.employeeId}
                      </td>

                      <td>
                        <span className="badge inconsistent">
                          Inconsistente
                        </span>
                      </td>

                      <td>{i.errorCode ?? "-"}</td>
                      <td>{i.errorMessage ?? "-"}</td>
                    </tr>
                  )),
              )}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
