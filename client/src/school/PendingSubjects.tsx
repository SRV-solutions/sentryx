/**
 * Materias pendientes (promoción acompañada): lista con docente asignado, instancias y nota.
 * Se usa en la página «Materias pendientes» (todas las del alcance) y en la ficha del alumno (las suyas).
 * Es interno del colegio: las familias no lo ven.
 */
import { FormEvent, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookMarked, ChevronRight, Plus, Trash2 } from 'lucide-react';
import { apiGet, apiSend } from '../lib/api';
import { Badge, Chips, Empty, ErrorBox, Field, Sheet, Skeleton, fmtDate, useToast } from '../ui';
import { PENDING_IN_PROGRESS, newInstanceId, type PendingItem, type PendingList, type PendingOptions, type PendingStatus } from './promotion';

type Filter = PendingStatus | 'ALL';
interface DraftInstance { id: string; date: string; label: string; grade: string; note: string }

const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
const subjectLine = (i: PendingItem) => `${i.subject.name}${i.subject.gradeYear ? ` de ${i.subject.gradeYear}º` : ''}${i.originYear ? ` · ciclo ${i.originYear}` : ''}`;

/** "7", "7,5", "EP" o vacío. Devuelve undefined si no se entiende. */
const parseGrade = (text: string): number | typeof PENDING_IN_PROGRESS | null | undefined => {
  const t = text.trim().toUpperCase();
  if (!t) return null;
  if (t === PENDING_IN_PROGRESS) return PENDING_IN_PROGRESS;
  const n = Number(t.replace(',', '.'));
  return Number.isFinite(n) ? n : undefined;
};

export const PendingPanel = ({ studentId, showStudent = true }: { studentId?: number; showStudent?: boolean }) => {
  const [filter, setFilter] = useState<Filter>(studentId ? 'ALL' : 'PENDING');
  const [openId, setOpenId] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const key = ['pending-subjects', studentId ?? 'all'];
  const q = useQuery({ queryKey: key, queryFn: () => apiGet<PendingList>(`/school/pending-subjects${studentId ? `?studentId=${studentId}` : ''}`) });
  const d = q.data;
  if (q.error) return <ErrorBox error={q.error} retry={() => q.refetch()} />;
  if (!d) return <Skeleton count={3} h={70} />;

  const items = d.items.filter((i) => filter === 'ALL' || i.status === filter);
  const open = d.items.find((i) => i.id === openId) ?? null;
  const counts = { PENDING: d.items.filter((i) => i.status === 'PENDING').length, APPROVED: d.items.filter((i) => i.status === 'APPROVED').length };
  const unassigned = d.items.filter((i) => i.status === 'PENDING' && !i.teacher).length;

  return (
    <div className="stack">
      <div className="row-between wrap" style={{ gap: 8 }}>
        {d.items.length > 0 ? (
          <Chips
            value={filter}
            onChange={setFilter}
            items={[
              { value: 'PENDING' as Filter, label: `Pendientes (${counts.PENDING})` },
              { value: 'APPROVED' as Filter, label: `Aprobadas (${counts.APPROVED})` },
              { value: 'ALL' as Filter, label: 'Todas' },
            ]}
          />
        ) : <span />}
        {studentId && d.canManage && <button className="btn btn-sm" onClick={() => setAdding(true)}><Plus size={16} /> Agregar materia pendiente</button>}
      </div>
      {d.canManage && unassigned > 0 && <div className="alert alert-warn small">{unassigned} {unassigned === 1 ? 'materia pendiente no tiene' : 'materias pendientes no tienen'} docente asignado: tocá cada una para asignarlo.</div>}

      {!d.items.length ? (
        <Empty
          title={studentId ? 'No tiene materias pendientes' : 'No hay materias pendientes'}
          text={studentId ? 'Acá aparecen las materias que adeuda de años anteriores, con el docente que lo acompaña y cada instancia en que rinde.' : 'Se cargan solas al aplicar la promoción anual (quienes pasan adeudando materias) o a mano desde la ficha de cada estudiante.'}
          icon={<BookMarked size={36} strokeWidth={1.5} />}
        />
      ) : !items.length ? (
        <div className="card small muted" style={{ padding: 16 }}>No hay materias en este filtro.</div>
      ) : (
        <div className="card list" style={{ overflow: 'hidden' }}>
          {items.map((i) => (
            <button key={i.id} type="button" className="list-item" style={{ textAlign: 'left', width: '100%', background: 'none', border: 0, borderBottom: '1px solid var(--border)', cursor: 'pointer', color: 'inherit', font: 'inherit' }} onClick={() => setOpenId(i.id)}>
              <div className="grow">
                {showStudent && <div className="h3">{i.student.lastName}, {i.student.firstName} <span className="xs muted">· {i.course ?? (i.student.active ? 'sin curso en este ciclo' : 'egresado/a o de baja')}</span></div>}
                <div className={showStudent ? 'small' : 'h3'}>{subjectLine(i)}</div>
                <div className="xs muted">
                  {i.teacher ? `Docente: ${i.teacher.name}` : 'Sin docente asignado'} · {i.instances.length ? `${i.instances.length} ${i.instances.length === 1 ? 'instancia' : 'instancias'}` : 'sin instancias'}
                </div>
              </div>
              {i.status === 'APPROVED' ? <Badge tone="ok">Aprobada{i.finalGrade !== null ? ` · ${i.finalGrade}` : ''}</Badge> : <Badge tone="warn">Pendiente</Badge>}
              <ChevronRight size={18} className="muted" />
            </button>
          ))}
        </div>
      )}

      {open && <PendingSheet item={open} levels={d.levels} onClose={() => setOpenId(null)} />}
      {adding && studentId && <AddPendingSheet studentId={studentId} onClose={() => setAdding(false)} />}
    </div>
  );
};

