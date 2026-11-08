export const RETENTION_CODE = 'RETENCION_HONORARIOS';
/** Pagos reales de Honorarios: inhabilitados salvo activación expresa del despliegue. */
export const honorariosPaymentsEnabled = () => process.env.HONORARIOS_PAGOS_HABILITADOS === 'true';
export const PAYMENTS_DISABLED = 'Los pagos bancarios de Honorarios están inhabilitados en esta instalación';
