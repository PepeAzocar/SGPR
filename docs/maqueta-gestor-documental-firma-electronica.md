# Maqueta: Gestor Documental y Firma Electrónica (GPR_FASE12)

> Fecha: 2026-10-02. Alcance: solo menú, navegación, rutas y páginas «En desarrollo...». Sin lógica funcional.

## Resultado

«Gestor Documental» y «Firma Electrónica» quedan incorporados dentro de «Gestión de Personas», con 16 opciones navegables. Cada
página muestra solo su ubicación, su título y «En desarrollo...». El build compila y se verificó en el navegador.

## Defecto existente encontrado (no corregido, pendiente de autorización)

**Todo subgrupo anidado del menú necesita dos clics la primera vez que se abre.** Afecta a los dos grupos nuevos y también a
«Define compañía» y «Parámetros del sistema» (Utilidades), que ya existían.

- **Causa:** el estado inicial asume «cerrado» (`openGroups[label] ?? depth === 0`), pero `toggleGroup` asume «abierto»
  (`prev[label] ?? true`), así que el primer clic no cambia nada. Después alterna bien.
- **Arreglo propuesto:** una línea en `toggleGroup` de `apps/web/src/components/Layout.tsx`. No se aplicó porque es lógica compartida
  del menú existente.

## 1. Archivos modificados

- `apps/web/src/components/Layout.tsx`: dos grupos al final de «Gestión de Personas», con los helpers existentes `group()` y `link()`.
  Ninguna opción existente se movió ni se renombró.
- `apps/web/src/App.tsx`: las 16 rutas nuevas.
- `apps/web/src/components/Icon.tsx`: dos íconos (`folder` y `signature`) en el mapa SVG propio del sistema, sin librerías nuevas.

El repositorio ya tenía cambios sin confirmar de trabajo anterior; no se tocaron.

## 2. Archivos nuevos

- `apps/web/src/navigation/documentModules.ts`: única definición de etiquetas y rutas, compartida por el menú y el enrutador.
- `apps/web/src/pages/ModulePlaceholderPage.tsx`: línea de ubicación (p. ej. «GESTOR DOCUMENTAL > TIPOS DOCUMENTALES»), título y
  «En desarrollo...», con los estilos existentes (`hint`, `page-header`, `card`). No se modificó el `PlaceholderPage` que usa Nómina.

## 3. Árbol incorporado

```
Gestión de Personas
├── (opciones actuales, sin cambios)
├── Gestor Documental   [ícono carpeta]
│   ├── Documentos
│   ├── Tipos Documentales
│   ├── Plantillas de Documentos
│   ├── Clasificación Documental
│   ├── Búsqueda y Consulta
│   ├── Expediente Laboral
│   ├── Conservación y Retención
│   └── Auditoría Documental
└── Firma Electrónica   [ícono firma]
    ├── Solicitudes de Firma
    ├── Flujos de Firma
    ├── Gestión de Firmantes
    ├── Documentos Pendientes
    ├── Documentos Firmados
    ├── Evidencias de Firma
    ├── Historial de Firmas
    └── Configuración de Firma
```

## 4. Rutas agregadas

| Gestor Documental | Firma Electrónica |
|---|---|
| `/document-management/documents` | `/electronic-signature/requests` |
| `/document-management/document-types` | `/electronic-signature/flows` |
| `/document-management/templates` | `/electronic-signature/signers` |
| `/document-management/classification` | `/electronic-signature/pending` |
| `/document-management/search` | `/electronic-signature/signed` |
| `/document-management/employee-file` | `/electronic-signature/evidence` |
| `/document-management/retention` | `/electronic-signature/history` |
| `/document-management/audit` | `/electronic-signature/settings` |

## 5. Permisos

Solo se reutilizan los existentes. No hay permisos nuevos, ni base de datos, ni migraciones, ni backend.

- **Menú:** las opciones heredan la visibilidad de «Gestión de Personas» (`people.view`).
- **Rutas:** se protegen con `RequireRole` para `ADMIN` o `RRHH`, o con el permiso `people.view`, igual que «Ficha Persona».

## 6. Compilación

`npm run build:web` (verificación de tipos más build) terminó sin errores. Queda solo el aviso de tamaño de bundle, que ya existía.
El linter del proyecto (`oxlint`) no reporta problemas en los archivos tocados.

## 7. Pruebas y verificación

- La aplicación web no tiene suite de pruebas automatizadas, y el backend no cambió, así que no se corrieron sus pruebas.
- Verificación en el navegador, con el usuario de desarrollo del seed:
  - las 16 rutas muestran su ubicación, su título, «En desarrollo...» y el título correcto en la barra superior, sin formularios ni
    tablas;
  - la opción activa queda resaltada en el menú;
  - los grupos abren y cierran (con el defecto de los dos clics);
  - siguen funcionando Ficha Persona, Contratos, Ausencias, Posiciones, Control de Nómina, Recibos, Catálogos, Matrices de contrato,
    Seguridad (roles y usuarios) y el Portal del Colaborador.
- **Errores en consola:** solo en el Portal del Colaborador y anteriores a este cambio. El administrador no tiene ficha de
  colaborador, así que `/me/*` responde 404 y `/work-requests/mine` responde 403. Las páginas nuevas no hacen ninguna petición.

## 8. Confirmación

No se implementó ninguna lógica funcional de Gestor Documental ni de Firma Electrónica:
- ni almacenamiento, versionado, hashes ni retención;
- ni expediente real, APIs ni proveedores;
- ni FES/FEA, certificados, OTP, webhooks ni flujos reales.

## 9. Limitaciones

- El defecto de los dos clics descrito arriba, pendiente de autorización.
- El sistema no tenía breadcrumbs: la línea de ubicación usa el estilo de texto secundario existente.
- Siguiendo el patrón actual, solo los dos grupos llevan ícono; las 16 opciones hijas no, igual que «Contratos» o «Ausencias».
  Si se quieren íconos en Expediente Laboral o Auditoría, se agregan en `documentModules.ts`.
- Como el resto de los grupos anidados, los nuevos no se abren solos al entrar directo por URL a una de sus páginas.

## Próximo paso

No avanzar más allá de esta maqueta sin autorización.
