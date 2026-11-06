/**
 * Gestión de Personas → Gestión Documental (GPR-GD) y Firma Electrónica (GPR-FE).
 * Única fuente de rutas y etiquetas: la usan el menú (`components/Layout.tsx`) y el enrutador (`App.tsx`).
 * (Antes eran una maqueta «En desarrollo…»; ahora cada opción abre su vista real.)
 */
export interface ModuleOption {
  path: string;
  label: string;
  /** Vista que abre la página del módulo. */
  view: string;
  /** Permiso propio de la opción (si es más exigente que el de consulta del módulo). */
  permission?: string;
}

export interface ModuleSection {
  label: string;
  icon: string;
  /** Permiso RBAC de consulta del módulo (el menú y la ruta lo exigen; ADMIN siempre accede). */
  permission: string;
  options: ModuleOption[];
}

export const DOCUMENT_MANAGEMENT: ModuleSection = {
  label: 'Gestión Documental',
  icon: 'folder',
  permission: 'documents.view',
  options: [
    { path: '/document-management/employee-files', label: 'Expedientes Digitales', view: 'files' },
    { path: '/document-management/documents', label: 'Documentos y plantillas', view: 'documents' },
    { path: '/document-management/categories', label: 'Categorías documentales', view: 'categories' },
    { path: '/document-management/pending', label: 'Documentos pendientes', view: 'pending' },
    { path: '/document-management/history', label: 'Historial documental', view: 'history' },
  ],
};

export const ELECTRONIC_SIGNATURE: ModuleSection = {
  label: 'Firma Electrónica',
  icon: 'signature',
  permission: 'signature.view',
  options: [
    { path: '/electronic-signature/requests', label: 'Solicitudes de firma', view: 'solicitudes' },
    { path: '/electronic-signature/in-progress', label: 'Documentos en firma', view: 'en_firma' },
    { path: '/electronic-signature/completed', label: 'Firmas completadas', view: 'completadas' },
    { path: '/electronic-signature/rejected', label: 'Rechazos y vencimientos', view: 'rechazos' },
    { path: '/electronic-signature/providers', label: 'Configuración de proveedores', view: 'providers', permission: 'signature.config' },
  ],
};

export const DOCUMENT_MODULES: ModuleSection[] = [DOCUMENT_MANAGEMENT, ELECTRONIC_SIGNATURE];
