/** Boletín como documento imprimible: lo arma cada colegio en Administración → Boletín. */
import { Fragment, type ReactNode } from 'react';
import { ENTRY_EXIT_FIELDS } from './types';
import type { IndicatorCell, IndicatorRow, Period, ReportCard, ReportCardConfig, ReportField, ScaleBand } from './types';

export const DEFAULT_SIGNATURES = [{ label: 'Firma docente / preceptor', name: '' }, { label: 'Firma dirección', name: '' }, { label: 'Firma familia', name: '' }];

/** Nombre del rango al que pertenece una nota: 8 → "Avanzado". */
export const bandLabel = (bands: ScaleBand[] | undefined, value: number | null | undefined) => {
  if (value === null || value === undefined || !bands?.length) return null;
  return (bands.find((b) => value >= b.min && value <= b.max) ?? bands.find((b) => Math.round(value) >= b.min && Math.round(value) <= b.max))?.label ?? null;
};

/** Los números se escriben con coma decimal: 7,5. */
export const formatNumber = (n: number) => String(n).replace('.', ',');

/** Cómo se escribe una valoración: "8 - Avanzado", solo "Avanzado" (primer ciclo) o el valor conceptual. */
export const formatValue = (cell: IndicatorCell | undefined, config: Pick<ReportCardConfig, 'bands' | 'labelOnlyYears'> | undefined, gradeYear?: number) => {
  if (!cell) return '';
  if (cell.numericValue !== null && cell.numericValue !== undefined) {
    const label = bandLabel(config?.bands, cell.numericValue);
    if (!label) return formatNumber(cell.numericValue);
    return gradeYear !== undefined && config?.labelOnlyYears?.includes(gradeYear) ? label : `${formatNumber(cell.numericValue)} - ${label}`;
  }
  return cell.conceptualValue ?? '';
};

const shortPeriod = (p: Period) => (p.summaryOf ? `Nota ${p.summaryOf.replace('Cuatrimestre', 'cuatr.')}` : p.name);
/** Notas de cierre (de cuatrimestre o final del año): valen para el área entera, no llevan valoración por criterio. */
const isClosing = (p: Period) => !!p.summaryOf || !!p.isFinal;
const periodClass = (p: Period) => `rc-center${p.isFinal ? ' rc-final' : ''}`;
const dni = (v: string | null) => (v && /^\d{7,8}$/.test(v) ? v.replace(/\B(?=(\d{3})+(?!\d))/g, '.') : v);

const Signatures = ({ config, teacher }: { config: ReportCardConfig; teacher?: string | null }) =>
  config.signatures.length ? (
    <div className="rc-signatures">
      {config.signatures.map((s, i) => {
        const name = (s.courseTeacher && teacher) || s.name;
        return (
          <div key={i}>
            <div className="rc-sign-line" />
            {name && <div className="rc-sign-name">{name}</div>}
            <div className="rc-sign-label">{s.label}</div>
          </div>
        );
      })}
    </div>
  ) : null;

/** Datos del alumno en recuadros: la pregunta y su respuesta. */
const DataGrid = ({ fields, values }: { fields: ReportField[]; values?: Record<string, string> }) => (
  <div className="rc-general">
    {fields.map((f) => (
      <div key={f.key} className={f.type === 'TEXT' ? 'wide' : undefined}>
        <b>{f.label}</b>
        <span>{values?.[f.key] ?? ''}</span>
      </div>
    ))}
  </div>
);

const PageHead = ({ d, config }: { d: ReportCard; config: ReportCardConfig }) => (
  <>
    <header className="rc-head">
      {d.school?.logoUrl ? <img src={d.school.logoUrl} alt="" className="rc-logo" /> : <span />}
      <div className="rc-head-text">
        {config.headerLines.map((l, i) => <div key={i} className="rc-head-line">{l}</div>)}
        <div className="rc-school">{d.school?.name}</div>
        <div className="rc-head-sub">{config.title}{d.year ? ` · Ciclo lectivo ${d.year}` : ''}</div>
      </div>
    </header>
    <div className="rc-student">
      <span><b>Nombre:</b> {d.student.lastName}, {d.student.firstName}</span>
      {d.student.dni && <span><b>DNI:</b> {dni(d.student.dni)}</span>}
      <span><b>Nivel:</b> {d.level.name}</span>
      <span><b>Curso:</b> {d.division.name}{d.division.shift ? ` · ${d.division.shift}` : ''}</span>
    </div>
  </>
);

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="rc-section">
    <h3 className="rc-section-title">{title}</h3>
    {children}
  </section>
);

