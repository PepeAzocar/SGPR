import { useState } from 'react';

/** Acto administrativo que respalda una aprobación APS: número, fecha y huella SHA-256 del documento. */
export interface Act {
  resolutionNumber: string;
  resolutionDate: string;
  resolutionSha256: string;
  resolutionType?: string;
  approvingAuthority?: string;
  councilAgreement?: string;
}

export const emptyAct: Act = { resolutionNumber: '', resolutionDate: '', resolutionSha256: '' };
export const isActComplete = (a: Act, full = false, council = false) =>
  !!a.resolutionNumber.trim() && !!a.resolutionDate && /^[0-9a-f]{64}$/.test(a.resolutionSha256)
  && (!full || (!!a.resolutionType?.trim() && !!a.approvingAuthority?.trim())) && (!council || !!a.councilAgreement?.trim());

async function sha256Of(file: File) {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * La huella se calcula en el navegador a partir del documento firmado (el archivo no se sube ni se guarda aquí:
 * se archiva en Gestión Documental). Cualquier cambio posterior del documento cambia su huella.
 */
export function ActForm({ value, onChange, full = false, council = false }: { value: Act; onChange: (a: Act) => void; full?: boolean; council?: boolean }) {
  const [hashing, setHashing] = useState(false);
  const set = (k: keyof Act, v: string) => onChange({ ...value, [k]: v });
  return (
    <div className="form-grid">
      {full && (
        <label>Tipo de acto<input value={value.resolutionType ?? ''} onChange={(e) => set('resolutionType', e.target.value)} placeholder="Decreto alcaldicio, resolución…" /></label>
      )}
      <label>N° del acto<input value={value.resolutionNumber} onChange={(e) => set('resolutionNumber', e.target.value)} /></label>
      <label>Fecha del acto<input type="date" value={value.resolutionDate} onChange={(e) => set('resolutionDate', e.target.value)} /></label>
      {full && (
        <label>Autoridad que lo dicta<input value={value.approvingAuthority ?? ''} onChange={(e) => set('approvingAuthority', e.target.value)} /></label>
      )}
      {council && (
        <label>Acuerdo del Concejo (art. 39)<input value={value.councilAgreement ?? ''} onChange={(e) => set('councilAgreement', e.target.value)} placeholder="N° y fecha del acuerdo" /></label>
      )}
      <label>
        Documento del acto (PDF)
        <input type="file" accept="application/pdf,image/*" onChange={async (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          setHashing(true);
          try { onChange({ ...value, resolutionSha256: await sha256Of(f) }); } finally { setHashing(false); }
        }} />
        <span className="hint">{hashing ? 'Calculando huella…' : value.resolutionSha256 ? `SHA-256: ${value.resolutionSha256.slice(0, 16)}…` : 'Se calcula la huella SHA-256; el archivo no se sube.'}</span>
      </label>
    </div>
  );
}
