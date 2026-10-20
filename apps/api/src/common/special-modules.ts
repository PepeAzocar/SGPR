/**
 * Registro único de módulos especializados que administran acuerdos propios.
 * Tipos de anexo y Motivos de Eventos solo referencian estas claves; ninguna
 * otra capa debe codificar el nombre del módulo. Aquí NO vive su lógica: por
 * ahora solo se identifican para mostrarlos en solo lectura.
 */
export const SPECIAL_MODULES: Record<string, { label: string }> = {
  EXTENSION_HORARIA: { label: 'Extensión Horaria' },
};

export function specialModuleLabel(key?: string | null): string {
  return (key && SPECIAL_MODULES[key]?.label) || key || 'otro módulo';
}
