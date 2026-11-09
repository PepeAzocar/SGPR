# GPR · Matriz de cumplimiento Ley 21.719 (DP-01)

Evaluación técnica preparada el 2026-11-09. **No declara la conformidad jurídica de GPR**: esa conclusión requiere revisión especializada y las decisiones de cada empleadora.

Fuente legal: Ley N.° 21.719, Diario Oficial N.° 44.023 (13-12-2024), CVE 2583630. SHA-256 del PDF oficial: `a760962caa0348d4ad9d7530a42eee12370d5dd74ea968a19ab91f1c86109e2a`. Vigencia: 1-12-2026, primer día del mes 24 tras la publicación (disposición transitoria primera). Un proyecto de postergación (Boletín 18.623-07) estaba en trámite y no es ley a esta fecha.

Clasificación:
- **OV**: obligación legal verificada en el texto oficial.
- **IJ**: interpretación jurídica pendiente de validación.
- **BP**: buena práctica técnica.

Resultados:
- **IMPLEMENTADO**: control en funcionamiento y probado.
- **PREPARADO**: probado en aislamiento, pendiente de autorización.
- **PARCIAL**: cubre una parte del requisito.
- **PENDIENTE**: sin control.

| Norma | Requisito | Tipo | Control implementado | Evidencia | Resultado | Brecha pendiente |
|---|---|---|---|---|---|---|
| Art. 3° b), c) | Finalidad y proporcionalidad por tratamiento | OV | Inventario versionado con finalidad, base legal, categorías y destinatarios; las 19 Clases de Datos quedan asociadas a un tratamiento | `dp_tratamiento`, `dp_clase`; auditor `DP_SIN_FINALIDAD` | PARCIAL | Validar las 15 bases y finalidades por empresa |
| Art. 3° c) | Conservación limitada | OV | Plazo y fundamento por tratamiento; el auditor alerta conservación vencida solo con plazo determinado | `retentionExpired`; auditor `DP_CONSERVACION_VENCIDA` | PARCIAL | Ningún plazo está determinado; no hay supresión ni anonimización automática (no se eligió hacerla) |
| Art. 3° e) | Demostrar cumplimiento | OV | Registros inalterables de accesos, solicitudes, incidentes, decisiones y auditorías; esta matriz | Triggers `gd_inmutable` y `dp_*_guard` | IMPLEMENTADO | — |
| Art. 3° f); 14 quinquies | Seguridad adecuada al riesgo | OV | Permisos granulares en datos bancarios, familiares y sindicales; máscara del número de cuenta; cifrado documental listo; respaldo cifrado; rol de mínimos privilegios | `roles.guard.ts`, `file-crypto.ts`, `scripts/` | PARCIAL | Activar el cifrado documental, cifrar respaldos, rotar al rol mínimo y mover el token administrativo a cookie |
| Art. 3° h); 14 bis | Confidencialidad del personal | OV | Revelar la cuenta completa exige `people.bank.reveal`, asignado de forma explícita (ADMIN no lo hereda) | Prueba E2E | IMPLEMENTADO | Asignar el permiso solo a quien pague |
| Arts. 4° a 9° | Acceso, rectificación, supresión, oposición y portabilidad | OV | Bandeja por empresa y «Privacidad / Mis Datos» en el Portal; copia JSON sin credenciales ni datos de terceros | `dp_solicitud`; prueba E2E | IMPLEMENTADO | El alcance de la portabilidad (art. 9°) es IJ |
| Art. 6° | Rectificación con efecto remuneracional | IJ | Exige referencia a una nómina de corrección; nunca altera liquidaciones definitivas | `propose()` | IMPLEMENTADO | Comunicar la rectificación a los destinatarios |
| Art. 7° | Supresión con excepciones legales | OV/IJ | El rechazo fundado conserva los datos con obligación legal; nada se borra | Prueba E2E | IMPLEMENTADO | Matriz de obligaciones de conservación (IJ) |
| Art. 8° bis | Decisiones automatizadas: información, explicación, intervención humana y revisión | OV | Una liquidación bloqueada queda registrada con su explicación; el titular la ve y pide revisión humana | `dp_decision_auto`; Portal | PARCIAL | Solo cubre bloqueos de liquidación; la excepción aplicable (letras a, c) es IJ |
| Art. 8° ter; 11 | Bloqueo temporal en 2 días hábiles | OV (según la matriz de IMAGINADEM) | Plazo de 2 días hábiles y alerta | `dueDate()` | PARCIAL | No impide técnicamente el tratamiento durante el bloqueo |
| Art. 11 | Respuesta en 30 días corridos, prórroga única y denegación fundada con aviso de la Agencia | OV (según la matriz de IMAGINADEM) | Plazos, prórroga única, fundamento y aviso obligatorios; propone una persona y decide otra | `responseIssues()`; restricción `dp_solicitud_doble_control` | IMPLEMENTADO | Procedimientos de autenticación que dicte la Agencia |
| Art. 13 | Bases de licitud distintas del consentimiento | OV | Base propuesta por tratamiento (13 b, 13 c) | Inventario | PARCIAL | Validación jurídica; no usar el consentimiento como base laboral (IJ) |
| Art. 14 ter | Información y política accesible | OV | Políticas versionadas e inalterables, publicadas por una persona distinta y visibles en el Portal | `dp_politica` | PARCIAL | Redactar y publicar las políticas reales |
| Art. 14 sexies | Reporte a la Agencia, registro y aviso a titulares (sensibles, menores de 14, financieros) | OV | Registro de incidentes con deberes calculados; no se cierra sin reporte, aviso y medidas | `incidentDuties()`; prueba E2E | IMPLEMENTADO | Canal de reporte de la Agencia |
| Art. 15 bis | Contrato con encargados | OV | Encargado y referencia de contrato por empresa | `dp_empresa` | PARCIAL | Suscribir los contratos (IJ) |
| Art. 15 ter | Evaluación de impacto (sensibles sin consentimiento; tratamiento masivo) | OV | Evaluaciones por tratamiento, preparadas y aprobadas por personas distintas; riesgo alto no aprobable | `dp_eipd` | PARCIAL | Elaborarlas (al menos T02, T03, T05, T06, T07 y T08) |
| Art. 16; 16 bis | Datos sensibles y de salud | OV | Clasificación SENSIBLE/ESPECIAL; permisos granulares; cifrado documental preparado | Inventario y guard | PARCIAL | Activar el cifrado; base del art. 16 bis (IJ) |
| Arts. 20 y 44 | Régimen de órganos públicos | OV | Régimen PRIVADO/PÚBLICO por empresa | `dp_empresa.regime` | PARCIAL | Obligaciones propias del Título IV y Ley 20.285 (IJ) |
| — | Separación por empresa | BP | Alcance por empresa en las consultas; auditor `DP_ACCESO_CRUZADO` | Prueba E2E | IMPLEMENTADO | Probar con datos de varias empresas reales |
| — | Detección de accesos indebidos | BP | Auditor: accesos masivos, descargas, exportaciones, permisos excesivos, rol legado | `privacy-findings.ts` | IMPLEMENTADO | Calibrar umbrales con el uso real |
| — | Respaldos protegidos | BP (art. 14 quinquies) | `secure-backup.mjs` (AES-256-GCM) con restauración probada | Prueba en copia temporal | PREPARADO | Custodia de la clave y reemplazo de los respaldos en claro |

