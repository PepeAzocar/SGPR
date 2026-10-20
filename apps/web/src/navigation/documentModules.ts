/**
 * Opciones de los futuros módulos Gestor Documental y Firma Electrónica (dentro de Gestión de Personas).
 * MAQUETA: cada opción solo tiene ruta y página «En desarrollo...»; no hay lógica, APIs ni datos.
 * Única fuente de rutas y etiquetas: la usan el menú (`components/Layout.tsx`) y el enrutador (`App.tsx`).
 */
export interface ModuleOption {
  path: string;
  label: string;
}

export interface ModuleSection {
  label: string;
  icon: string;
  options: ModuleOption[];
}

export const DOCUMENT_MANAGEMENT: ModuleSection = {
  label: 'Gestor Documental',
  icon: 'folder',
  options: [
    { path: '/document-management/documents', label: 'Documentos' },
    { path: '/document-management/document-types', label: 'Tipos Documentales' },
    { path: '/document-management/templates', label: 'Plantillas de Documentos' },
    { path: '/document-management/classification', label: 'Clasificación Documental' },
    { path: '/document-management/search', label: 'Búsqueda y Consulta' },
    { path: '/document-management/employee-file', label: 'Expediente Laboral' },
    { path: '/document-management/retention', label: 'Conservación y Retención' },
    { path: '/document-management/audit', label: 'Auditoría Documental' },
  ],
};

export const ELECTRONIC_SIGNATURE: ModuleSection = {
  label: 'Firma Electrónica',
  icon: 'signature',
  options: [
    { path: '/electronic-signature/requests', label: 'Solicitudes de Firma' },
    { path: '/electronic-signature/flows', label: 'Flujos de Firma' },
    { path: '/electronic-signature/signers', label: 'Gestión de Firmantes' },
    { path: '/electronic-signature/pending', label: 'Documentos Pendientes' },
    { path: '/electronic-signature/signed', label: 'Documentos Firmados' },
    { path: '/electronic-signature/evidence', label: 'Evidencias de Firma' },
    { path: '/electronic-signature/history', label: 'Historial de Firmas' },
    { path: '/electronic-signature/settings', label: 'Configuración de Firma' },
  ],
};

export const DOCUMENT_MODULES: ModuleSection[] = [DOCUMENT_MANAGEMENT, ELECTRONIC_SIGNATURE];
