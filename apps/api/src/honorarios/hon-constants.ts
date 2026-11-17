export const RETENTION_CODE = 'RETENCION_HONORARIOS';
/** Pagos reales de Honorarios: inhabilitados salvo activación expresa del despliegue. */
export const honorariosPaymentsEnabled = () => process.env.HONORARIOS_PAGOS_HABILITADOS === 'true';
export const PAYMENTS_DISABLED = 'Las transferencias bancarias reales de Honorarios permanecen deshabilitadas hasta completar su configuración y autorización. Revise Honorarios → Preparación de pagos';

/** Permisos que habilitan la consulta del módulo Honorarios (cualquiera de ellos). */
export const HON_VIEW_PERMISSIONS = ['honorarios.view', 'honorarios.contract.manage', 'honorarios.contract.activate', 'honorarios.document.register', 'honorarios.sii.validate', 'honorarios.reception', 'honorarios.enable', 'honorarios.tax.review', 'honorarios.extra.request', 'honorarios.extra.review', 'honorarios.extra.approve', 'honorarios.config'];
