/** PROC-003 — Ficha de un procedimiento: documentación, fundamento normativo, entradas y su origen, operaciones, condiciones, excepciones, salidas y parámetros. */
export interface SheetInput {
  kind: string; ref: string; description: string;
  item?: { name: string; valueType: string; scope: string; dataClass: string; dataClassName: string; classSource: string | null } | null;
  origin?: string | null; observedSourceTables?: Array<{ table: string; records: number }>;
}
export interface ProcedureSheetData {
  manifest: { version: number; granularity: string; operations: string[]; conditions: string[]; exceptions: string[]; outputs: { concepts: string[]; values: string[] } } | null;
  manifestMatchesAlgorithm: boolean;
  inputs: SheetInput[];
  parameters: Array<{ code: string; approved: boolean; value: string | null; unit: string | null; version: number | null; scope: string | null; scopes: number; from: string | null; to: string | null; source: string | null }>;
  documentation: { functional: string; normativeBasis: string[]; references?: Array<{ title: string; url?: string }>; versionId: string | null; version: number | null; origin: 'VERSION' | 'FICHA' };
}

const KIND: Record<string, string> = { DATO: 'Clase de Datos', VALOR_MOTOR: 'Valor del motor', LINEAS: 'Líneas previas', TABLA: 'Tabla legal', CONFIGURACION: 'Configuración' };
const GRAN: Record<string, string> = { CONTRATO: 'Por contrato', COLABORADOR: 'Por colaborador', LIQUIDACION: 'Por liquidación', CONCEPTO: 'Por concepto configurable' };
const list = (xs: string[]) => (xs.length ? <ul style={{ margin: '0.25rem 0 0.5rem 1.1rem' }}>{xs.map((x, i) => <li key={i}>{x}</li>)}</ul> : <p className="hint">—</p>);

export function ProcedureSheet({ sheet }: { sheet: ProcedureSheetData }) {
  const m = sheet.manifest;
  const doc = sheet.documentation;
  return (
    <div className="card">
      <h3 style={{ marginTop: 0 }}>Ficha del procedimiento {m ? `· ${GRAN[m.granularity] ?? m.granularity}` : ''}</h3>
      {!sheet.manifestMatchesAlgorithm && <p className="error">La ficha corresponde a otra versión del algoritmo: revísela.</p>}
      <p>{doc.functional}</p>
      <p className="hint">Documentación: {doc.origin === 'VERSION' ? `versión aprobada v${doc.version}` : 'ficha del motor (sin versión de documentación aprobada)'}</p>
      <h4>Fundamento normativo</h4>
      {list(doc.normativeBasis)}
      {doc.normativeBasis.length > 0 && doc.origin === 'FICHA' && <p className="hint">Referencias indicativas: verifíquelas con el instrumento oficial y apruebe una versión de documentación.</p>}
      {doc.references?.length ? <p>{doc.references.map((r, i) => <span key={i}>{r.url ? <a href={r.url} target="_blank" rel="noreferrer">{r.title}</a> : r.title}{i < doc.references!.length - 1 ? ' · ' : ''}</span>)}</p> : null}

      <h4>Entradas y fuentes de información</h4>
      <table className="table">
        <thead><tr><th>Tipo</th><th>Entrada</th><th>Descripción</th><th>Origen (tabla y campo)</th><th>Tablas que la alimentaron</th></tr></thead>
        <tbody>
          {sheet.inputs.map((i, k) => (
            <tr key={k}>
              <td>{KIND[i.kind] ?? i.kind}</td>
              <td style={{ fontFamily: 'monospace' }}>{i.ref}{i.item && <div className="hint">{i.item.name} · {i.item.dataClassName} ({i.item.scope})</div>}</td>
              <td>{i.description}</td>
              <td>{i.origin ?? (i.item?.classSource ?? '—')}</td>
              <td>{i.observedSourceTables?.length ? i.observedSourceTables.map((t) => `${t.table} (${t.records})`).join(', ') : '—'}</td>
            </tr>
          ))}
          {!sheet.inputs.length && <tr><td colSpan={5} className="empty">Sin entradas declaradas.</td></tr>}
        </tbody>
      </table>

      {m && (
        <div className="form-grid">
          <div><h4>Operaciones (en secuencia)</h4>{list(m.operations)}</div>
          <div><h4>Condiciones y ramas</h4>{list(m.conditions)}</div>
          <div><h4>Excepciones</h4>{list(m.exceptions)}</div>
          <div><h4>Salidas</h4>{list([...m.outputs.concepts.map((c) => `Concepto ${c}`), ...m.outputs.values.map((v) => `Valor ${v}`)])}</div>
        </div>
      )}

      <h4>Parámetros legales</h4>
      <table className="table">
        <thead><tr><th>Parámetro</th><th>Valor vigente</th><th>Versión</th><th>Vigencia</th><th>Fuente</th></tr></thead>
        <tbody>
          {sheet.parameters.map((p) => (
            <tr key={p.code}>
              <td style={{ fontFamily: 'monospace' }}>{p.code}</td>
              <td>{p.approved ? `${p.value ?? '—'} ${p.unit ?? ''}` : <span className="badge inactive">Sin versión aprobada vigente</span>}{p.scopes > 1 ? <div className="hint">{p.scopes} alcances</div> : null}</td>
              <td>{p.version ?? '—'}</td>
              <td>{p.from ? `${p.from} a ${p.to ?? 'vigente'}` : '—'}</td>
              <td>{p.source ?? '—'}</td>
            </tr>
          ))}
          {!sheet.parameters.length && <tr><td colSpan={5} className="empty">Sin parámetros legales.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}
