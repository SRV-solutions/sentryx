import { Fragment } from 'react';
import type { ReportCard, Period, GradeValue, IndicatorRow } from './types';
import { Badge } from '../ui';
import { formatValue } from './reportCard';

const cell = (g: GradeValue | undefined, kind: Period['kind'], data: ReportCard) => {
  if (!g) return <span className="muted">—</span>;
  const tone = g.atRisk ? { color: 'var(--danger)', fontWeight: 800 } : { fontWeight: 700 };
  if (kind === 'NUMERIC') return <span style={tone}>{formatValue(g, data.template, data.division.gradeYear) || '—'}</span>;
  if (kind === 'CONCEPTUAL') return <span style={tone}>{g.conceptualValue ?? '—'}</span>;
  return <span className="small">{g.narrative ? 'Ver informe' : '—'}</span>;
};

/**
 * Boletín adaptado al nivel:
 * - Secundario: bimestres agrupados por cuatrimestre + nota final (promedio de los numéricos, o la que carga la
 *   docente si el nivel tiene «Nota final» como valoración integral).
 * - Primario: escala conceptual por trimestre.
 * - Inicial: informes narrativos (se muestran como texto, no como tabla).
 */
export const ReportCardView = ({ data }: { data: ReportCard }) => {
  if (!data.periods.length)
    return <div className="alert alert-info">Todavía no hay calificaciones publicadas para este ciclo.</div>;

  if (data.level.type === 'INICIAL' || data.periods.every((p) => p.kind === 'NARRATIVE')) {
    return (
      <div className="stack">
        {data.periods.map((p) => (
          <section key={p.id} className="card card-pad stack">
            <h3 className="h2">{p.name}</h3>
            {data.rows.map((r) => {
              const g = r.grades[p.id];
              if (!g?.narrative && !g?.observation) return null;
              return (
                <div key={r.subjectId} className="stack" style={{ gap: 4 }}>
                  {data.rows.length > 1 && <div className="h3">{r.subject}</div>}
                  <p style={{ whiteSpace: 'pre-wrap', lineHeight: 1.6 }}>{g.narrative}</p>
                  {g.observation && <p className="small muted">{g.observation}</p>}
                </div>
              );
            })}
          </section>
        ))}
      </div>
    );
  }

  const groups = data.periods.reduce<Array<{ name: string | null; periods: Period[] }>>((acc, p) => {
    const last = acc[acc.length - 1];
    if (last && last.name === p.groupName) last.periods.push(p);
    else acc.push({ name: p.groupName, periods: [p] });
    return acc;
  }, []);
  const hasGroups = groups.some((g) => g.name);
  const numeric = data.periods.filter((p) => p.kind === 'NUMERIC');
  const manualFinal = data.finalMode === 'MANUAL';
  // Con nota final a cargo de la docente, la final es la columna de ese período: no se muestra el promedio.
  const hasFinal = numeric.length > 0 && data.template?.finalColumn !== false && !manualFinal;
  const closing = (p: Period) => !!p.summaryOf || !!p.isFinal;
  const gradeYear = data.division.gradeYear;
  /** Renglones de criterios debajo de un área (o de una valoración actitudinal). */
  const indicatorRows = (list: IndicatorRow[] | undefined) =>
    list?.map((ind) => (
      <tr key={ind.id}>
        <td className="sticky-col small muted" style={{ whiteSpace: 'normal', minWidth: 190, maxWidth: 340, paddingLeft: 22 }}>{ind.text}</td>
        {data.periods.map((p) => <td key={p.id} className="small">{closing(p) ? null : formatValue(ind.grades[p.id], data.template, gradeYear) || <span className="muted">—</span>}</td>)}
        {hasFinal && <td />}
      </tr>
    ));
  const generalFields = data.template?.general.enabled ? data.template.general.fields.filter((f) => data.general?.[f.key]) : [];
  const narrativePeriods = data.periods.filter((p) => p.kind === 'NARRATIVE');
  const s = data.level.settings;
  const legend = [
    data.periods.some((p) => p.kind === 'CONCEPTUAL') ? `Escala conceptual: ${s.conceptualScale.join(' · ')}.` : null,
    numeric.length ? `Nota numérica de ${s.numericMin} a ${s.numericMax}; aprobación: ${s.passingGrade}.` : null,
    // Repite: las materias que ya había aprobado el año anterior se aprueban con la nota que configuró el nivel.
    data.rows.some((r) => r.passingGrade !== undefined) ? `(*) Materia ya aprobada el año anterior: aprueba con ${data.rows.find((r) => r.passingGrade !== undefined)!.passingGrade}.` : null,
    hasFinal ? (data.periods.some((p) => p.summaryOf) ? 'Nota cuatr. = nota de cierre de cada cuatrimestre; Final = promedio de las dos.' : 'Final = promedio de las notas numéricas.') : null,
    data.periods.some((p) => p.isFinal) ? 'Nota final = valoración integral del año que define la docente (no es un promedio).' : null,
    narrativePeriods.length ? 'Los informes escritos están debajo de la tabla.' : null,
  ].filter(Boolean).join(' ');

  return (
    <div className="stack">
      <div className="table-wrap">
        <table className="table">
          <thead>
            {hasGroups && (
              <tr>
                <th className="sticky-col" />
                {groups.map((g, i) => (
                  <th key={i} colSpan={g.periods.length} style={{ textAlign: 'center' }}>{g.name}</th>
                ))}
                {hasFinal && <th />}
              </tr>
            )}
            <tr>
              <th className="sticky-col">Materia</th>
              {data.periods.map((p) => (
                <th key={p.id} title={p.isFinal ? 'Valoración integral del año (no es un promedio)' : p.summaryOf ? `Nota de cierre del ${p.summaryOf}` : p.kind === 'CONCEPTUAL' ? 'Conceptual' : 'Numérica'} style={closing(p) ? { background: 'var(--surface-2)' } : undefined}>
                  {p.summaryOf ? 'Nota cuatr.' : p.name.replace('Bimestre', 'Bim.').replace('Trimestre', 'Trim.')}
                </th>
              ))}
              {hasFinal && <th>Final</th>}
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r) => (
              <Fragment key={r.subjectId}>
                <tr>
                  <td className="sticky-col" style={{ fontWeight: 700 }}>{r.subject}{r.passingGrade !== undefined && <span className="xs muted" title={`Aprueba con ${r.passingGrade}`}> (*)</span>}{r.ppi && <span className="xs muted"> · PPI</span>}</td>
                  {data.periods.map((p) => (
                    <td key={p.id}>{cell(r.grades[p.id], p.kind, data)}</td>
                  ))}
                  {hasFinal && (
                    <td>{r.final === null ? <span className="muted">—</span> : <Badge tone={r.finalApproved ? 'ok' : 'danger'}>{r.final}</Badge>}</td>
                  )}
                </tr>
                {indicatorRows(r.indicators)}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      {!!data.attitudinal?.length && (
        <>
          <h3 className="h3">{data.template?.attitudinal.title || 'Valoraciones actitudinales'}</h3>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th className="sticky-col">Área</th>
                  {data.periods.map((p) => <th key={p.id}>{closing(p) ? '' : p.name.replace('Bimestre', 'Bim.').replace('Trimestre', 'Trim.')}</th>)}
                  {hasFinal && <th />}
                </tr>
              </thead>
              <tbody>
                {data.attitudinal.map((a) => (
                  <Fragment key={a.id}>
                    <tr>
                      <td className="sticky-col" style={{ fontWeight: 700 }}>{a.text}</td>
                      {data.periods.map((p) => <td key={p.id} style={{ fontWeight: 700 }}>{closing(p) ? null : formatValue(a.grades[p.id], data.template, gradeYear) || <span className="muted">—</span>}</td>)}
                      {hasFinal && <td />}
                    </tr>
                    {indicatorRows(a.indicators)}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {generalFields.length > 0 && (
        <section className="card card-pad stack" style={{ gap: 6 }}>
          <h3 className="h3">{data.template!.general.title || 'Aspectos generales'}</h3>
          {generalFields.map((f) => <p key={f.key} className="small" style={{ margin: 0 }}><b>{f.label}</b> {data.general![f.key]}</p>)}
        </section>
      )}
      <p className="xs muted">{legend} En rojo: valoraciones por debajo de lo esperado.</p>
      {narrativePeriods.map((p) => {
        const rows = data.rows.filter((r) => r.grades[p.id]?.narrative);
        if (!rows.length) return null;
        return (
          <section key={p.id} className="card card-pad stack">
            <h3 className="h3">{p.name}</h3>
            {rows.map((r) => (
              <div key={r.subjectId} className="stack" style={{ gap: 4 }}>
                {data.rows.length > 1 && <div className="small" style={{ fontWeight: 700 }}>{r.subject}</div>}
                <p className="small" style={{ whiteSpace: 'pre-wrap', lineHeight: 1.6 }}>{r.grades[p.id].narrative}</p>
              </div>
            ))}
          </section>
        );
      })}
      {data.rows.some((r) => Object.values(r.grades).some((g) => g.observation)) && (
        <section className="card card-pad stack">
          <h3 className="h3">Observaciones</h3>
          {data.rows.flatMap((r) =>
            data.periods
              .filter((p) => r.grades[p.id]?.observation)
              .map((p) => (
                <p key={`${r.subjectId}-${p.id}`} className="small">
                  <b>{r.subject} · {p.name}:</b> {r.grades[p.id].observation}
                </p>
              ))
          )}
        </section>
      )}
    </div>
  );
};