const ScaleTable = ({ config }: { config: ReportCardConfig }) => {
  const grouped = config.bands.some((b) => b.group?.trim());
  const group = (i: number) => config.bands[i]?.group?.trim() ?? '';
  /** Rangos seguidos con el mismo grupo ("Aprobado") comparten una sola celda. */
  const span = (i: number) => {
    let n = 1;
    while (i + n < config.bands.length && group(i + n) === group(i)) n++;
    return n;
  };
  return (
    <table className="rc-table rc-scale">
      <thead><tr><th colSpan={grouped ? 3 : 2}>Descripción de la escala de calificación</th></tr></thead>
      <tbody>
        {config.bands.map((b, i) => (
          <tr key={i}>
            <td>{b.description || '—'}</td>
            <td className="rc-center" style={{ width: '24%' }}><b>{b.label}</b><br />{b.min === b.max || Math.floor(b.max) === b.min ? b.min : `${b.min} a ${Math.floor(b.max)}`}</td>
            {grouped && (i === 0 || group(i - 1) !== group(i)) && <td className="rc-center rc-scale-group" rowSpan={span(i)} style={{ width: '17%' }}>{group(i)}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
};

/** Tabla de áreas (o de valoraciones actitudinales): cada área con su nota y, debajo, sus criterios. */
const GradesTable = ({ d: card, config, areas, extraRow, loaded, onlyRegular }: {
  d: ReportCard;
  config: ReportCardConfig;
  areas: Array<{ key: number; name: string; ppi?: boolean; cells: Record<number, string>; final?: string; indicators: IndicatorRow[] }>;
  extraRow?: ReactNode;
  /** Períodos que ya tienen algo cargado: ahí, un criterio sin valoración sale con un guion (no se evaluó). */
  loaded: Set<number>;
  /** Sin las columnas de cierre (nota de cuatrimestre, nota final): las valoraciones actitudinales no las llevan, salvo que tengan algo cargado. */
  onlyRegular?: boolean;
}) => {
  const d = onlyRegular ? { ...card, periods: card.periods.filter((p) => !isClosing(p) || areas.some((a) => a.cells[p.id])) } : card;
  const groups = d.periods.reduce<Array<{ name: string | null; count: number }>>((acc, p) => {
    const last = acc[acc.length - 1];
    if (last && last.name === p.groupName) last.count++;
    else acc.push({ name: p.groupName, count: 1 });
    return acc;
  }, []);
  const hasGroups = groups.some((g) => g.name);
  const showFinal = config.finalColumn && areas.some((a) => a.final !== undefined);
  return (
    <table className="rc-table">
      <thead>
        {hasGroups && (
          <tr>
            <th />
            {groups.map((g, i) => <th key={i} colSpan={g.count} className="rc-center">{g.name}</th>)}
            {showFinal && <th />}
          </tr>
        )}
        <tr>
          <th style={{ width: '38%' }}>Área</th>
          {d.periods.map((p) => <th key={p.id} className={periodClass(p)}>{shortPeriod(p)}</th>)}
          {showFinal && <th className="rc-center">Nota final</th>}
        </tr>
      </thead>
      <tbody>
        {areas.map((a) => (
          <Fragment key={a.key}>
            <tr className="rc-area">
              <td>
                <div className="rc-area-name">
                  <span>{a.name}</span>
                  {config.ppi && a.ppi !== undefined && <span className="rc-ppi">PPI: {a.ppi ? 'Sí' : 'No'}</span>}
                </div>
              </td>
              {d.periods.map((p) => <td key={p.id} className={periodClass(p)}>{a.cells[p.id] ?? ''}</td>)}
              {showFinal && <td className="rc-center">{a.final ?? ''}</td>}
            </tr>
            {a.indicators.map((ind) => (
              <tr key={ind.id} className="rc-indicator">
                <td>{ind.text}</td>
                {d.periods.map((p) => <td key={p.id} className="rc-center">{isClosing(p) ? '' : formatValue(ind.grades[p.id], config, d.division.gradeYear) || (loaded.has(p.id) ? '-' : '')}</td>)}
                {showFinal && <td />}
              </tr>
            ))}
          </Fragment>
        ))}
        {extraRow}
      </tbody>
    </table>
  );
};

/**
 * El boletín completo de un alumno. En pantalla es una hoja blanca; al imprimir, cada bloque grande empieza en
 * hoja nueva (carátula, hoja institucional, calificaciones).
 */
export const ReportCardDocument = ({ data: d, config: override }: { data: ReportCard; config?: ReportCardConfig }) => {
  const config = override ?? d.template;
  if (!config) return null;
  const year = d.division.gradeYear;
  const cellText = (g: ReportCard['rows'][number]['grades'][number] | undefined, p: Period) => {
    if (!g) return '';
    if (p.kind === 'NARRATIVE') return g.narrative ? 'Ver informe' : '';
    return formatValue(g, config, year);
  };
  const hasNumeric = d.periods.some((p) => p.kind === 'NUMERIC');
  // Con nota final a cargo de la docente, la final es la columna de ese período: no se agrega el promedio calculado.
  const averaged = hasNumeric && d.finalMode !== 'MANUAL';
  const areas: Array<{ key: number; name: string; ppi?: boolean; cells: Record<number, string>; final?: string; indicators: IndicatorRow[] }> = d.rows.map((r) => ({
    key: r.subjectId,
    name: r.subject,
    ppi: r.ppi ?? false,
    cells: Object.fromEntries(d.periods.map((p) => [p.id, cellText(r.grades[p.id], p)])),
    final: !averaged ? undefined : typeof r.final === 'number' ? formatValue({ numericValue: r.final, conceptualValue: null }, config, year) : '',
    indicators: r.indicators ?? [],
  }));
  const attitudinal = (d.attitudinal ?? []).map((a) => ({
    key: a.id,
    name: a.text,
    cells: Object.fromEntries(d.periods.map((p) => [p.id, formatValue(a.grades[p.id], config, year)])),
    indicators: a.indicators,
  }));
  const narratives = d.periods.filter((p) => p.kind === 'NARRATIVE').map((p) => ({ period: p, rows: d.rows.filter((r) => r.grades[p.id]?.narrative) })).filter((n) => n.rows.length);
  const observations = config.observations ? d.rows.flatMap((r) => d.periods.filter((p) => r.grades[p.id]?.observation).map((p) => ({ key: `${r.subjectId}-${p.id}`, subject: r.subject, period: p.name, text: r.grades[p.id].observation }))) : [];
  const onlyNarrative = d.periods.length > 0 && d.periods.every((p) => p.kind === 'NARRATIVE');
  const hasIndicators = areas.some((a) => a.indicators.length);
  const loaded = new Set<number>(
    d.periods
      .filter((p) => d.rows.some((r) => r.grades[p.id] || r.indicators?.some((i) => i.grades[p.id])) || d.attitudinal?.some((a) => a.grades[p.id] || a.indicators.some((i) => i.grades[p.id])))
      .map((p) => p.id)
  );
  const additional = config.additional?.enabled && config.additional.fields.length ? config.additional : null;
  const institutional = config.institutional.enabled && (config.institutional.text || (config.showScale && config.bands.length));
  const code = `BOL-${String(d.student.id).padStart(6, '0')}-${d.year ?? ''}`;
  const attendanceRow = d.attendance ? (
    <tr className="rc-area">
      <td><div className="rc-area-name">Inasistencias</div></td>
      {d.periods.map((p) => <td key={p.id} className={periodClass(p)}>{p.isFinal ? formatNumber(d.attendance!.total) : d.attendance!.byPeriod[p.id] ? formatNumber(d.attendance!.byPeriod[p.id].total) : ''}</td>)}
      {config.finalColumn && averaged && <td className="rc-center">{formatNumber(d.attendance.total)}</td>}
    </tr>
  ) : undefined;

  return (
    <article className="doc-paper rc">
      {config.cover && (
        <section className="rc-page rc-cover">
          {config.headerLines.map((l, i) => <div key={i} className="rc-cover-line">{l}</div>)}
          <div className="rc-cover-title">{config.title}</div>
          {d.year && <div className="rc-cover-year">{d.year}</div>}
          <div className="rc-cover-school">{d.school?.name}</div>
          <div className="rc-cover-student">{d.student.firstName} {d.student.lastName}</div>
          {d.student.dni && <div className="rc-cover-dni">DNI: {dni(d.student.dni)}</div>}
          <div className="rc-cover-course">{d.division.name}{d.division.shift ? ` · ${d.division.shift}` : ''}</div>
          {d.school?.logoUrl && <img src={d.school.logoUrl} alt="" className="rc-cover-logo" />}
          {d.school?.address && <div className="rc-cover-address">{d.school.address}</div>}
        </section>
      )}

      {institutional && (
        <section className="rc-page">
          {config.institutional.text && (
            <>
              {config.institutional.title && <h3 className="rc-inst-title">{config.institutional.title}</h3>}
              <p className="rc-text">{config.institutional.text}</p>
            </>
          )}
          {config.showScale && config.bands.length > 0 && <ScaleTable config={config} />}
        </section>
      )}

      <section className="rc-page">
        <PageHead d={d} config={config} />

        {config.general.enabled && config.general.fields.length > 0 && (
          <Section title={config.general.title || 'Aspectos generales'}>
            <DataGrid fields={config.general.fields} values={d.general} />
          </Section>
        )}

        {!d.periods.length && <p className="rc-text">Todavía no hay calificaciones publicadas para este ciclo.</p>}

        {d.periods.length > 0 && (!onlyNarrative || hasIndicators) && (
          <Section title={onlyNarrative ? 'Valoraciones' : 'Notas'}>
            <GradesTable d={d} config={config} loaded={loaded} areas={onlyNarrative ? areas.filter((a) => a.indicators.length).map((a) => ({ ...a, cells: {}, final: undefined })) : areas} extraRow={attendanceRow} />
          </Section>
        )}

        {narratives.map(({ period, rows }) => (
          <Section key={period.id} title={period.name}>
            {rows.map((r) => (
              <div key={r.subjectId} className="rc-narrative">
                {d.rows.length > 1 && <b>{r.subject}</b>}
                <p className="rc-text">{r.grades[period.id].narrative}</p>
              </div>
            ))}
          </Section>
        ))}

        {attitudinal.length > 0 && (
          <Section title={config.attitudinal.title || 'Valoraciones actitudinales'}>
            <GradesTable d={d} config={{ ...config, ppi: false }} loaded={loaded} areas={attitudinal} onlyRegular />
          </Section>
        )}

        {onlyNarrative && !hasIndicators && d.attendance && (
          <Section title="Inasistencias">
            <p className="rc-text">{d.periods.filter((p) => d.attendance!.byPeriod[p.id]).map((p) => `${p.name}: ${formatNumber(d.attendance!.byPeriod[p.id].total)}`).join(' · ') || `Total: ${formatNumber(d.attendance.total)}`}</p>
          </Section>
        )}

        {observations.length > 0 && (
          <Section title="Observaciones">
            {observations.map((o) => <p key={o.key} className="rc-text"><b>{o.subject} · {o.period}:</b> {o.text}</p>)}
          </Section>
        )}

        {config.showScale && config.bands.length > 0 && !institutional && <ScaleTable config={config} />}

        {config.blocks.map((b, i) => (
          <Section key={i} title={b.title || 'Información'}>
            <p className="rc-text">{b.text}</p>
          </Section>
        ))}

        {config.entryExit && (
          <>
            <Section title="Ingreso y egreso">
              <table className="rc-table rc-blank"><thead><tr>{ENTRY_EXIT_FIELDS.map((f) => <th key={f.key}>{f.label}</th>)}</tr></thead><tbody><tr>{ENTRY_EXIT_FIELDS.map((f) => <td key={f.key}>{d.general?.[f.key] ?? ''}</td>)}</tr></tbody></table>
            </Section>
            <Section title="Cambios de escuela">
              <table className="rc-table rc-blank"><thead><tr><th>Fecha</th><th>Causas</th><th>Pase a la escuela</th><th>Firma director/a</th></tr></thead><tbody><tr><td /><td /><td /><td /></tr></tbody></table>
            </Section>
          </>
        )}

        {additional && (
          <Section title={additional.title || 'Datos adicionales'}>
            <DataGrid fields={additional.fields} values={d.general} />
          </Section>
        )}

        <Signatures config={config} teacher={d.division.teacher} />
        <footer className="rc-foot">
          <span>{config.footer}</span>
          <span>{code}</span>
        </footer>
      </section>
    </article>
  );
};
