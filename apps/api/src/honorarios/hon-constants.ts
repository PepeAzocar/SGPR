export const RETENTION_CODE = 'RETENCION_HONORARIOS';
/** Pagos reales de Honorarios: inhabilitados salvo activación expresa del despliegue. */
export const honorariosPaymentsEnabled = () => process.env.HONORARIOS_PAGOS_HABILITADOS === 'true';
export const PAYMENTS_DISABLED = 'Las transferencias bancarias reales de Honorarios permanecen deshabilitadas hasta completar su configuración y autorización. Revise Honorarios → Preparación de pagos';
