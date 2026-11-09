# Procedimiento de atención de derechos de los titulares

**Versión 0.1 · BORRADOR PARA REVISIÓN JURÍDICA · no publicado** · Tipo en GPR: `PROCEDIMIENTO_DERECHOS`.
Base: arts. 4° a 11 de la Ley 19.628, modificada por la Ley 21.719. Los plazos del art. 11 fueron verificados en el texto oficial.

| Paso | Qué ocurre | Quién | Plazo | Control en GPR |
|---|---|---|---|---|
| 1. Ingreso | El titular envía la solicitud por el Portal (*Privacidad / Mis Datos*), por correo o de forma presencial | Titular u operador | — | `dp_solicitud`, estado RECIBIDA; el vencimiento se calcula al ingresar |
| 2. Identidad | Se verifica la identidad por sesión del Portal con verificación en dos pasos, o con cédula si es presencial. Se anota el método | Operador con `privacy.dsr.manage` | Al ingresar | Campo `identityMethod`, obligatorio |
| 3. Análisis | Se identifican los datos y tratamientos afectados y las obligaciones legales de conservación | Operador | — | Estado EN_ANALISIS |
| 4. Prórroga (opcional) | Una sola vez, hasta 30 días corridos, con motivo informado al titular | Operador | Antes del vencimiento | `extend()` rechaza una segunda prórroga |
| 5. Propuesta | Respuesta escrita. Si no se acoge del todo, lleva el fundamento y el aviso de que el titular puede reclamar ante la Agencia dentro de 30 días hábiles. Una rectificación con efecto en remuneraciones indica la nómina de corrección | Operador | — | `responseIssues()`; `correctionRef` obligatorio |
| 6. Decisión | La aprueba **una persona distinta** de quien la propuso | Usuario con `privacy.dsr.approve` (ADMIN no lo hereda) | Dentro de 30 días corridos (o la prórroga) | Restricción `dp_solicitud_doble_control` |
| 7. Entrega y cierre | Respuesta y, en acceso o portabilidad, copia estructurada (JSON) sin credenciales ni datos de terceros | Operador | — | Estado CERRADA; eventos inalterables |

Reglas especiales:
- **Bloqueo temporal:** la solicitud debe ser fundada y se responde dentro de 2 días hábiles. El bloqueo no afecta el almacenamiento de los datos (art. 11). GPR alerta el plazo. **Brecha:** el bloqueo aún no impide técnicamente el tratamiento.
- **Supresión:** nunca se borra lo que la ley obliga a conservar. Se responde con un rechazo parcial fundado.
- **Revisión de una decisión automatizada** (art. 8° bis): la solicitud queda vinculada a la decisión registrada. Una persona revisa el caso y deja constancia del resultado.
- **Vencimientos:** el Agente Auditor alerta `DP_SOLICITUD_POR_VENCER` (5 días antes) y `DP_SOLICITUD_VENCIDA`.
