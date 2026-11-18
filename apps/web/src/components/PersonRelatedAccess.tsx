import { useEffect, useState, type ComponentType } from 'react';
import { useLocation } from 'react-router-dom';
import { usePeoplePermissions } from '../auth/usePeoplePermissions';
import { useAuth } from '../auth/AuthContext';
import { api, ApiError, isRouteMissing } from '../api/client';
import { Icon } from './Icon';
import { AddressesMaintainer } from './person-related/AddressesMaintainer';
import { PhonesMaintainer } from './person-related/PhonesMaintainer';
import { ContractsAccess, FamilyGroupAccess, HonorariosAccess, MedicalLeavesAccess, TrainingAccess } from './person-related/FichaAccesses';
import { LaborHistoryAccess } from './person-related/LaborHistoryAccess';
import { EmployeeBankAccountsPage } from '../pages/EmployeeBankAccountsPage';
import { JudicialRetentionsTab } from '../pages/JudicialRetentionsPage';
import { SeparationTab } from '../pages/SeparationsPage';
import { ACCESS_RULES, accessAllowed, contextMatches, employersLabel, groupAccesses, requestedAccess, type AccessRule, type PersonContextData } from '../lib/personContext';

// Registro bancario existente (mismo componente, API y permisos que /bank-accounts),
// fijado a la persona de la ficha.
function BankAccountsMaintainer({ employeeId }: PersonMaintainerProps) {
  return <EmployeeBankAccountsPage employeeId={employeeId} />;
}

export interface PersonMaintainerProps {
  employeeId: string;
  canManage: boolean;
  /** FICHA-ACC: contexto validado de la persona (identidad, relaciones y empleadores). */
  context?: PersonContextData | null;
  personLabel?: string;
}

interface PersonRelatedAccessDef extends AccessRule {
  icon: string;
  description: string;
  /** Los accesos nuevos exigen el contexto validado por la API antes de abrirse. */
  needsContext?: boolean;
  Maintainer: ComponentType<PersonMaintainerProps>;
}

const UI: Record<string, Omit<PersonRelatedAccessDef, keyof AccessRule>> = {
  addresses: { icon: 'mapPin', description: 'Historial de domicilios', Maintainer: AddressesMaintainer },
  phones: { icon: 'phone', description: 'Teléfonos y contacto telefónico', Maintainer: PhonesMaintainer },
  familyGroup: { icon: 'family', description: 'Integrantes, parentescos, cargas reconocidas y asignación familiar', needsContext: true, Maintainer: FamilyGroupAccess },
  laborHistory: { icon: 'clock', description: 'Movimientos con Fecha Efectiva, situación a fecha e integración con Nómina', needsContext: true, Maintainer: LaborHistoryAccess },
  contracts: { icon: 'contract', description: 'Contratos de trabajo vigentes e históricos, anexos, documentos y firma', needsContext: true, Maintainer: ContractsAccess },
  training: { icon: 'graduation', description: 'Capacitaciones, horas, asistencia, evaluación y certificación', needsContext: true, Maintainer: TrainingAccess },
  separation: { icon: 'exit', description: 'Expediente, cálculos, documentos, estado y cierre', Maintainer: SeparationTab },
  bankAccounts: { icon: 'bank', description: 'Cuentas bancarias y forma de pago', Maintainer: BankAccountsMaintainer },
  judicialRetentions: { icon: 'scale', description: 'Órdenes judiciales del colaborador', Maintainer: JudicialRetentionsTab },
  medicalLeaves: { icon: 'medical', description: 'Licencias vigentes e históricas, días, estados y documentos', needsContext: true, Maintainer: MedicalLeavesAccess },
  honorarios: { icon: 'briefcase', description: 'Contratos de prestación de servicios, boletas, recepción y pagos', needsContext: true, Maintainer: HonorariosAccess },
};

/**
 * Accesos a mantenedores especializados asociados a Persona. Sus datos NO son
 * atributos de Persona: cada uno tiene su propia entidad con fecha efectiva.
 * Para incorporar un nuevo mantenedor basta con agregar una regla en lib/personContext.ts
 * (grupo y permiso) y su presentación aquí.
 */
const PERSON_RELATED_ACCESSES: PersonRelatedAccessDef[] = ACCESS_RULES.map((r) => ({ ...r, ...UI[r.key] }));

type CtxState = { kind: 'idle' | 'loading' } | { kind: 'ok'; data: PersonContextData } | { kind: 'error'; message: string; blocking: boolean; retry?: boolean };

