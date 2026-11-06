# Portal del Colaborador — despliegue seguro (preparado, NO aplicado)

Esta carpeta prepara la publicación del portal en internet. **No se publicó ni se modificó producción.**
Publicar requiere tu autorización, un dominio y un certificado TLS.

## Arquitectura

```
Internet ──HTTPS──> nginx (portal.ejemplo.cl)
                      ├─ /colaborador, /verificar  → sitio estático (build de apps/web)
                      ├─ /api/portal/*            → API GPR (127.0.0.1:3000)  sesión por cookie + CSRF
                      ├─ /api/public/certificates → API GPR                    verificación limitada
                      └─ /api/* (resto)           → 404 (la administración interna no se expone)
API GPR ──> PostgreSQL (solo en localhost o red privada; nunca publicado)
```

- El panel administrativo sigue en la red interna o detrás de VPN, en otro dominio o puerto.
- La cookie de sesión del portal no autoriza la API administrativa, y un token administrativo
  no abre el portal (está probado en la E2E, AUT-06 y AUT-07).

## Variables de entorno del API (producción)

| Variable | Valor recomendado | Nota |
|---|---|---|
| `JWT_SECRET` | 64 bytes aleatorios | Rotado el 06-11-2026 en el entorno local. Al rotarlo se cierran todas las sesiones administrativas: cada usuario vuelve a iniciar sesión. En producción el API no arranca con un secreto por defecto o de menos de 32 caracteres. |
| `PORTAL_MFA_KEY` | 32 bytes aleatorios (hex) | Cifra los secretos MFA. Sin esta clave, el MFA queda deshabilitado mientras `JWT_SECRET` siga con el valor por defecto. |
| `PORTAL_PUBLIC_URL` | `https://portal.ejemplo.cl` | Base de los enlaces de recuperación y de verificación de certificados. |
| `CORS_ORIGIN` | `https://portal.ejemplo.cl,https://gpr-interno…` | Lista de orígenes separada por comas. Nunca `*`. |
| `TRUST_PROXY` | `1` | Usa la IP real del cliente detrás de nginx para limitar solicitudes. |
| `PORTAL_COOKIE_SECURE` | (sin definir = `true`) | Solo se pone `false` para pruebas sin HTTPS fuera de localhost. |
| `PORTAL_SESSION_HOURS` / `PORTAL_IDLE_MINUTES` | `8` / `30` | Vida absoluta de la sesión y tiempo máximo de inactividad. |
| `PORTAL_RESET_MINUTES` | `30` | Vigencia del enlace de recuperación. |
| `PORTAL_MAIL_CHANNEL` | `SMTP` en producción; `ARCHIVO` solo para pruebas locales | `ARCHIVO` deja los correos como .eml y no envía nada. |
| `PORTAL_SMTP_HOST` / `PORTAL_SMTP_PORT` / `PORTAL_SMTP_SECURE` | Proveedor transaccional elegido por la empresa; `tls` (465) o `starttls` (587) | `none` solo se admite contra localhost. |
| `PORTAL_SMTP_USER` / `PORTAL_SMTP_PASS` / `PORTAL_SMTP_FROM` | Credenciales de una cuenta institucional (no personal) y remitente, p. ej. `GPR <no-responder@empresa.cl>` | Configurar SPF, DKIM y DMARC del dominio remitente. |

## Pendientes antes de publicar

1. **Dominio y certificado TLS** autorizados.
2. **Canal de correo real.** El cliente SMTP ya está implementado: basta configurar las variables PORTAL_SMTP_* con un proveedor institucional y `PORTAL_MAIL_CHANNEL=SMTP`.
3. Generar en el servidor de producción secretos propios (`JWT_SECRET` y `PORTAL_MFA_KEY`), distintos de los locales.
4. **Validar** los puntos marcados en `docs/portal/CONFORMIDAD_LEGAL.md` y los **calendarios 2026 y 2027** de feriados.
5. **Ley 21.719** (vigente desde el 01-12-2026): incorporar este tratamiento al registro de actividades
   de tratamiento y a la política de privacidad, informando:
   - finalidad: gestión laboral;
   - base de licitud: contrato de trabajo y obligación legal;
   - plazos de conservación;
   - derechos de los titulares.
6. Respaldo cifrado de la base antes de migrar producción y prueba de restauración.
