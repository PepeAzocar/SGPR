import { useEffect, useState, type ComponentType } from 'react';
import { usePeoplePermissions } from '../auth/usePeoplePermissions';
import { useAuth } from '../auth/AuthContext';
import { Icon } from './Icon';
import { AddressesMaintainer } from './person-related/AddressesMaintainer';
import { PhonesMaintainer } from './person-related/PhonesMaintainer';
import { EmployeeBankAccountsPage } from '../pages/EmployeeBankAccountsPage';
import { JudicialRetentionsTab } from '../pages/JudicialRetentionsPage';
import { SeparationTab } from '../pages/SeparationsPage';

// Registro bancario existente (mismo componente, API y permisos que /bank-accounts),
// fijado a la persona de la ficha.
function BankAccountsMaintainer({ employeeId }: PersonMaintainerProps) {
  return <EmployeeBankAccountsPage employeeId={employeeId} />;
}

export interface PersonMaintainerProps {
  employeeId: string;
  canManage: boolean;
}

interface PersonRelatedAccessDef {
  key: string;
  label: string;
  icon: string;
  description: string;
  /** Permiso propio (datos judiciales sensibles): sin él, el acceso no se muestra. */
  permission?: string;
  Maintainer: ComponentType<PersonMaintainerProps>;
}

/**
 * Accesos a mantenedores especializados asociados a Persona. Sus datos NO son
 * atributos de Persona: cada uno tiene su propia entidad con fecha efectiva.
 * Para incorporar un nuevo mantenedor basta con agregar una entrada aquí.
 */
const PERSON_RELATED_ACCESSES: PersonRelatedAccessDef[] = [
  { key: 'addresses', label: 'Domicilios', icon: 'mapPin', description: 'Historial de domicilios', Maintainer: AddressesMaintainer },
  { key: 'phones', label: 'Teléfonos', icon: 'phone', description: 'Teléfonos y contacto telefónico', Maintainer: PhonesMaintainer },
  { key: 'bankAccounts', label: 'Registro Bancario', icon: 'bank', description: 'Cuentas bancarias y forma de pago', Maintainer: BankAccountsMaintainer },
  { key: 'judicialRetentions', label: 'Retenciones Judiciales', icon: 'bank', description: 'Órdenes judiciales del colaborador', permission: 'judicial.view', Maintainer: JudicialRetentionsTab },
  { key: 'separation', label: 'Desvinculación', icon: 'bank', description: 'Expediente, cálculos, documentos, estado y cierre', permission: 'finiquito.view', Maintainer: SeparationTab },
];

export function PersonRelatedAccess({
  employeeId,
  personLabel,
  disabledReason,
}: {
  employeeId?: string | null;
  personLabel: string;
  disabledReason?: string;
}) {
  const { canView, canManage } = usePeoplePermissions();
  const { user } = useAuth();
  const accesses = PERSON_RELATED_ACCESSES.filter((a) => !a.permission || user?.role === 'ADMIN' || user?.permissions?.includes(a.permission));
  const [openKey, setOpenKey] = useState<string | null>(null);
  const open = accesses.find((a) => a.key === openKey);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpenKey(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!canView) return null;
  const disabled = !employeeId;

  return (
    <section className="person-related no-print">
      <h3 className="person-section-title">Información asociada</h3>
      {disabled && disabledReason && <p className="hint">{disabledReason}</p>}
      <div className="related-access-grid">
        {accesses.map((access) => (
          <button
            key={access.key}
            type="button"
            className="related-access-btn"
            disabled={disabled}
            title={access.description}
            aria-label={access.label}
            onClick={() => setOpenKey(access.key)}
          >
            <Icon name={access.icon} size={22} />
            <span>{access.label}</span>
          </button>
        ))}
      </div>

      {open && employeeId && (
        <div className="modal-backdrop" onClick={() => setOpenKey(null)}>
          <div className="modal" role="dialog" aria-modal="true" aria-label={`${open.label} de ${personLabel}`} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>
                <Icon name={open.icon} size={20} /> {open.label}
                <span className="hint"> · {personLabel}</span>
              </h2>
              <button type="button" className="secondary" onClick={() => setOpenKey(null)}>
                Cerrar
              </button>
            </div>
            <open.Maintainer employeeId={employeeId} canManage={canManage} />
          </div>
        </div>
      )}
    </section>
  );
}
