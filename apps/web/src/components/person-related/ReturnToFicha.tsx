import { Link, useLocation } from 'react-router-dom';
import { readReturn, returnPath } from '../../lib/personContext';

/**
 * FICHA-ACC: cuando se llega a un módulo desde un acceso rápido, muestra a quién se estaba consultando y
 * permite volver a su ficha con el acceso reabierto. Es solo navegación: el módulo aplica sus propios
 * permisos y no recibe privilegios por venir de la ficha.
 */
export function ReturnToFicha() {
  const location = useLocation();
  const r = readReturn(location.state);
  if (!r || location.pathname.startsWith('/employees/')) return null;
  return (
    <div className="ficha-return no-print" role="navigation" aria-label="Regreso a la ficha">
      <Link to={returnPath(r)}>&larr; Volver a la ficha</Link>
      <span className="hint">{r.personLabel}{r.rut ? ` · RUN ${r.rut}` : ''}</span>
    </div>
  );
}
