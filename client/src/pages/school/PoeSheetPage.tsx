import { useEffect, useMemo, useState } from 'react';
import type { MouseEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CalendarPlus, Printer, Save, Trash2, UserPlus, Users, X } from 'lucide-react';
import { apiGet, apiSend } from '../../lib/api';
import { Badge, Chips, Empty, ErrorBox, Field, Sheet, Skeleton, useToast } from '../../ui';
import {
  EMPTY_BLOCK, IN_PROGRESS, POE_INSTANCES, attendancePercent, currentInstance, goesTo, instanceLabel, isBlankBlock, isInstance, markLabel, markOptions, parseMark, shortDate, todayIso,
} from '../../school/poe';
import type { PoeBlock, PoeClass, PoeGrade, PoeInstance, PoeSheetData } from '../../school/poe';

interface Row { notRegular: boolean; block: PoeBlock }
interface Draft { classes: PoeClass[]; rows: Record<number, Row> }

const MAX_HOURS = 10;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const byDate = (a: PoeClass, b: PoeClass) => a.date.localeCompare(b.date);
const nextDay = (iso: string) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

/** Carga del POE de una materia: clases con sus horas, asistencia, calificación y condición de cada estudiante. */
export default function PoeSheetPage() {
  const divisionId = Number(useParams().divisionId);
  const subjectId = Number(useParams().subjectId);
  const [params, setParams] = useSearchParams();
  const requested = params.get('mes');
  const instance: PoeInstance = isInstance(requested) ? requested : currentInstance();
  const toast = useToast();
  const qc = useQueryClient();
  const key = ['poe-sheet', divisionId, subjectId];
  const q = useQuery({ queryKey: key, queryFn: () => apiGet<PoeSheetData>(`/school/poe/sheet?divisionId=${divisionId}&subjectId=${subjectId}`) });
  const d = q.data;
  // Quien repite y ya había aprobado la materia aprueba con la nota reducida que configuró el nivel.
  const passingOf = (studentId: number) => d?.passingOverrides?.[studentId] ?? d?.level.settings.passingGrade ?? 0;

  // Depende de lo cargado y no de toda la respuesta: si la consulta se refresca sin cambios, no pisa lo que se está escribiendo.
  const classes = d?.classes;
  const entries = d?.entries;
  const original = useMemo<Draft>(
    () => ({
      classes: classes?.[instance] ?? [],
      rows: Object.fromEntries((entries ?? []).map((e) => [e.studentId, { notRegular: e.notRegular, block: e.blocks[instance] ?? EMPTY_BLOCK }])),
    }),
    [classes, entries, instance]
  );
  const [draft, setDraft] = useState<Draft>(original);
  useEffect(() => setDraft(original), [original]);
  const [picking, setPicking] = useState(false);

  const changed = Object.keys(draft.rows).map(Number).filter((id) => !same(draft.rows[id], original.rows[id]));
  const removed = Object.keys(original.rows).map(Number).filter((id) => !draft.rows[id]);
  const dirty = changed.length > 0 || removed.length > 0 || !same(draft.classes, original.classes);

  const save = useMutation({
    mutationFn: () =>
      apiSend('PUT', '/school/poe/sheet', {
        divisionId,
        subjectId,
        instance,
        classes: draft.classes,
        entries: changed.map((studentId) => ({ studentId, notRegular: draft.rows[studentId].notRegular, ...draft.rows[studentId].block })),
        removed,
      }),
    onSuccess: () => {
      toast('Planilla guardada');
      qc.invalidateQueries({ queryKey: key });
      qc.invalidateQueries({ queryKey: ['poe-courses'] });
      qc.invalidateQueries({ queryKey: ['poe-cards', divisionId] });
    },
    onError: (e: Error) => toast(e.message, true),
  });

  if (q.error) return <ErrorBox error={q.error} />;
  if (!d) return <Skeleton count={6} h={56} />;

  const editable = d.canEdit;
  const inSheet = d.students.filter((s) => draft.rows[s.id]);
  const blocksOf = (studentId: number) => d.entries.find((e) => e.studentId === studentId)?.blocks ?? {};
  const listed = inSheet.filter((s) => goesTo(instance, blocksOf(s.id), passingOf(s.id)));
  const alreadyPassed = inSheet.filter((s) => !listed.includes(s));
  const otherInstance = POE_INSTANCES.find((i) => i.value !== instance)!.value;

  const setRow = (id: number, patch: Partial<Row>) => setDraft((prev) => ({ ...prev, rows: { ...prev.rows, [id]: { ...prev.rows[id], ...patch } } }));
  const setBlock = (id: number, patch: Partial<PoeBlock>) => setRow(id, { block: { ...draft.rows[id].block, ...patch } });
  const setMark = (id: number, classId: string, value: string) => {
    const { [classId]: _previous, ...rest } = draft.rows[id].block.attendance;
    const mark = parseMark(value);
    setBlock(id, { attendance: mark === undefined ? rest : { ...rest, [classId]: mark } });
  };
  const setGrade = (id: number, value: string) => {
    const grade: PoeGrade = value === '' ? null : value === IN_PROGRESS ? IN_PROGRESS : Number(value);
    setBlock(id, { grade, gradedOn: grade === null ? null : (draft.rows[id].block.gradedOn ?? todayIso()) });
  };
  const removeRow = (id: number) =>
    setDraft((prev) => {
      const { [id]: _removed, ...rows } = prev.rows;
      return { ...prev, rows };
    });

  const addClass = () => {
    const last = draft.classes[draft.classes.length - 1];
    const today = todayIso();
    const date = draft.classes.some((c) => c.date === today) ? nextDay(last.date) : today;
    setDraft((prev) => ({ ...prev, classes: [...prev.classes, { id: Date.now().toString(36), date, hours: last?.hours ?? 2 }].sort(byDate) }));
  };
  const setClass = (id: string, patch: Partial<PoeClass>) => {
    if (patch.date && draft.classes.some((c) => c.id !== id && c.date === patch.date)) return toast('Ya hay una clase con esa fecha. Si ese día hubo más horas, sumalas ahí.', true);
    setDraft((prev) => ({ ...prev, classes: prev.classes.map((c) => (c.id === id ? { ...c, ...patch } : c)).sort(byDate) }));
  };
  const removeClass = (c: PoeClass) => {
    const marked = Object.values(draft.rows).some((r) => r.block.attendance[c.id] !== undefined);
    if (marked && !confirm(`La clase del ${shortDate(c.date)} ya tiene asistencia cargada. ¿Quitarla igual?`)) return;
    setDraft((prev) => ({ ...prev, classes: prev.classes.filter((x) => x.id !== c.id) }));
  };
  /** Presente a quienes todavía no tienen marca ese día; después se corrigen las faltas una por una. */
  const allPresent = (classId: string) =>
    setDraft((prev) => {
      const rows = { ...prev.rows };
      listed.forEach((s) => {
        const row = rows[s.id];
        if (row.block.attendance[classId] === undefined) rows[s.id] = { ...row, block: { ...row.block, attendance: { ...row.block.attendance, [classId]: 'P' } } };
      });
      return { ...prev, rows };
    });

  const leave = () => !dirty || confirm('Tenés cambios sin guardar. ¿Salir igual?');
  const guard = (e: MouseEvent) => {
    if (!leave()) e.preventDefault();
  };
  const { numericMin, numericMax } = d.level.settings;
  const numbers = Array.from({ length: Math.floor(numericMax) - Math.ceil(numericMin) + 1 }, (_, i) => Math.ceil(numericMin) + i);

  return (
    <div className="stack" style={{ paddingBottom: dirty ? 80 : 0 }}>
      <Link to="/poe" className="row small muted" onClick={guard}><ArrowLeft size={16} /> POE</Link>
      <div className="row-between wrap" style={{ gap: 12 }}>
        <div>
          <h1 className="h1">{d.subject.name}</h1>
          <p className="muted small">POE · {d.division.name}{d.year ? ` · Ciclo ${d.year}` : ''}{d.teachers.length ? ` · ${d.teachers.join(' / ')}` : ''}</p>
        </div>
        <div className="row wrap" style={{ gap: 8 }}>
          <Link to={`/materias/${divisionId}/${subjectId}/poe/imprimir`} className="btn btn-sm btn-ghost" onClick={guard}><Printer size={16} /> Planilla</Link>
          {d.canPrintCards && <Link to={`/poe/fichas/${divisionId}?mes=${instance}`} className="btn btn-sm btn-ghost" onClick={guard}><Printer size={16} /> Fichas volantes</Link>}
        </div>
      </div>

      <Chips value={instance} onChange={(v) => leave() && setParams({ mes: v }, { replace: true })} items={POE_INSTANCES} />
      {!editable && <div className="alert alert-info small">Vista de solo lectura: no dictás esta materia.</div>}

      <section className="card card-pad stack" style={{ gap: 10 }}>
        <div className="row-between wrap">
          <h2 className="h3">Clases de {instanceLabel(instance).toLowerCase()}</h2>
          {editable && <button className="btn btn-sm btn-ghost" onClick={addClass}><CalendarPlus size={16} /> Agregar clase</button>}
        </div>
        {!draft.classes.length && <p className="small muted" style={{ margin: 0 }}>Agregá cada día de clase con sus horas cátedra de 40 minutos: el porcentaje de asistencia se calcula por hora.</p>}
        {draft.classes.map((c) => (
          <div key={c.id} className="poe-class">
            <input type="date" className="input" value={c.date} disabled={!editable} onChange={(e) => e.target.value && setClass(c.id, { date: e.target.value })} aria-label="Fecha de la clase" />
            <select className="select" value={c.hours} disabled={!editable} onChange={(e) => setClass(c.id, { hours: Number(e.target.value) })} aria-label={`Horas del ${shortDate(c.date)}`}>
              {Array.from({ length: MAX_HOURS }, (_, i) => <option key={i} value={i + 1}>{i + 1} h</option>)}
            </select>
            {editable && <button className="icon-btn" onClick={() => removeClass(c)} aria-label={`Quitar la clase del ${shortDate(c.date)}`}><Trash2 size={18} /></button>}
            {editable && listed.length > 0 && <button className="btn btn-sm btn-ghost" onClick={() => allPresent(c.id)}>Todos presentes</button>}
          </div>
        ))}
      </section>

      <div className="row-between wrap">
        <h2 className="h2">Estudiantes ({listed.length})</h2>
        {editable && listed.length > 0 && <button className="btn btn-sm btn-ghost" onClick={() => setPicking(true)}><UserPlus size={16} /> Agregar estudiantes</button>}
      </div>
      {!listed.length && (
        <Empty
          title={alreadyPassed.length ? 'Todos aprobaron en diciembre' : 'Todavía no hay estudiantes en el POE de esta materia'}
          text={alreadyPassed.length ? undefined : 'Elegí quiénes van: se sugieren los que tienen la última nota desaprobada.'}
          icon={<Users size={36} strokeWidth={1.5} />}
          action={editable ? <button className="btn" onClick={() => setPicking(true)}><UserPlus size={18} /> Elegir estudiantes</button> : undefined}
        />
      )}

      {listed.length > 0 && (
        <div className="card list" style={{ overflow: 'hidden' }}>
          {listed.map((s) => {
            const { notRegular, block } = draft.rows[s.id];
            const name = `${s.lastName}, ${s.firstName}`;
            const percent = attendancePercent(draft.classes, block.attendance);
            const failed = typeof block.grade === 'number' && block.grade < passingOf(s.id);
            return (
              <div key={s.id} className={`poe-student${notRegular ? ' poe-flag' : ''}`}>
                <div className="row-between" style={{ gap: 8 }}>
                  <div className="h3 truncate"><span className="muted">{s.number}.</span> {name}</div>
                  <div className="row" style={{ gap: 6, flexShrink: 0 }}>
                    {percent !== null && <Badge>{percent} %</Badge>}
                    {editable && isBlankBlock(blocksOf(s.id)[otherInstance]) && (
                      <button className="icon-btn" style={{ width: 32, height: 32 }} onClick={() => (isBlankBlock(block) || confirm(`¿Quitar a ${name} de la planilla? Se borra lo cargado.`)) && removeRow(s.id)} aria-label={`Quitar a ${name}`}><X size={18} /></button>
                    )}
                  </div>
                </div>
                <div className="poe-fields">
                  {draft.classes.map((c) => {
                    const value = markLabel(block.attendance[c.id], c.hours);
                    return (
                      <label key={c.id}>
                        <span>{shortDate(c.date)} · {c.hours} h</span>
                        <select className={`select poe-mark-${value === 'P' ? 'ok' : value === 'A' ? 'off' : value ? 'part' : 'none'}`} value={value} disabled={!editable} onChange={(e) => setMark(s.id, c.id, e.target.value)} aria-label={`Asistencia de ${name} el ${shortDate(c.date)}`}>
                          {markOptions(c.hours).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </select>
                      </label>
                    );
                  })}
                  <label>
                    <span>Calificación</span>
                    <select className="select" style={{ fontWeight: 800, color: failed ? 'var(--danger)' : undefined }} value={block.grade ?? ''} disabled={!editable} onChange={(e) => setGrade(s.id, e.target.value)} aria-label={`Calificación de ${name}`}>
                      <option value="">—</option>
                      <option value={IN_PROGRESS}>EP · En proceso</option>
                      {numbers.map((n) => <option key={n} value={n}>{n}</option>)}
                    </select>
                  </label>
                  {block.grade !== null && (
                    <label className="poe-date-field">
                      <span>Fecha</span>
                      <input type="date" className="input" value={block.gradedOn ?? ''} disabled={!editable} onChange={(e) => e.target.value && setBlock(s.id, { gradedOn: e.target.value })} aria-label={`Fecha de la calificación de ${name}`} />
                    </label>
                  )}
                </div>
                <label className="check small" style={{ minHeight: 32 }}>
                  <input type="checkbox" checked={notRegular} disabled={!editable} onChange={(e) => setRow(s.id, { notRegular: e.target.checked })} /> No regular
                </label>
              </div>
            );
          })}
        </div>
      )}
      {listed.length > 0 && alreadyPassed.length > 0 && <p className="small muted">Aprobaron en diciembre: {alreadyPassed.map((s) => `${s.lastName}, ${s.firstName}`).join(' · ')}.</p>}

      {dirty && (
        <button className="btn btn-accent fab" onClick={() => save.mutate()} disabled={save.isPending}>
          <Save size={18} /> {save.isPending ? 'Guardando…' : 'Guardar planilla'}
        </button>
      )}

      <Sheet open={picking} onClose={() => setPicking(false)} title="Agregar estudiantes al POE">
        {picking && (
          <StudentPicker
            students={d.students.filter((s) => !draft.rows[s.id])}
            onAdd={(ids) => {
              setDraft((prev) => ({ ...prev, rows: { ...prev.rows, ...Object.fromEntries(ids.map((id) => [id, { notRegular: false, block: EMPTY_BLOCK }])) } }));
              setPicking(false);
            }}
          />
        )}
      </Sheet>
    </div>
  );
}

/** El resto del curso, con su última nota. Arrancan marcados los que la tienen desaprobada. */
function StudentPicker({ students, onAdd }: { students: PoeSheetData['students']; onAdd: (ids: number[]) => void }) {
  const [chosen, setChosen] = useState(() => new Set(students.filter((s) => s.lastGrade?.atRisk).map((s) => s.id)));
  const toggle = (id: number) =>
    setChosen((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  if (!students.length) return <Empty title="Todo el curso ya está en la planilla" />;
  return (
    <div className="stack">
      <Field label="Vienen marcados los que tienen la última nota desaprobada.">
        <div className="row wrap" style={{ gap: 8 }}>
          <button className="btn btn-sm btn-ghost" onClick={() => setChosen(new Set(students.map((s) => s.id)))}>Marcar todos</button>
          <button className="btn btn-sm btn-ghost" onClick={() => setChosen(new Set())}>Desmarcar todos</button>
        </div>
      </Field>
      <div className="stack" style={{ gap: 2 }}>
        {students.map((s) => (
          <label key={s.id} className="check">
            <input type="checkbox" checked={chosen.has(s.id)} onChange={() => toggle(s.id)} />
            <span className="grow">{s.number}. {s.lastName}, {s.firstName}</span>
            {s.lastGrade && <Badge tone={s.lastGrade.atRisk ? 'danger' : undefined}>{s.lastGrade.period}: {s.lastGrade.value}</Badge>}
          </label>
        ))}
      </div>
      <button className="btn btn-block" disabled={!chosen.size} onClick={() => onAdd([...chosen])}>Agregar {chosen.size}</button>
    </div>
  );
}
