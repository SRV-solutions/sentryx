import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, UserCheck } from 'lucide-react';
import { apiGet, apiSend } from '../../lib/api';
import { Badge, Card, ErrorBox, PageHeader, Skeleton, fmtDate, useToast } from '../../ui';
import { passLabel, repeatLabel, type ProposalOutcome, type ProposalSheet } from '../../school/promotion';

type Draft = Record<number, { outcome: ProposalOutcome | null; note: string }>;

/** OK de promoción de un curso: la docente a cargo marca, alumno por alumno, quién sigue y quién vuelve a cursar. */
export default function PromotionOkCoursePage() {
  const divisionId = Number(useParams().divisionId);
  const qc = useQueryClient();
  const toast = useToast();
  const key = ['promotion-ok', divisionId];
  const q = useQuery({ queryKey: key, queryFn: () => apiGet<ProposalSheet>(`/school/promotions/proposals/${divisionId}`) });
  const d = q.data;

  // Depende de los alumnos y no de toda la respuesta: si se refresca sin cambios, no pisa lo que se está cargando.
  const students = d?.students;
  const original = useMemo<Draft>(() => Object.fromEntries((students ?? []).map((s) => [s.id, { outcome: s.outcome, note: s.note ?? '' }])), [students]);
  const [draft, setDraft] = useState<Draft>(original);
  useEffect(() => setDraft(original), [original]);

  const refresh = () => (qc.invalidateQueries({ queryKey: ['promotion-ok'] }), qc.invalidateQueries({ queryKey: ['promotion-plan'] }));
  const save = useMutation({
    mutationFn: () =>
      apiSend<{ saved: number; changed: number }>('PUT', `/school/promotions/proposals/${divisionId}`, {
        entries: Object.entries(draft).filter(([, v]) => v.outcome).map(([studentId, v]) => ({ studentId: Number(studentId), outcome: v.outcome, note: v.note.trim() || null })),
      }),
    onSuccess: (r) => (refresh(), toast(r.changed ? 'OK de promoción guardado' : 'No había cambios para guardar')),
    onError: (e: Error) => toast(e.message, true),
  });
  const designate = useMutation({
    mutationFn: (teacherId: number | null) => apiSend('PUT', `/school/promotions/proposals/${divisionId}/teacher`, { teacherId }),
    onSuccess: () => (refresh(), toast('Docente a cargo actualizada')),
    onError: (e: Error) => toast(e.message, true),
  });

  if (q.error) return <ErrorBox error={q.error} />;
  if (!d) return <Skeleton count={6} h={56} />;

  const pass = passLabel(d.passOutcome);
  const repeat = repeatLabel(d.level.type);
  const chosen = Object.values(draft).filter((v) => v.outcome).length;
  const repeating = Object.values(draft).filter((v) => v.outcome === 'REPEATS').length;
  const dirty = JSON.stringify(draft) !== JSON.stringify(original);
  const set = (id: number, patch: Partial<Draft[number]>) => setDraft((all) => ({ ...all, [id]: { ...all[id], ...patch } }));
  const last = d.students.filter((s) => s.at).sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))[0];

  return (
    <div className="stack">
      <Link to="/promocion" className="row small muted"><ArrowLeft size={16} /> Cierre de año</Link>
      <PageHeader
        title={`${d.level.name} · ${d.division.name}`}
        subtitle={`OK de promoción${d.year ? ` · ciclo ${d.year}` : ''}. Marcá quién ${pass.toLowerCase()} y quién ${repeat.toLowerCase()}; la conducción lo ve al aplicar la promoción anual.`}
      />

      <Card>
        <div className="row wrap" style={{ gap: 12 }}>
          <UserCheck size={22} className="accent" />
          <div className="grow" style={{ minWidth: 200 }}>
            <div className="h3">{d.teacher ? d.teacher.name : 'Sin docente a cargo'}</div>
            <div className="xs muted">
              {d.teacher
                ? d.teacher.designated ? 'Docente a cargo del curso, designada por la conducción.' : 'Docente a cargo: es quien dicta más áreas en el curso.'
                : 'Hay más de una docente con la misma cantidad de áreas: la conducción tiene que designar a la que está a cargo.'}
            </div>
          </div>
          {d.canDesignate && (
            <select className="select" style={{ maxWidth: 260 }} value={d.teacher?.designated ? d.teacher.id : ''} disabled={designate.isPending} onChange={(e) => designate.mutate(e.target.value ? Number(e.target.value) : null)} aria-label="Docente a cargo">
              <option value="">Automático (la que dicta más áreas)</option>
              {d.candidates.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          )}
        </div>
      </Card>

      {!d.canEdit && <div className="alert alert-info small">Solo lectura: el OK lo carga la docente a cargo del curso o la conducción del nivel.</div>}

      <div className="row-between wrap" style={{ gap: 8 }}>
        <div className="row wrap" style={{ gap: 6 }}>
          <Badge tone={chosen === d.students.length && d.students.length > 0 ? 'ok' : 'warn'}>{chosen} de {d.students.length} con OK</Badge>
          {repeating > 0 && <Badge tone="warn">{repeating} {repeating === 1 ? repeat.toLowerCase() : d.level.type === 'INICIAL' ? 'permanecen' : 'repiten'}</Badge>}
        </div>
        {d.canEdit && chosen < d.students.length && (
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setDraft((all) => Object.fromEntries(Object.entries(all).map(([id, v]) => [id, v.outcome ? v : { ...v, outcome: 'PASSES' as const }])))}>
            Marcar al resto como «{pass}»
          </button>
        )}
      </div>

      {!d.students.length ? (
        <div className="card small muted" style={{ padding: 16 }}>Este curso no tiene alumnos activos.</div>
      ) : (
        <div className="card list" style={{ overflow: 'hidden' }}>
          {d.students.map((s) => {
            const row = draft[s.id] ?? { outcome: null, note: '' };
            return (
              <div key={s.id} className="list-item wrap" style={{ gap: 8, alignItems: 'center' }}>
                <div className="grow" style={{ minWidth: 180 }}>
                  <div className="h3">{s.lastName}, {s.firstName}</div>
                </div>
                <div className="chips">
                  <button type="button" className={`chip ${row.outcome === 'PASSES' ? 'active' : ''}`} disabled={!d.canEdit} onClick={() => set(s.id, { outcome: 'PASSES' })}>{pass}</button>
                  <button type="button" className={`chip ${row.outcome === 'REPEATS' ? 'active' : ''}`} disabled={!d.canEdit} onClick={() => set(s.id, { outcome: 'REPEATS' })}>{repeat}</button>
                </div>
                <input
                  className="input"
                  style={{ flex: '1 1 240px', minWidth: 200 }}
                  maxLength={1000}
                  disabled={!d.canEdit}
                  placeholder={row.outcome === 'REPEATS' ? 'Fundamento para la conducción' : 'Observación (opcional)'}
                  value={row.note}
                  onChange={(e) => set(s.id, { note: e.target.value })}
                  aria-label={`Observación de ${s.firstName} ${s.lastName}`}
                />
              </div>
            );
          })}
        </div>
      )}

      {d.canEdit && d.students.length > 0 && (
        <div className="row wrap" style={{ gap: 10 }}>
          <button className="btn btn-accent" disabled={!dirty || !chosen || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Guardando…' : 'Guardar y dar el OK'}</button>
          {chosen < d.students.length && <span className="xs muted">Faltan {d.students.length - chosen}: podés guardar y completar después.</span>}
        </div>
      )}
      <p className="xs muted">
        {last?.at ? `Última carga: ${last.by ?? ''} · ${fmtDate(last.at)}. ` : ''}
        Se puede corregir hasta que la conducción aplique la promoción. Las familias no ven esta propuesta.
      </p>
    </div>
  );
}
