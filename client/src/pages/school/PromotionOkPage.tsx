import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ChevronRight, UserCheck } from 'lucide-react';
import { apiGet } from '../../lib/api';
import { Badge, Empty, ErrorBox, PageHeader, Skeleton } from '../../ui';
import { useSchool } from '../../school/SchoolContext';
import { Entity, Action } from '../../school/permissions';
import type { ProposalCourse } from '../../school/promotion';

interface Courses { year: number | null; courses: ProposalCourse[] }

/**
 * Cierre de año en Inicial y Primario: los cursos donde la docente a cargo da el OK de promoción.
 * La conducción ve todos los de su nivel y cuánto falta en cada uno.
 */
export default function PromotionOkPage() {
  const { can } = useSchool();
  const q = useQuery({ queryKey: ['promotion-ok'], queryFn: () => apiGet<Courses>('/school/promotions/proposals') });
  const d = q.data;
  const mine = d?.courses.filter((c) => c.isMine) ?? [];
  const others = d?.courses.filter((c) => !c.isMine) ?? [];

  const list = (courses: ProposalCourse[]) => (
    <div className="card list" style={{ overflow: 'hidden' }}>
      {courses.map((c) => (
        <Link key={c.division.id} to={`/promocion/${c.division.id}`} className="list-item">
          <div className="grow">
            <div className="h3">{c.level} · {c.division.name}</div>
            <div className="xs muted">{c.teacher ? `Docente a cargo: ${c.teacher.name}` : 'Sin docente a cargo: la designa la conducción'}</div>
          </div>
          {c.repeats > 0 && <Badge tone="warn">{c.repeats} {c.repeats === 1 ? 'repite' : 'repiten'}</Badge>}
          {!c.students ? <span className="xs muted">Sin alumnos</span> : <Badge tone={c.proposed === c.students ? 'ok' : 'warn'}>{c.proposed === c.students ? 'OK completo' : `${c.proposed} de ${c.students} con OK`}</Badge>}
          <ChevronRight size={18} className="muted" />
        </Link>
      ))}
    </div>
  );

  return (
    <div className="stack">
      <Link to="/materias" className="row small muted"><ArrowLeft size={16} /> Materias</Link>
      <PageHeader
        title={`Cierre de año${d?.year ? ` ${d.year}` : ''}: OK de promoción`}
        subtitle="En Inicial y Primario, la docente a cargo de cada curso indica alumno por alumno quién sigue y quién vuelve a cursar. Con ese OK, la conducción aplica la promoción anual."
        actions={can(Entity.SCHOOL, Action.UPDATE) ? <Link to="/admin?tab=ciclo" className="btn btn-sm btn-ghost">Promoción anual</Link> : undefined}
      />
      {q.error && <ErrorBox error={q.error} retry={() => q.refetch()} />}
      {q.isLoading && <Skeleton count={3} h={70} />}
      {d && !d.courses.length && (
        <Empty
          title="No tenés cursos de Inicial o Primario a cargo"
          text="El OK de promoción lo da la docente a cargo de cada sala o grado. En Secundario la promoción sale de las notas finales, el POE y la regla que configuró la conducción."
          icon={<UserCheck size={36} strokeWidth={1.5} />}
        />
      )}
      {mine.length > 0 && (
        <section className="stack">
          <h2 className="h2">Tus cursos</h2>
          {list(mine)}
        </section>
      )}
      {others.length > 0 && (
        <section className="stack">
          {mine.length > 0 && <h2 className="h2">Otros cursos</h2>}
          {list(others)}
        </section>
      )}
      {d && d.courses.length > 0 && <p className="xs muted">Las familias no ven esta propuesta: es interna del colegio hasta que la conducción aplica la promoción.</p>}
    </div>
  );
}
