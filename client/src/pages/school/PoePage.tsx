import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ChevronRight, ClipboardList, Printer } from 'lucide-react';
import { apiGet } from '../../lib/api';
import { Badge, Chips, Empty, ErrorBox, PageHeader, Skeleton } from '../../ui';

interface Courses {
  years: Array<{ id: number; year: number }>;
  yearId: number | null;
  courses: Array<{
    division: { id: number; name: string };
    level: string;
    /** Puede imprimir las fichas: reúnen las notas de todas las materias. */
    canPrint: boolean;
    subjects: Array<{ id: number; name: string; students: number; approved: number }>;
  }>;
}

/** Entrada al POE: los cursos de Secundario con sus materias. En febrero se elige el ciclo anterior. */
export default function PoePage() {
  const [yearId, setYearId] = useState<number | null>(null);
  const q = useQuery({ queryKey: ['poe-courses', yearId], queryFn: () => apiGet<Courses>(`/school/poe/courses${yearId ? `?yearId=${yearId}` : ''}`) });
  const d = q.data;
  return (
    <div className="stack">
      <Link to="/materias" className="row small muted"><ArrowLeft size={16} /> Materias</Link>
      <PageHeader title="POE: diciembre y febrero" subtitle="Período de Orientación y Evaluación a estudiantes. Cada docente carga su planilla; las fichas volantes se imprimen por curso." />
      {d && d.years.length > 1 && <Chips value={d.yearId!} onChange={setYearId} items={d.years.map((y) => ({ value: y.id, label: `Ciclo ${y.year}` }))} />}
      {q.error && <ErrorBox error={q.error} retry={() => q.refetch()} />}
      {q.isLoading && <Skeleton count={3} h={90} />}
      {d && !d.courses.length && <Empty title="No hay materias de Secundario con docente en este ciclo" text="Se asignan en Materias → Asignar docentes." icon={<ClipboardList size={36} strokeWidth={1.5} />} />}
      {d?.courses.map((c) => (
        <section key={c.division.id} className="stack">
          <div className="row-between wrap">
            <h2 className="h2">{c.level} · {c.division.name}</h2>
            {c.canPrint && <Link to={`/poe/fichas/${c.division.id}`} className="btn btn-sm btn-ghost"><Printer size={16} /> Fichas volantes</Link>}
          </div>
          <div className="card list" style={{ overflow: 'hidden' }}>
            {c.subjects.map((s) => (
              <Link key={s.id} to={`/materias/${c.division.id}/${s.id}/poe`} className="list-item">
                <div className="grow h3">{s.name}</div>
                {s.students ? <Badge tone={s.approved === s.students ? 'ok' : 'warn'}>{s.approved} de {s.students} aprobaron</Badge> : <span className="xs muted">Sin estudiantes</span>}
                <ChevronRight size={18} className="muted" />
              </Link>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
