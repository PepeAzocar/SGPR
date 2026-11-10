/**
 * ARQ-PORTAL-02 · E-6: entrada del build PÚBLICO del Portal del Colaborador.
 *
 * Solo incluye /colaborador/* y /verificar/:code. No importa App.tsx, el menú, las páginas ni la sesión
 * administrativa (vite.portal.config.ts sustituye api/session por un módulo que nunca adjunta credenciales
 * administrativas). El Portal Local (asistencia) sigue en el build administrativo (index.html / App.tsx).
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes, useParams } from 'react-router-dom';
import './index.css';
import { PortalApp, VerifyCertificatePage } from './colaborador/PortalApp';

function VerifyRoute() { const { code = '' } = useParams(); return <VerifyCertificatePage code={code} />; }

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        <Route path="/colaborador/*" element={<PortalApp />} />
        <Route path="/verificar/:code" element={<VerifyRoute />} />
        <Route path="*" element={<Navigate to="/colaborador" replace />} />
      </Routes>
    </BrowserRouter>
  </StrictMode>,
);
