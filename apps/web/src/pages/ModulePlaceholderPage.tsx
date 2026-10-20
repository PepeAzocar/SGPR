/**
 * Página provisoria de los módulos en preparación (Gestor Documental, Firma Electrónica).
 * Solo muestra la ubicación y el estado: sin formularios, tablas ni datos simulados.
 */
export function ModulePlaceholderPage({ section, title }: { section: string; title: string }) {
  return (
    <div>
      <p className="hint" aria-label="Ubicación">{section.toUpperCase()} &gt; {title.toUpperCase()}</p>
      <div className="page-header">
        <h1>{title}</h1>
      </div>
      <div className="card">
        <p>En desarrollo...</p>
      </div>
    </div>
  );
}