/** Una materia pendiente: docente asignado (conducción) e instancias con su nota (docente asignado o conducción). */
const PendingSheet = ({ item, levels, onClose }: { item: PendingItem; levels: PendingList['levels']; onClose: () => void }) => {
  const qc = useQueryClient();
  const toast = useToast();
  const level = levels.find((l) => l.id === item.subject.levelId);
  const [teacherId, setTeacherId] = useState<number | ''>(item.teacher?.id ?? '');
  const [notes, setNotes] = useState(item.notes ?? '');
  const [rows, setRows] = useState<DraftInstance[]>(item.instances.map((i) => ({ id: i.id, date: i.date, label: i.label, grade: i.grade === null ? '' : String(i.grade), note: i.note ?? '' })));
  const teachers = useQuery({ queryKey: ['pending-teachers'], queryFn: () => apiGet<Array<{ id: number; name: string }>>('/school/pending-subjects/teachers'), enabled: item.canManage });
  const refresh = () => qc.invalidateQueries({ queryKey: ['pending-subjects'] });

  const badGrade = rows.some((r) => parseGrade(r.grade) === undefined);
  const badRow = rows.some((r) => !r.date || !r.label.trim());
  const save = useMutation({
    mutationFn: () =>
      apiSend<{ status: PendingStatus }>('PATCH', `/school/pending-subjects/${item.id}`, {
        ...(item.canManage ? { teacherId: teacherId === '' ? null : teacherId, notes: notes.trim() || null } : {}),
        ...(item.canRecord ? { instances: rows.map((r) => ({ id: r.id, date: r.date, label: r.label.trim(), grade: parseGrade(r.grade) ?? null, note: r.note.trim() || null })) } : {}),
      }),
    onSuccess: (r) => (refresh(), toast(r.status === 'APPROVED' ? 'Guardado: la materia quedó aprobada' : 'Guardado'), onClose()),
    onError: (e: Error) => toast(e.message, true),
  });
  const remove = useMutation({
    mutationFn: () => apiSend('DELETE', `/school/pending-subjects/${item.id}`),
    onSuccess: () => (refresh(), toast('Materia pendiente quitada'), onClose()),
    onError: (e: Error) => toast(e.message, true),
  });
  const setRow = (id: string, patch: Partial<DraftInstance>) => setRows((all) => all.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  return (
    <Sheet open onClose={onClose} title={subjectLine(item)} size="lg">
      <form className="stack" onSubmit={(e: FormEvent) => (e.preventDefault(), save.mutate())}>
        <div className="small">
          <Link to={`/alumnos/${item.student.id}?tab=pendientes`}><b>{item.student.lastName}, {item.student.firstName}</b></Link>
          <span className="muted"> · {item.course ?? (item.student.active ? 'sin curso en este ciclo' : 'egresado/a o de baja')}</span>
          {' '}{item.status === 'APPROVED' ? <Badge tone="ok">Aprobada{item.finalGrade !== null ? ` con ${item.finalGrade}` : ''}{item.resolvedOn ? ` · ${fmtDate(item.resolvedOn)}` : ''}</Badge> : <Badge tone="warn">Pendiente</Badge>}
        </div>

        {item.canManage ? (
          <Field label="Docente que acompaña y evalúa" hint="Es quien puede cargar las instancias y la nota. Sin docente, solo las carga la conducción.">
            <select className="select" value={teacherId} onChange={(e) => setTeacherId(e.target.value ? Number(e.target.value) : '')}>
              <option value="">Sin asignar</option>
              {/* Si todavía no cargó la lista, se conserva el que ya estaba. */}
              {item.teacher && !teachers.data?.some((t) => t.id === item.teacher!.id) && <option value={item.teacher.id}>{item.teacher.name}</option>}
              {teachers.data?.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </Field>
        ) : (
          <div className="small muted">Docente: {item.teacher?.name ?? 'sin asignar'}</div>
        )}

        <section className="stack" style={{ gap: 8 }}>
          <div className="row-between">
            <h3 className="h3">Instancias</h3>
            {item.canRecord && <button type="button" className="btn btn-sm btn-ghost" onClick={() => setRows((all) => [...all, { id: newInstanceId(), date: today(), label: '', grade: '', note: '' }])}><Plus size={16} /> Agregar instancia</button>}
          </div>
          <p className="xs muted" style={{ margin: 0 }}>
            Cada vez que rinde o entrega algo: fecha, qué fue y la nota{level ? ` (${level.numericMin} a ${level.numericMax}, o ${PENDING_IN_PROGRESS} si sigue en proceso; aprueba con ${level.passingGrade})` : ''}. Con una nota de aprobación, la materia pasa sola a «Aprobada».
          </p>
          {!rows.length && <div className="small muted">Todavía no hay instancias cargadas.</div>}
          {rows.map((r) => (
            <div key={r.id} className="card stack" style={{ padding: 10, gap: 8 }}>
              <div className="row wrap" style={{ gap: 8 }}>
                <input className="input" type="date" style={{ width: 160 }} required disabled={!item.canRecord} value={r.date} onChange={(e) => setRow(r.id, { date: e.target.value })} aria-label="Fecha" />
                <input className="input grow" style={{ minWidth: 180 }} required maxLength={80} disabled={!item.canRecord} placeholder="Qué fue (ej: Mesa de julio, TP integrador)" value={r.label} onChange={(e) => setRow(r.id, { label: e.target.value })} aria-label="Instancia" />
                <input className="input" style={{ width: 90, color: parseGrade(r.grade) === undefined ? 'var(--danger)' : undefined }} disabled={!item.canRecord} placeholder={`Nota o ${PENDING_IN_PROGRESS}`} value={r.grade} onChange={(e) => setRow(r.id, { grade: e.target.value })} aria-label="Nota" />
                {item.canRecord && <button type="button" className="btn btn-sm btn-ghost" title="Quitar instancia" aria-label="Quitar instancia" onClick={() => setRows((all) => all.filter((x) => x.id !== r.id))}><Trash2 size={16} /></button>}
              </div>
              <input className="input" maxLength={500} disabled={!item.canRecord} placeholder="Comentario (opcional)" value={r.note} onChange={(e) => setRow(r.id, { note: e.target.value })} aria-label="Comentario" />
            </div>
          ))}
          {badGrade && <span className="xs" style={{ color: 'var(--danger)' }}>Hay una nota que no se entiende: usá un número o {PENDING_IN_PROGRESS}.</span>}
        </section>

        {item.canManage && (
          <Field label="Observaciones internas">
            <textarea className="input" rows={2} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        )}
        {!item.canManage && item.notes && <div className="small muted">Observaciones: {item.notes}</div>}

        {(item.canManage || item.canRecord) && <button className="btn btn-accent btn-block" disabled={save.isPending || badGrade || badRow}>{save.isPending ? 'Guardando…' : 'Guardar'}</button>}
        {item.canManage && !item.instances.length && (
          <button type="button" className="btn btn-ghost btn-block" disabled={remove.isPending} onClick={() => window.confirm(`¿Quitar "${item.subject.name}" de las pendientes de ${item.student.firstName}? Usalo solo si se cargó por error.`) && remove.mutate()}>Quitar (se cargó por error)</button>
        )}
        <p className="xs muted" style={{ margin: 0 }}>Queda en el legajo del estudiante. Las familias no lo ven desde Sentryx.</p>
      </form>
    </Sheet>
  );
};

/** Agregar una pendiente a mano: una previa anterior a Sentryx, de otro colegio o que faltó cargar. */
const AddPendingSheet = ({ studentId, onClose }: { studentId: number; onClose: () => void }) => {
  const qc = useQueryClient();
  const toast = useToast();
  const options = useQuery({ queryKey: ['pending-options', studentId], queryFn: () => apiGet<PendingOptions>(`/school/pending-subjects/options?studentId=${studentId}`) });
  const [yearId, setYearId] = useState<number | ''>('');
  const [subjectId, setSubjectId] = useState<number | ''>('');
  const years = options.data?.years ?? [];
  const year = years.find((y) => y.yearId === (yearId === '' ? years[0]?.yearId : yearId));
  const create = useMutation({
    mutationFn: () => apiSend('POST', '/school/pending-subjects', { studentId, subjectId, originYearId: year!.yearId }),
    onSuccess: () => (qc.invalidateQueries({ queryKey: ['pending-subjects'] }), toast('Materia pendiente agregada: asignale un docente'), onClose()),
    onError: (e: Error) => toast(e.message, true),
  });
  return (
    <Sheet open onClose={onClose} title="Agregar materia pendiente">
      {options.error ? <ErrorBox error={options.error} /> : !options.data ? <Skeleton count={2} h={56} /> : !years.length ? (
        <p className="small muted">Este estudiante no tiene cursos de un nivel a tu cargo.</p>
      ) : (
        <form className="stack" onSubmit={(e: FormEvent) => (e.preventDefault(), subjectId !== '' && create.mutate())}>
          <Field label="Ciclo en el que la cursó">
            <select className="select" value={year?.yearId ?? ''} onChange={(e) => (setYearId(Number(e.target.value)), setSubjectId(''))}>
              {years.map((y) => <option key={y.yearId} value={y.yearId}>{y.year} · {y.course}</option>)}
            </select>
          </Field>
          <Field label="Materia">
            <select className="select" required value={subjectId} onChange={(e) => setSubjectId(e.target.value ? Number(e.target.value) : '')}>
              <option value="">Elegí la materia…</option>
              {year?.subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </Field>
          <button className="btn btn-accent btn-block" disabled={subjectId === '' || create.isPending}>{create.isPending ? 'Agregando…' : 'Agregar'}</button>
          <p className="xs muted" style={{ margin: 0 }}>Al aplicar la promoción anual, las materias que adeudan quienes pasan de año se cargan solas.</p>
        </form>
      )}
    </Sheet>
  );
};
