/**
 * ORG-DEL: opciones VIGENTES para selectores operativos.
 * Oculta los objetos desactivados (status distinto de ACTIVE) pero conserva el valor ya seleccionado,
 * para que un registro histórico que apunta a un objeto desactivado siga mostrándose y editándose sin perderlo.
 * Las tablas y consultas históricas no usan este filtro.
 */
export function vigentes<T extends { id: string; status?: string | null }>(list: readonly T[] | null | undefined, selected?: string | null): T[] {
  return (list ?? []).filter((x) => !x.status || x.status === 'ACTIVE' || (!!selected && x.id === selected));
}
