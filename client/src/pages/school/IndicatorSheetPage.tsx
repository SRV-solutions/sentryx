import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowLeft, Check, Lock, Save } from 'lucide-react';
import { apiGet, apiSend } from '../../lib/api';
import { bandLabel } from '../../school/reportCard';
import { Badge, Chips, Empty, ErrorBox, Skeleton, useToast } from '../../ui';
import type { LevelSettings, Period, PersonLite, ScaleBand } from '../../school/types';

interface Sheet {
  division: { id: number; name: string };
  subject: { id: number; name: string } | null;
  level: { id: number; name: string; settings: LevelSettings };
  title: string;
  bands: ScaleBand[];
  periods: Period[];
  students: PersonLite[];
  indicators: Array<{ id: number; text: string; parentId: number | null; isArea: boolean }>;
  grades: Array<{ indicatorId: number; studentId: number; periodId: number; numericValue: number | null; conceptualValue: string | null }>;
  canEdit: boolean;
  canEditClosed: boolean;
}

const cellKey = (studentId: number, indicatorId: number) => `${studentId}:${indicatorId}`;

/**
 * Planilla de criterios: alumnos en filas, criterios en columnas. Sirve para los criterios de una materia
 * (/materias/:divisionId/:subjectId/criterios) y para las valoraciones actitudinales del curso (/valoraciones/:divisionId).
 */
