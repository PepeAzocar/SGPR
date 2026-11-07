import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { PortalCtx, PortalShell } from './PortalApp';
import { errorText, portalApi, setAssistSession } from './portalApi';
import { PortalModeCtx, type AssistInfo } from './portalMode';
import { api } from '../api/client';

export const ASSIST_KEY = 'gpr_assist_id';
const readId = () => { try { return sessionStorage.getItem(ASSIST_KEY); } catch { return null; } };
const clearId = () => { try { sessionStorage.removeItem(ASSIST_KEY); } catch { /* */ } };

type AssistSession = { email: string; mfaEnabled: boolean; mfaPending: boolean; passwordRecovery: boolean; mfa: boolean; emailNotifications: boolean; assist: AssistInfo };

/**
 * Portal Local en modo asistencia: la misma interfaz del Portal Público (PortalShell y sus páginas),
 * alimentada por /portal-assist/s/:id con la sesión del operador, en solo lectura.
 */
export function AssistPortal() {
  const navigate = useNavigate();
  const [id] = useState(readId);
  const [session, setSession] = useState<AssistSession | null>(null);
  const [error, setError] = useState('');
  if (id) setAssistSession(id);
  useEffect(() => () => setAssistSession(null), []);

  const load = useCallback(async () => {
    if (!id) { navigate('/portal', { replace: true }); return; }
    try { setSession(await portalApi.get<AssistSession>('/portal/auth/session')); }
    catch (e) { setError(errorText(e)); }
  }, [id, navigate]);
  useEffect(() => { void load(); }, [load]);

  const end = useCallback(async () => {
    if (id) await api.post(`/portal-assist/sessions/${id}/end`, {}).catch(() => undefined);
    clearId(); setAssistSession(null); navigate('/portal', { replace: true });
  }, [id, navigate]);

  if (error) return <div className="card"><strong>{error}</strong><p className="hint">Abre una nueva asistencia desde el Portal del Colaborador.</p><button onClick={() => { clearId(); navigate('/portal'); }}>Volver</button></div>;
  if (!session) return <p className="hint">Cargando asistencia…</p>;
  return (
    <PortalCtx.Provider value={{ session, reload: load, logout: end }}>
      <PortalModeCtx.Provider value={{ base: '/portal/asistencia', readOnly: true, assist: session.assist }}>
        <PortalShell onEndAssist={() => void end()} />
      </PortalModeCtx.Provider>
    </PortalCtx.Provider>
  );
}
