import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api/client';
import { downloadListPdf } from '../lib/listPdf';
import type { Bank, BankAccountType, Employee, EmployeeBankAccount, PaymentMethod } from '../api/types';

const CURRENCIES = ['CLP', 'USD'];

function maskAccountNumber(num: string): string {
  return num.length <= 4 ? num : `****${num.slice(-4)}`;
}

/**
 * Fecha sin hora (vigencia) tal como está registrada: se lee el día 'AAAA-MM-DD' sin
 * convertir a la zona horaria del navegador (en Chile, 2026-10-01 00:00 UTC se mostraba
 * como 30-09-2026).
 */
function fmtDay(v?: string | null): string {
  return v ? `${v.slice(8, 10)}-${v.slice(5, 7)}-${v.slice(0, 4)}` : '';
}

interface BankAccountChange {
  id: string;
  bankAccountId: string;
  changeType: 'ACCOUNT_CHANGE' | 'CLOSED_BY_NEW_ACCOUNT' | 'CORRECTION';
  reason: string | null;
  previousValues: Record<string, unknown> | null;
  newValues: Record<string, unknown>;
  changedBy: string | null;
  changedAt: string;
}

const CHANGE_LABEL: Record<BankAccountChange['changeType'], string> = {
  ACCOUNT_CHANGE: 'Cambio de cuenta (registro nuevo)',
  CLOSED_BY_NEW_ACCOUNT: 'Cierre por nueva cuenta',
  CORRECTION: 'Corrección administrativa',
};

const FIELD_LABEL: Record<string, string> = {
  bankId: 'Banco', accountTypeId: 'Tipo de cuenta', paymentMethodId: 'Forma de pago', accountNumber: 'Cuenta', accountHolderName: 'Titular',
  accountHolderRut: 'RUT titular', currencyCode: 'Moneda', effectiveFrom: 'Desde', effectiveTo: 'Hasta', isPrimary: 'Principal', notes: 'Observación', status: 'Estado',
};

function fmtValue(k: string, v: unknown): string {
  if (v === null || v === undefined) return k === 'effectiveTo' ? 'vigente' : '—';
  if (typeof v === 'boolean') return v ? 'Sí' : 'No';
  if ((k === 'effectiveFrom' || k === 'effectiveTo') && typeof v === 'string') return fmtDay(v);
  return String(v);
}

function emptyForm(employee?: Employee) {
  return {
    bankId: '',
    accountTypeId: '',
    paymentMethodId: '',
    accountNumber: '',
    accountHolderName: employee ? `${employee.firstName} ${employee.lastName}` : '',
    accountHolderRut: employee?.rut ?? '',
    currencyCode: 'CLP',
    isPrimary: true,
    effectiveFrom: '',
    effectiveTo: '',
    notes: '',
    reason: '',
  };
}

function formOf(a: EmployeeBankAccount) {
  return {
    bankId: a.bankId, accountTypeId: a.accountTypeId, paymentMethodId: a.paymentMethodId, accountNumber: a.accountNumber,
    accountHolderName: a.accountHolderName, accountHolderRut: a.accountHolderRut, currencyCode: a.currencyCode, isPrimary: a.isPrimary,
    effectiveFrom: a.effectiveFrom.slice(0, 10), effectiveTo: a.effectiveTo ? a.effectiveTo.slice(0, 10) : '', notes: a.notes ?? '', reason: '',
  };
}

/**
 * Registro bancario. Sin props opera como página (/bank-accounts) con selector
 * de colaborador; con `employeeId` se embebe en Ficha Persona → Información
 * asociada, fijo a esa persona. La lógica es la misma en ambos casos.
 */