## Pendientes que requieren autorización o decisión jurídica

1. **Activar el cifrado documental** (`GPR_KEY_FILE` con clave `storage`) y ejecutar `scripts/encrypt-storage.mjs --aplicar` sobre `ALMACENAMIENTO_PRIVADO`. Antes debe definirse la custodia de la clave fuera del equipo: si se pierde, los documentos no se recuperan.
2. **Respaldos cifrados**: definir la custodia de la clave `backup`. Después, generar los respaldos con `scripts/secure-backup.mjs` y reemplazar los respaldos en claro de `RESPALDOS_BD` (11 a la fecha).
3. **Rol de PostgreSQL de mínimos privilegios** (`scripts/least-privilege-role.sql`): exige crear el rol, rotar la contraseña y cambiar `DATABASE_URL`, con las migraciones ejecutadas con el usuario propietario.
4. **Token administrativo en cookie `HttpOnly` con CSRF** (hoy en `localStorage`): es un cambio de la autenticación productiva y no se aplicó.
5. **Cifrado del número de cuenta bancaria en la base**: hoy está enmascarado en la API, pero en claro en la base, porque lo usan los lotes bancarios.
6. **Validación jurídica** de los 15 tratamientos, los plazos de conservación, el régimen público, el art. 8° bis y el art. 16 bis.
