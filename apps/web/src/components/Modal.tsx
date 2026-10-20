import { useEffect, type ReactNode } from 'react';
import { Icon } from './Icon';

/** Ventana modal con el estilo de GPR (mismas clases que los accesos de Persona). */
export function Modal({
  title,
  subtitle,
  icon,
  onClose,
  children,
}: {
  title: string;
  subtitle?: string;
  icon?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop no-print" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>
            {icon && <Icon name={icon} size={20} />} {title}
            {subtitle && <span className="hint"> · {subtitle}</span>}
          </h2>
          <button type="button" className="secondary" onClick={onClose}>
            Cerrar
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