export default function IndicatorSheetPage() {
  const params = useParams();
  const divisionId = Number(params.divisionId);
  const subjectId = params.subjectId ? Number(params.subjectId) : null;
  const toast = useToast();
  const qc = useQueryClient();
  const key = ['indicator-sheet', divisionId, subjectId];
  const q = useQuery({ queryKey: key, queryFn: () => apiGet<Sheet>(`/school/grades/indicators/sheet?divisionId=${divisionId}${subjectId ? `&subjectId=${subjectId}` : ''}`) });
  const [periodId, setPeriodId] = useState<number | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [fill, setFill] = useState<Record<number, string>>({});

  const d = q.data;
  useEffect(() => {
    if (d && periodId === null) setPeriodId((d.periods.find((p) => !p.closed) ?? d.periods[d.periods.length - 1])?.id ?? null);
  }, [d, periodId]);
  const period = d?.periods.find((p) => p.id === periodId);
  const numeric = period?.kind === 'NUMERIC';

  const original = useMemo(() => {
    const map: Record<string, string> = {};
    d?.grades.filter((g) => g.periodId === periodId).forEach((g) => (map[cellKey(g.studentId, g.indicatorId)] = g.numericValue?.toString() ?? g.conceptualValue ?? ''));
    return map;
  }, [d, periodId]);
  useEffect(() => (setDrafts(original), setFill({})), [original]);

  const dirty = Object.keys(drafts).filter((k) => (drafts[k] ?? '') !== (original[k] ?? ''));
  const editable = !!d && !!period && d.canEdit && (!period.closed || d.canEditClosed);

  const save = useMutation({
    mutationFn: () =>
      apiSend<{ saved: number }>('PUT', '/school/grades/indicators/sheet', {
        divisionId,
        subjectId,
        periodId,
        entries: dirty.map((k) => {
          const [studentId, indicatorId] = k.split(':').map(Number);
          const v = drafts[k];
          return { studentId, indicatorId, numericValue: numeric && v !== '' ? Number(v.replace(',', '.')) : null, conceptualValue: !numeric && v ? v : null };
        }),
      }),
    onSuccess: (r) => (toast(`Guardado (${r.saved} cambios)`), qc.invalidateQueries({ queryKey: key })),
    onError: (e: Error) => toast(e.message, true),
  });

  if (q.error) return <ErrorBox error={q.error} />;
  if (!d) return <Skeleton count={5} h={56} />;
  const s = d.level.settings;
  const back = subjectId ? `/materias/${divisionId}/${subjectId}` : '/materias';
  const set = (k: string, v: string) => setDrafts((prev) => ({ ...prev, [k]: v }));
  const clean = (v: string) => (numeric ? v.replace(/[^\d.,]/g, '').slice(0, 5) : v);
  /** Completa con ese valor a los alumnos que todavía no tienen valoración en el criterio. */
  const fillEmpty = (indicatorId: number) => {
    const v = fill[indicatorId];
    if (!v) return;
    setDrafts((prev) => {
      const next = { ...prev };
      d.students.forEach((st) => !next[cellKey(st.id, indicatorId)] && (next[cellKey(st.id, indicatorId)] = v));
      return next;
    });
  };
  const input = (value: string, onChange: (v: string) => void, label: string, disabled = false) =>
    numeric ? (
      <input className="input" style={{ width: 62, color: value !== '' && Number(value.replace(',', '.')) < s.passingGrade ? 'var(--danger)' : undefined }} inputMode="decimal" value={value} disabled={disabled} onChange={(e) => onChange(clean(e.target.value))} aria-label={label} title={bandLabel(d.bands, value === '' ? null : Number(value.replace(',', '.'))) ?? undefined} />
    ) : (
      <select className="select" style={{ width: 128 }} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} aria-label={label}>
        <option value="">—</option>
        {s.conceptualScale.map((c) => <option key={c} value={c}>{c}</option>)}
      </select>
    );

  return (
    <div className="stack" style={{ paddingBottom: dirty.length ? 80 : 0 }}>
      <Link to={back} className="row small muted"><ArrowLeft size={16} /> {subjectId ? d.subject?.name : 'Materias'}</Link>
      <div>
        <h1 className="h1">{subjectId ? `Criterios · ${d.title}` : d.title}</h1>
        <p className="muted small">{d.division.name} · {d.level.name}{subjectId ? '' : ' · las cargan los docentes del curso y la conducción'}</p>
      </div>

      {!d.indicators.length ? (
        <Empty title={subjectId ? 'Esta área todavía no tiene criterios' : 'Todavía no hay valoraciones actitudinales'} text="Los arma la conducción o secretaría en Administración → Boletín." />
      ) : !period ? (
        <Empty title="El nivel no tiene períodos de evaluación en este ciclo" />
      ) : (
        <>
          <Chips
            value={period.id}
            onChange={(v) => {
              if (dirty.length && !confirm('Tenés cambios sin guardar. ¿Cambiar de período igual?')) return;
              setPeriodId(v);
            }}
            items={d.periods.map((p) => ({ value: p.id, label: <>{p.name}{p.closed && <Lock size={12} className="chip-icon" aria-label="Cerrado" />}{p.published && <Check size={13} className="chip-icon" aria-label="Publicado" />}</> }))}
          />
          <div className="row wrap" style={{ gap: 6 }}>
            <Badge tone="info">{numeric ? `Numérica ${s.numericMin}–${s.numericMax}` : 'Escala conceptual'}</Badge>
            {period.closed && <Badge tone="warn"><Lock size={12} /> Cerrado</Badge>}
            {period.published && <Badge tone="ok">Publicado a familias</Badge>}
          </div>
          {!d.canEdit && <div className="alert alert-info small">Vista de solo lectura.</div>}
          {d.canEdit && period.closed && !d.canEditClosed && <div className="alert alert-warn small">El período está cerrado. Si necesitás corregir algo, pedile a la dirección que lo reabra.</div>}
          {numeric && d.bands.length > 0 && <p className="xs muted" style={{ margin: 0 }}>{d.bands.map((b) => `${b.label}: ${b.min === Math.floor(b.max) ? b.min : `${b.min} a ${Math.floor(b.max)}`}`).join(' · ')}</p>}

          <div className="table-wrap">
            <table className="table matrix">
              <thead>
                <tr>
                  <th className="sticky-col">Alumno/a</th>
                  {d.indicators.map((ind, i) => (
                    <th key={ind.id} className={`crit ${ind.isArea ? 'area' : ''}`} title={ind.text}>
                      {ind.isArea ? ind.text : `${i + 1}. ${ind.text.length > 70 ? `${ind.text.slice(0, 68)}…` : ind.text}`}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {editable && (
                  <tr>
                    <td className="sticky-col xs muted">Completar a quienes no tienen</td>
                    {d.indicators.map((ind) => (
                      <td key={ind.id}>
                        <div className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
                          {input(fill[ind.id] ?? '', (v) => setFill((p) => ({ ...p, [ind.id]: v })), `Valor para completar: ${ind.text}`)}
                          <button type="button" className="btn btn-sm btn-ghost" style={{ padding: '4px 8px' }} disabled={!fill[ind.id]} onClick={() => fillEmpty(ind.id)} aria-label={`Completar ${ind.text}`}><ArrowDown size={14} /></button>
                        </div>
                      </td>
                    ))}
                  </tr>
                )}
                {d.students.map((st) => (
                  <tr key={st.id}>
                    <td className="sticky-col" style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{st.lastName}, {st.firstName}</td>
                    {d.indicators.map((ind) => {
                      const k = cellKey(st.id, ind.id);
                      const changed = (drafts[k] ?? '') !== (original[k] ?? '');
                      return <td key={ind.id} style={changed ? { background: 'var(--info-bg)' } : undefined}>{input(drafts[k] ?? '', (v) => set(k, v), `${ind.text} · ${st.firstName} ${st.lastName}`, !editable)}</td>;
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="xs muted">No hace falta valorar todos los criterios en cada período: los que queden vacíos salen en blanco en el boletín.</p>
        </>
      )}

      {dirty.length > 0 && (
        <button className="btn btn-accent fab" onClick={() => save.mutate()} disabled={save.isPending}>
          <Save size={18} /> {save.isPending ? 'Guardando…' : `Guardar ${dirty.length} cambio${dirty.length > 1 ? 's' : ''}`}
        </button>
      )}
    </div>
  );
}
