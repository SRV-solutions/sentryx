import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { BookMarked, BookOpenCheck, ChevronRight, ClipboardList, Lock, UserCheck } from 'lucide-react';
import { apiGet } from '../../lib/api';
import { useSchool } from '../../school/SchoolContext';
import { Empty, ErrorBox, PageHeader, Skeleton, Tabs, Badge } from '../../ui';
import type { PeriodKind } from '../../school/types';
import { Entity, Action } from '../../school/permissions';
import { AssignmentsByDivision, useAssignableLevels } from '../../school/TeachingAssignments';

interface SubjectCard {
  id: number;
  division: { id: number; name: string };
  level: { id: number; name: string; type: string };
  subject: { id: number; name: string };
  /** El curso tiene valoraciones actitudinales (convivencia, trabajo en el aula). */
  attitudinal?: boolean;
  canWriteAttitudinal?: boolean;
  periods: Array<{ id: number; name: string; kind: PeriodKind; closed: boolean; loaded: number; students: number }>;
}

const KIND_LABEL: Record<PeriodKind, string> = { CONCEPTUAL: 'Conceptual', NUMERIC: 'Numérica', NARRATIVE: 'Informe' };

export default function SubjectsPage() {
  const { session, can } = useSchool();
  const canAll = can(Entity.GRADES, Action.READ);
  const { canAssign } = useAssignableLevels();
  const [view, setView] = useState<'mine' | 'all' | 'assign'>(session?.teaching.length ? 'mine' : 'all');
  const q = useQuery({
    queryKey: ['my-subjects', view],
    queryFn: () => apiGet<SubjectCard[]>(`/school/grades/my-subjects${view === 'all' ? '?all=true' : ''}`),
    enabled: view !== 'assign',
  });
  const tabs = [
    ...(session?.teaching.length ? [{ value: 'mine' as const, label: 'Mis materias' }] : []),
    ...(canAll ? [{ value: 'all' as const, label: session?.teaching.length ? 'Todas (mi alcance)' : 'Todas' }] : []),
    ...(canAssign ? [{ value: 'assign' as const, label: 'Asignar docentes' }] : []),
  ];

  // Agrupado por división para que el docente con muchas materias se ubique rápido.
  const byDivision = (q.data ?? []).reduce<Record<string, SubjectCard[]>>((acc, s) => {
    const k = `${s.level.name} · ${s.division.name}`;
    (acc[k] ??= []).push(s);
    return acc;
  }, {});

  return (
    <div className="stack">
      <PageHeader
        title="Materias"
        subtitle="Cargá notas y seguí el estado académico de tus cursos."
        actions={
          <div className="row wrap" style={{ gap: 6 }}>
            {/* Cierre de año: en Inicial y Primario el OK lo da la docente a cargo; en Secundario, POE y materias pendientes. */}
            {session?.levels?.some((l) => l.type !== 'SECUNDARIO') && <Link to="/promocion" className="btn btn-sm btn-ghost"><UserCheck size={16} /> Cierre de año</Link>}
            {session?.levels?.some((l) => l.type === 'SECUNDARIO') && <Link to="/poe" className="btn btn-sm btn-ghost"><ClipboardList size={16} /> POE: diciembre y febrero</Link>}
            {session?.levels?.some((l) => l.type === 'SECUNDARIO') && <Link to="/pendientes" className="btn btn-sm btn-ghost"><BookMarked size={16} /> Materias pendientes</Link>}
          </div>
        }
      />
      {tabs.length > 1 && <Tabs value={view} onChange={setView} items={tabs} />}
      {view === 'assign' && <AssignmentsByDivision />}
      {view !== 'assign' && q.error && <ErrorBox error={q.error} retry={() => q.refetch()} />}
      {view !== 'assign' && q.isLoading && <Skeleton count={4} h={90} />}
      {view !== 'assign' && q.data && !q.data.length && (
        <Empty
          title={view === 'mine' ? 'No tenés materias asignadas' : 'Todavía no hay materias con docente'}
          text={canAssign ? 'Asignalas en la pestaña "Asignar docentes".' : 'Pedile a la dirección que te asigne materias y divisiones.'}
          icon={<BookOpenCheck size={36} strokeWidth={1.5} />}
        />
      )}

      {view !== 'assign' && Object.entries(byDivision).map(([title, subjects]) => (
        <section key={title} className="stack">
          <div className="row-between wrap">
            <h2 className="h2">{title}</h2>
            <div className="row wrap small" style={{ gap: 14 }}>
              {subjects[0].attitudinal && (canAll || subjects[0].canWriteAttitudinal) && <Link to={`/valoraciones/${subjects[0].division.id}`}>Valoraciones actitudinales →</Link>}
              {canAll && <Link to={`/boletines/curso/${subjects[0].division.id}`}>Boletines del curso →</Link>}
              {canAll && <Link to={`/division/${subjects[0].division.id}`}>Estado académico →</Link>}
            </div>
          </div>
          <div className="grid grid-auto">
            {subjects.map((s) => {
              const current = s.periods.find((p) => !p.closed && p.loaded < p.students) ?? s.periods.find((p) => !p.closed) ?? s.periods[s.periods.length - 1];
              return (
                <Link key={s.id} to={`/materias/${s.division.id}/${s.subject.id}`} className="card card-link card-pad stack" style={{ gap: 10 }}>
                  <div className="row-between">
                    <div className="h3">{s.subject.name}</div>
                    <ChevronRight size={18} className="muted" />
                  </div>
                  <div className="stack" style={{ gap: 8 }}>
                    {s.periods.map((p) => {
                      const pct = p.students ? Math.round((p.loaded / p.students) * 100) : 0;
                      return (
                        <div key={p.id}>
                          <div className="row-between xs">
                            <span style={{ fontWeight: p.id === current?.id ? 800 : 500 }}>
                              {p.name} <span className="muted">· {KIND_LABEL[p.kind]}</span> {p.closed && <Lock size={11} />}
                            </span>
                            <span className="muted">{p.loaded}/{p.students || '—'}</span>
                          </div>
                          <div className="progress" style={{ marginTop: 4 }}><span style={{ width: `${pct}%`, background: pct === 100 ? 'var(--ok)' : undefined }} /></div>
                        </div>
                      );
                    })}
                  </div>
                  {current && !current.closed && current.loaded < current.students && <Badge tone="warn">Faltan {current.students - current.loaded} notas en {current.name}</Badge>}
                </Link>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
