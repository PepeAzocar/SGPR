import react from '@vitejs/plugin-react'
import { renameSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'

// ARQ-PORTAL-02 · E-6: build PÚBLICO e independiente del Portal del Colaborador → dist-portal/
// Uso: npm run build:portal
// ORACLE-01: la API del portal es, por diseño, del MISMO origen ("/api"). No se hereda VITE_API_URL de apps/web/.env
// (configuración local de la administración). Solo PORTAL_API_URL puede cambiarla, y se valida.
const publicSession = fileURLToPath(new URL('./src/portal-build/session-public.ts', import.meta.url))

export function portalApiUrl(value = process.env.PORTAL_API_URL): string {
  const v = (value ?? '/api').trim()
  // Rutas de Windows o file: (p. ej. Git Bash convierte "/api" en "C:/Program Files/Git/api"): build inválido.
  if (/^[a-z]:[\\/]/i.test(v) || /^file:/i.test(v) || /program files/i.test(v)) {
    throw new Error(`PORTAL_API_URL inválido («${v}»): parece una ruta local. En Git Bash use MSYS_NO_PATHCONV=1 o deje el valor por defecto (/api).`)
  }
  if (!/^\/[a-z0-9/_-]*$/i.test(v) && !/^https:\/\/[a-z0-9.-]+(:\d+)?\/[a-z0-9/_-]*$/i.test(v)) {
    throw new Error(`PORTAL_API_URL inválido («${v}»): use una ruta del mismo origen (/api) o una URL https`)
  }
  return v.replace(/\/+$/, '')
}

/** El HTML de entrada se publica como index.html (el servidor sirve index.html ante cualquier ruta del SPA). */
const asIndex = (): Plugin => ({
  name: 'gpr-portal-index',
  closeBundle() { const out = fileURLToPath(new URL('./dist-portal/', import.meta.url)); if (existsSync(`${out}portal.html`)) renameSync(`${out}portal.html`, `${out}index.html`) },
})

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  define: { 'import.meta.env.VITE_API_URL': JSON.stringify(portalApiUrl()) },
  plugins: [
    react(),
    asIndex(),
    {
      // Ningún módulo de sesión administrativa entra al build público.
      name: 'gpr-portal-sin-sesion-admin',
      enforce: 'pre',
      resolveId(source, importer) {
        if (importer && /[\\/]src[\\/]/.test(importer) && /(^|\/)api\/session$/.test(source)) return publicSession
        return null
      },
    },
  ],
  build: {
    outDir: 'dist-portal',
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: { input: fileURLToPath(new URL('./portal.html', import.meta.url)) },
  },
})
