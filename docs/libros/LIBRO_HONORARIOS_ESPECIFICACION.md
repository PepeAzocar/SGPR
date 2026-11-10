# GPR · Libro de Honorarios — especificación funcional (LRE-01, Etapa 7)

**Estado: PENDIENTE DE HABILITACIÓN.**
- La opción aparece en *Nómina → Libros → Libro de Honorarios* como deshabilitada.
- No tiene cálculos, emisiones ni exportaciones activas.
- Este documento es la especificación para implementarla más adelante.

**No usa el catálogo del LRE.** Los honorarios no son remuneraciones (art. 62 del Código del Trabajo). Se rigen por la normativa tributaria del SII.

## Convenciones

- **AV:** la norma debe verificarse en su texto oficial (SII / BCN) antes de implementar. En LRE-01 no se descargó ni verificó ninguna norma de honorarios.
- **DE:** decisión de la empleadora.

## 1. Fuentes y obligaciones a verificar (AV)

| Tema | Fuente probable | Uso en el libro |
|---|---|---|
| Boleta de honorarios electrónica (BHE) | SII. Ley sobre Impuesto a la Renta (LIR), art. 42 N°2 y art. 74 N°2 | Documento de origen de cada fila |
| Boleta de prestación de servicios de terceros (BTE) | SII | Cuando el prestador no emite BHE, la emite el receptor |
| Retención de impuesto | LIR, art. 74 N°2. Tasa gradual de la Ley 21.133 | Monto retenido por boleta y período |
| Declaración mensual de retenciones | Formulario 29 del SII | Total mensual del libro, para cuadrar con el F29 |
| Declaración jurada anual de honorarios | DJ 1879 del SII | Consolidado anual por prestador |
| Cotización previsional de trabajadores independientes | Ley 21.133 (operación renta) | Informativo: no es un descuento del pagador |

La tasa de retención varía por año. GPR ya la parametriza en el módulo Honorarios, y el libro debe leerla de ahí, nunca fijarla en el código.

## 2. Alcance funcional propuesto

1. **Opción:** *Nómina → Libros → Libro de Honorarios*, con permisos propios (`honorarios.books.view`, `.detail` y `.export`). No reutiliza `payroll.books.*`.
2. **Origen exclusivo:** las boletas registradas y aprobadas en el módulo Honorarios (BHE y BTE) y sus pagos conciliados. No se recalcula nada.
3. **Filtros** (los mismos patrones del Libro de Remuneraciones):
   - Empresa, año y mes, rango de períodos.
   - Centro de costo, área o establecimiento de la imputación.
   - Prestador, mediante buscador por RUN o nombre.
   - Estado de la boleta.
4. **Columnas** de la fila por boleta:
   - Fecha de emisión, tipo (BHE o BTE), folio, RUT y nombre del prestador.
   - Monto bruto, retención, líquido pagado y fecha de pago.
   - Contrato de honorarios e imputación (centro de costo).
5. **Totales:** por mes, por prestador, por centro de costo y general.
6. **Conciliación:**
   - Contra el módulo Honorarios: boletas, pagos y transferencias conciliadas.
   - Contra el monto declarado en el F29: se registra manualmente, con evidencia.
7. **Salidas:** pantalla, impresión y PDF, con el mismo motor y diseño del Libro de Remuneraciones. Exportación para la DJ 1879 solo si el SII publica un formato de carga verificable (AV).
8. **Gobernanza:**
   - Emisiones inalterables con SHA-256, como `lre_emision`, pero en tablas propias de honorarios.
   - Accesos registrados en `dp_acceso`, bajo la categoría HONORARIOS.
   - Datos personales tratados según el tratamiento T13 del inventario DP-01.

## 3. Lo que NO se hace

- No se mezclan honorarios con el LRE.
- No se generan columnas 11xx a 5xxx.
- No se informa a la DT.
- No se declara al SII desde GPR. Las presentaciones se registran después, con evidencia.

## 4. Condiciones para habilitar

1. Verificar las fuentes AV.
2. Validar con un asesor tributario las tasas, la DJ 1879 y el F29.
3. Crear la migración aditiva y los permisos.
4. Realizar pruebas E2E con boletas ficticias en una copia temporal.
5. Obtener la autorización expresa del responsable.