export function EmployeeBankAccountsPage({ employeeId: fixedEmployeeId }: { employeeId?: string } = {}) {
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [banks, setBanks] = useState<Bank[]>([]);
  const [accountTypes, setAccountTypes] = useState<BankAccountType[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethod[]>([]);
  const [history, setHistory] = useState<EmployeeBankAccount[]>([]);
  const [changes, setChanges] = useState<BankAccountChange[]>([]);
  /** Registro en corrección («Editar»); null = alta de una cuenta nueva. */
  const [editing, setEditing] = useState<EmployeeBankAccount | null>(null);

  const [employeeId, setEmployeeId] = useState(fixedEmployeeId ?? '');
  const [form, setForm] = useState(emptyForm());
  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reveal, setReveal] = useState<Record<string, boolean>>({});

  useEffect(() => {
    Promise.all([
      api.get<Employee[]>('/employees'),
      api.get<Bank[]>('/banks'),
      api.get<BankAccountType[]>('/bank-account-types'),
      api.get<PaymentMethod[]>('/payment-methods'),
    ])
      .then(([e, b, t, m]) => {
        setEmployees(e);
        setBanks(b);
        setAccountTypes(t);
        setPaymentMethods(m);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Error al cargar catálogos'));
  }, []);

  async function loadHistory(empId: string) {
    if (!empId) return;
    const [h, c] = await Promise.all([
      api.get<EmployeeBankAccount[]>(`/employee-bank-accounts?employeeId=${empId}`),
      api.get<BankAccountChange[]>(`/employee-bank-accounts/changes?employeeId=${empId}`),
    ]);
    setHistory(h);
    setChanges(c);
  }

  const employee = employees.find((e) => e.id === employeeId);

  useEffect(() => {
    setShowForm(false);
    setEditing(null);
    setForm(emptyForm(employee));
    if (employeeId) loadHistory(employeeId).catch((err) => setError(err instanceof ApiError ? err.message : 'Error al cargar historial'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employeeId]);

  // Modo embebido (Ficha Persona): la persona viene fijada antes de cargar la
  // lista, así que los valores por defecto del titular se completan al llegar.
  useEffect(() => {
    if (fixedEmployeeId && employee && !showForm) setForm(emptyForm(employee));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fixedEmployeeId, employee]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!employeeId) return;
    setError(null);
    try {
      if (editing) {
        // Corrección administrativa: el servidor guarda solo lo que cambió, con el motivo.
        await api.patch(`/employee-bank-accounts/${editing.id}`, {
          bankId: form.bankId,
          accountTypeId: form.accountTypeId,
          paymentMethodId: form.paymentMethodId,
          accountNumber: form.accountNumber,
          accountHolderName: form.accountHolderName,
          accountHolderRut: form.accountHolderRut,
          currencyCode: form.currencyCode,
          isPrimary: form.isPrimary,
          effectiveFrom: form.effectiveFrom,
          effectiveTo: form.effectiveTo || null,
          notes: form.notes || undefined,
          reason: form.reason,
        });
        setEditing(null);
        setForm(emptyForm(employee));
        setShowForm(false);
        await loadHistory(employeeId);
        return;
      }
      await api.post('/employee-bank-accounts', {
        employeeId,
        bankId: form.bankId,
        accountTypeId: form.accountTypeId,
        paymentMethodId: form.paymentMethodId,
        accountNumber: form.accountNumber,
        accountHolderName: form.accountHolderName,
        accountHolderRut: form.accountHolderRut,
        currencyCode: form.currencyCode,
        isPrimary: form.isPrimary,
        effectiveFrom: form.effectiveFrom,
        notes: form.notes || undefined,
      });
      setForm(emptyForm(employee));
      setShowForm(false);
      await loadHistory(employeeId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : editing ? 'No se pudo corregir la cuenta bancaria' : 'No se pudo registrar la cuenta bancaria');
    }
  }

  function startEdit(a: EmployeeBankAccount) {
    setError(null);
    setEditing(a);
    setForm(formOf(a));
    setShowForm(true);
  }

  function toggleNew() {
    setError(null);
    if (showForm) {
      setShowForm(false);
      setEditing(null);
      return;
    }
    setEditing(null);
    setForm(emptyForm(employee));
    setShowForm(true);
  }

  function handlePdf() {
    if (!employee) return;
    downloadListPdf(
      `Registro bancario - ${employee.firstName} ${employee.lastName}`,
      [
        { header: 'Desde', accessor: (r) => fmtDay((r as EmployeeBankAccount).effectiveFrom) },
        {
          header: 'Hasta',
          accessor: (r) => { const d = (r as EmployeeBankAccount).effectiveTo; return d ? fmtDay(d) : 'Vigente'; },
        },
        { header: 'Banco', accessor: (r) => (r as EmployeeBankAccount).bank?.name ?? '-' },
        { header: 'Tipo cuenta', accessor: (r) => (r as EmployeeBankAccount).accountType?.name ?? '-' },
        { header: 'Cuenta', accessor: (r) => maskAccountNumber((r as EmployeeBankAccount).accountNumber) },
        { header: 'Titular', accessor: (r) => (r as EmployeeBankAccount).accountHolderName },
        { header: 'Principal', accessor: (r) => ((r as EmployeeBankAccount).isPrimary ? 'Sí' : 'No') },
        { header: 'Estado', accessor: (r) => (r as EmployeeBankAccount).status },
      ],
      history,
    );
  }

  return (
    <div>
      {!fixedEmployeeId && (
        <div className="page-header">
          <h1>Registro bancario</h1>
        </div>
      )}
      {error && <p className="error">{error}</p>}

      {!fixedEmployeeId && (
        <label>
          Colaborador
          <select value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
            <option value="">Seleccionar...</option>
            {employees.map((emp) => (
              <option key={emp.id} value={emp.id}>
                {emp.firstName} {emp.lastName} ({emp.documentNumber})
              </option>
            ))}
          </select>
        </label>
      )}

      {employee && (
        <>
          <div className="card">
            <h2 style={{ marginTop: 0 }}>
              {employee.firstName} {employee.lastName}
              <span className="hint"> · RUT {employee.rut ?? employee.documentNumber}</span>
            </h2>
            <p className="hint">
              «Registrar cuenta bancaria» es un cambio real de cuenta: la principal vigente se cierra el día anterior
              a la fecha «Desde» de la nueva (nunca se sobrescribe). «Editar» corrige un registro existente (datos o
              vigencia) con motivo, y queda en la bitácora. No puede haber dos cuentas principales vigentes el mismo día.
            </p>
            <div className="row-actions">
              <button onClick={handlePdf}>Generar PDF</button>
              <button onClick={toggleNew}>{showForm ? 'Cancelar' : 'Registrar cuenta bancaria'}</button>
            </div>
          </div>

          {showForm && (
            <form className="card form-grid" onSubmit={handleSubmit}>
              {editing && (
                <p className="hint" style={{ gridColumn: '1 / -1', margin: 0 }}>
                  Corrección administrativa de la cuenta {maskAccountNumber(editing.accountNumber)} ({fmtDay(editing.effectiveFrom)} a{' '}
                  {editing.effectiveTo ? fmtDay(editing.effectiveTo) : 'vigente'}). Si la cuenta cambió, registre una cuenta nueva.
                </p>
              )}
              <label>
                Banco
                <select value={form.bankId} onChange={(e) => setForm({ ...form, bankId: e.target.value })} required>
                  <option value="">Seleccionar...</option>
                  {banks.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Tipo de cuenta
                <select
                  value={form.accountTypeId}
                  onChange={(e) => setForm({ ...form, accountTypeId: e.target.value })}
                  required
                >
                  <option value="">Seleccionar...</option>
                  {accountTypes.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Número de cuenta
                <input
                  value={form.accountNumber}
                  onChange={(e) => setForm({ ...form, accountNumber: e.target.value })}
                  maxLength={30}
                  required
                />
              </label>
              <label>
                Titular
                <input
                  value={form.accountHolderName}
                  onChange={(e) => setForm({ ...form, accountHolderName: e.target.value })}
                  maxLength={150}
                  required
                />
              </label>
              <label>
                RUT titular
                <input
                  value={form.accountHolderRut}
                  onChange={(e) => setForm({ ...form, accountHolderRut: e.target.value })}
                  placeholder="12.345.678-9"
                  required
                />
              </label>
              <label>
                Moneda
                <select value={form.currencyCode} onChange={(e) => setForm({ ...form, currencyCode: e.target.value })}>
                  {CURRENCIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Forma de pago
                <select
                  value={form.paymentMethodId}
                  onChange={(e) => setForm({ ...form, paymentMethodId: e.target.value })}
                  required
                >
                  <option value="">Seleccionar...</option>
                  {paymentMethods.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Fecha efectiva desde
                <input
                  type="date"
                  value={form.effectiveFrom}
                  onChange={(e) => setForm({ ...form, effectiveFrom: e.target.value })}
                  required
                />
              </label>
              {editing && (
                <label>
                  Fecha efectiva hasta (vacío = vigente)
                  <input type="date" value={form.effectiveTo} min={form.effectiveFrom || undefined} onChange={(e) => setForm({ ...form, effectiveTo: e.target.value })} />
                </label>
              )}
              <label>
                Cuenta principal
                <select
                  value={form.isPrimary ? 'true' : 'false'}
                  onChange={(e) => setForm({ ...form, isPrimary: e.target.value === 'true' })}
                >
                  <option value="true">Sí</option>
                  <option value="false">No</option>
                </select>
              </label>
              <label>
                Observación
                <input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} maxLength={500} />
              </label>
              {editing && (
                <label style={{ gridColumn: '1 / -1' }}>
                  Motivo de la corrección
                  <input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} minLength={5} maxLength={500} required />
                </label>
              )}
              <div className="form-actions">
                <button type="submit">{editing ? 'Guardar corrección' : 'Guardar'}</button>
              </div>
            </form>
          )}

          <table className="table">
            <thead>
              <tr>
                <th>Desde</th>
                <th>Hasta</th>
                <th>Banco</th>
                <th>Tipo cuenta</th>
                <th>Cuenta</th>
                <th>Titular</th>
                <th>Principal</th>
                <th>Estado</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {history.map((h) => (
                <tr key={h.id}>
                  <td>{fmtDay(h.effectiveFrom)}</td>
                  <td>{h.effectiveTo ? fmtDay(h.effectiveTo) : 'Vigente'}</td>
                  <td>{h.bank?.name}</td>
                  <td>{h.accountType?.name}</td>
                  <td>
                    <span style={{ fontFamily: 'monospace' }}>{reveal[h.id] ? h.accountNumber : maskAccountNumber(h.accountNumber)}</span>{' '}
                    <button type="button" onClick={() => setReveal({ ...reveal, [h.id]: !reveal[h.id] })}>
                      {reveal[h.id] ? 'Ocultar' : 'Ver'}
                    </button>
                  </td>
                  <td>{h.accountHolderName}</td>
                  <td>{h.isPrimary ? 'Sí' : 'No'}</td>
                  <td>
                    <span className={`badge ${h.status.toLowerCase()}`}>{h.status === 'ACTIVE' ? 'Activa' : h.status === 'FINISHED' ? 'Cerrada' : h.status}</span>
                  </td>
                  <td>
                    <button type="button" onClick={() => startEdit(h)}>Editar</button>
                  </td>
                </tr>
              ))}
              {history.length === 0 && (
                <tr>
                  <td colSpan={9} className="empty">
                    Sin cuentas bancarias registradas.
                  </td>
                </tr>
              )}
            </tbody>
          </table>

          {changes.length > 0 && (
            <div className="card">
              <h3 style={{ marginTop: 0 }}>Bitácora del registro bancario</h3>
              <table className="table">
                <thead>
                  <tr>
                    <th>Fecha</th>
                    <th>Usuario</th>
                    <th>Tipo</th>
                    <th>Cuenta</th>
                    <th>Cambios</th>
                    <th>Motivo</th>
                  </tr>
                </thead>
                <tbody>
                  {changes.map((c) => {
                    const acc = history.find((h) => h.id === c.bankAccountId);
                    return (
                      <tr key={c.id}>
                        <td>{new Date(c.changedAt).toLocaleString('es-CL')}</td>
                        <td>{c.changedBy ?? '—'}</td>
                        <td>{CHANGE_LABEL[c.changeType]}</td>
                        <td>{acc ? maskAccountNumber(acc.accountNumber) : '—'}</td>
                        <td>
                          {Object.keys(c.newValues)
                            .filter((k) => c.changeType !== 'ACCOUNT_CHANGE' || ['effectiveFrom', 'effectiveTo', 'isPrimary'].includes(k))
                            .map((k) => (
                              <div key={k}>
                                {FIELD_LABEL[k] ?? k}: {c.previousValues ? `${fmtValue(k, c.previousValues[k])} → ` : ''}{fmtValue(k, c.newValues[k])}
                              </div>
                            ))}
                        </td>
                        <td>{c.reason ?? '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
