import react from '@vitejs/plugin-react'
import { renameSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'

// ARQ-PORTAL-02 · E-6: build PÚBLICO e independiente del Portal del Colaborador → dist-portal/
// Uso: npm run build:portal  (VITE_API_URL=https://portal.dominio.cl/api para el servidor)
const publicSession = fileURLToPath(new URL('./src/portal-build/session-public.ts', import.meta.url))

/** El HTML de entrada se publica como index.html (el servidor sirve index.html ante cualquier ruta del SPA). */
const asIndex = (): Plugin => ({
  name: 'gpr-portal-index',
  closeBundle() { const out = fileURLToPath(new URL('./dist-portal/', import.meta.url)); if (existsSync(`${out}portal.html`)) renameSync(`${out}portal.html`, `${out}index.html`) },
})

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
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