export function PersonRelatedAccess({
  employeeId,
  personLabel,
  expectedRut,
  disabledReason,
}: {
  employeeId?: string | null;
  personLabel: string;
  /** RUN de la ficha abierta: la API comprueba que corresponda al ID interno. */
  expectedRut?: string | null;
  disabledReason?: string;
}) {
  const { canView, canManage } = usePeoplePermissions();
  const { user } = useAuth();
  const location = useLocation();
  const accesses = PERSON_RELATED_ACCESSES.filter((a) => accessAllowed(a, user));
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [ctx, setCtx] = useState<CtxState>({ kind: 'idle' });
  /** Reintento manual de la validación del contexto (p. ej., tras desplegar la API o recuperar la conexión). */
  const [attempt, setAttempt] = useState(0);

  // Cambio de persona: se limpia todo el contexto anterior antes de cargar el nuevo.
  useEffect(() => {
    setOpenKey(null);
    if (!employeeId || !canView) { setCtx({ kind: 'idle' }); return; }
    let alive = true;
    setCtx({ kind: 'loading' });
    const q = expectedRut ? `?rut=${encodeURIComponent(expectedRut)}` : '';
    api.get<PersonContextData>(`/employees/${encodeURIComponent(employeeId)}/context${q}`)
      .then((data) => { if (alive) setCtx(contextMatches(data, employeeId) ? { kind: 'ok', data } : { kind: 'error', message: 'El contexto recibido no corresponde a la persona abierta', blocking: true }); })
      .catch((e: unknown) => {
        if (!alive) return;
        // Una API anterior sin la ruta de contexto (404 de RUTA, cuerpo HTML «Cannot GET») solo deshabilita
        // los accesos nuevos: los que no dependen del contexto siguen operando con sus propios controles.
        // 403 (otra empresa), 409 (RUN que no corresponde) y 404 de RECURSO (persona inexistente) bloquean todos.
        // Sin conexión (0) o error del servidor (5xx) no se bloquean los accesos que no dependen del contexto.
        if (isRouteMissing(e)) setCtx({ kind: 'error', message: 'La API en ejecución aún no incluye el contexto de persona: Grupo Familiar, Historial Laboral, Contratos, Capacitación, Licencias Médicas y Honorarios se habilitarán al desplegar la versión actual. Los demás accesos funcionan normalmente.', blocking: false, retry: true });
        else {
          const st = e instanceof ApiError ? e.status : -1;
          setCtx({ kind: 'error', message: e instanceof ApiError ? e.message : 'No se pudo validar el contexto de la persona', blocking: [401, 403, 404, 409].includes(st), retry: st === 0 || st >= 500 });
        }
      });
    return () => { alive = false; };
  }, [employeeId, expectedRut, canView, attempt]);

  // Regreso desde un módulo (?acceso=clave): reabre el acceso de la misma persona.
  const wanted = requestedAccess(location.search);
  useEffect(() => {
    if (wanted && ctx.kind === 'ok' && accesses.some((a) => a.key === wanted)) setOpenKey(wanted);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, ctx.kind, employeeId]);

  const open = accesses.find((a) => a.key === openKey);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpenKey(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!canView) return null;
  const blocked = ctx.kind === 'error' && ctx.blocking;
  const isDisabled = (a: PersonRelatedAccessDef) => !employeeId || blocked || (!!a.needsContext && ctx.kind !== 'ok');
  const data = ctx.kind === 'ok' && contextMatches(ctx.data, employeeId) ? ctx.data : null;

  return (
    <section className="person-related no-print">
      <h3 className="person-section-title">Información asociada</h3>
      {!employeeId && disabledReason && <p className="hint">{disabledReason}</p>}
      {ctx.kind === 'error' && (
        <p className={ctx.blocking ? 'error' : 'hint'} role="alert">
          {ctx.message}
          {ctx.retry && <> <button type="button" className="secondary" onClick={() => setAttempt((n) => n + 1)}>Reintentar</button></>}
        </p>
      )}
      {ctx.kind === 'loading' && <p className="hint">Validando la persona…</p>}
      {data && <p className="hint">{data.relationLabel}.</p>}
      <div className="related-access-groups">
        {groupAccesses(accesses).map((g) => (
          <div key={g.group} className="related-access-group" role="group" aria-label={g.label}>
            <h4>{g.label}</h4>
            <div className="related-access-grid">
              {g.items.map((access) => (
                <button
                  key={access.key}
                  type="button"
                  className="related-access-btn"
                  disabled={isDisabled(access)}
                  title={access.description}
                  aria-label={access.label}
                  onClick={() => setOpenKey(access.key)}
                >
                  <Icon name={access.icon} size={20} />
                  <span>{access.label}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>

      {open && employeeId && !isDisabled(open) && (
        <div className="modal-backdrop" onClick={() => setOpenKey(null)}>
          <div className="modal" role="dialog" aria-modal="true" aria-label={`${open.label} de ${personLabel}`} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>
                <Icon name={open.icon} size={20} /> {open.label}
                <span className="hint"> · {data?.person.name || personLabel}</span>
              </h2>
              <button type="button" className="secondary" onClick={() => setOpenKey(null)}>
                Volver a la ficha
              </button>
            </div>
            {data && (
              <div className="person-context-bar" aria-label="Persona consultada">
                <span><strong>{data.person.name}</strong></span>
                <span>RUN {data.person.rutDisplay ?? data.person.documentNumber}</span>
                <span>Empleador: {employersLabel(data)}</span>
                {['contracts', 'honorarios'].includes(open.key) && <span>Relación: {open.key === 'contracts' ? 'laboral (contrato de trabajo)' : 'prestación de servicios a honorarios'}</span>}
              </div>
            )}
            {/* key: al cambiar de persona el módulo se monta de nuevo, sin arrastrar datos de la anterior. */}
            <open.Maintainer key={`${employeeId}:${open.key}`} employeeId={employeeId} canManage={canManage} context={data} personLabel={personLabel} />
          </div>
        </div>
      )}
    </section>
  );
}
