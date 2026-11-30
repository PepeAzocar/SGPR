import type { ColumnConfig, FieldConfig } from '../components/OrgMaintainer';
import type { PdfColumn } from './listPdf';

/**
 * PDF-01 — Campos del listado detallado de un mantenedor: todos los campos del formulario, con los ids de
 * catálogos traducidos a «código · nombre» (desde las opciones que la pantalla ya cargó o desde las relaciones
 * que trae el registro) y las columnas de la grilla que no son campos (conteos, relaciones calculadas).
 */
const getPath = (obj: any, path: string): any => path.split('.').reduce((acc, key) => (acc == null ? acc : acc[key]), obj);
const day = (v: unknown) => { const s = String(v ?? ''); return /^\d{4}-\d{2}-\d{2}/.test(s) ? `${s.slice(8, 10)}-${s.slice(5, 7)}-${s.slice(0, 4)}` : s; };
const named = (o: any) => (o ? [o.code, o.name ?? o.title].filter((x) => x != null && x !== '').join(' · ') : '');

export function detailColumns(fields: FieldConfig[], columns: ColumnConfig[], options: Record<string, any[]>): PdfColumn[] {
  const out: PdfColumn[] = fields.map((f) => ({
    header: f.label.replace(/\s*\(vacío = todas\)/, ''),
    accessor: (row: unknown) => {
      const v = getPath(row, f.key);
      if (f.type === 'multiselect') {
        const items = getPath(row, f.key.replace(/Ids$/, 'Items'));
        const list = Array.isArray(items) && items.length ? items : (Array.isArray(v) ? v : []).map((id: string) => (options[f.key] ?? []).find((o) => o.id === id) ?? { name: id });
        return list.length ? list.map(named).join('\n') : '';
      }
      if (v == null || v === '') return '';
      if (f.type === 'boolean') return v === true || v === 'true' ? 'Activo' : 'Inactivo';
      if (f.type === 'date') return day(v);
      if (f.staticOptions) return f.staticOptions.find((o) => o.value === String(v))?.label ?? String(v);
      if (f.type === 'select') {
        const opt = (options[f.key] ?? []).find((o) => o.id === v);
        const rel = getPath(row, f.key.replace(/Id$/, ''));
        return named(opt) || named(rel) || String(v);
      }
      return String(v);
    },
  }));
  const fieldKeys = new Set(fields.map((f) => f.key));
  for (const c of columns) {
    const root = c.key.split('.')[0];
    if (fieldKeys.has(c.key) || fieldKeys.has(`${root}Id`) || fieldKeys.has(c.key.replace(/Items$/, 'Ids'))) continue;
    out.push({ header: c.label, accessor: (row: unknown) => {
      const v = getPath(row, c.key);
      if (c.format) return c.format(v, row);
      if (v == null && c.render) { const r = c.render(row); return typeof r === 'string' || typeof r === 'number' ? String(r) : ''; }
      return v == null ? '' : String(v);
    } });
  }
  return out;
}
