import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { PageHeader } from '../../ui';
import { PendingPanel } from '../../school/PendingSubjects';

/** Materias pendientes de todo el alcance: la conducción asigna docentes; cada docente ve y carga las suyas. */
export default function PendingSubjectsPage() {
  return (
    <div className="stack">
      <Link to="/materias" className="row small muted"><ArrowLeft size={16} /> Materias</Link>
      <PageHeader
        title="Materias pendientes"
        subtitle="Estudiantes que pasaron de año (o egresaron) adeudando materias: quién los acompaña, cada instancia en que rinden y cuándo aprueban."
      />
      <PendingPanel />
    </div>
  );
}
