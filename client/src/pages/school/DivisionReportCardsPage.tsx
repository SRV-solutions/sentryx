import { useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Printer } from 'lucide-react';
import { apiGet } from '../../lib/api';
import { ReportCardDocument } from '../../school/reportCard';
import { Empty, ErrorBox, Skeleton } from '../../ui';
import type { ReportCard } from '../../school/types';

/** Los boletines de todo un curso, uno debajo del otro: se imprimen juntos y cada alumno empieza en hoja nueva. */
export default function DivisionReportCardsPage() {
  const divisionId = Number(useParams().divisionId);
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['division-report-cards', divisionId], queryFn: () => apiGet<{ division: { id: number; name: string }; year: { year: number; isCurrent: boolean } | null; items: ReportCard[] }>(`/school/grades/report-cards/division/${divisionId}`) });
  return (
    <div className="stack-lg">
      <div className="row-between wrap no-print" style={{ gap: 12 }}>
        <button className="row small muted" style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', color: 'inherit' }} onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/materias'))}>
          <ArrowLeft size={16} /> Volver
        </button>
        <button className="btn btn-accent" onClick={() => window.print()} disabled={!q.data?.items.length}><Printer size={18} /> Imprimir o guardar PDF</button>
      </div>
      {q.data && (
        <div className="no-print">
          <h1 className="h1" style={{ margin: 0 }}>Boletines de {q.data.division.name}{q.data.year && !q.data.year.isCurrent ? ` · ${q.data.year.year}` : ''}</h1>
          <p className="small muted" style={{ margin: '4px 0 0' }}>{q.data.items.length} boletines, con todos los períodos cargados (también los que todavía no publicaste a las familias). Cada alumno sale en hoja aparte.</p>
        </div>
      )}
      {q.error && <ErrorBox error={q.error} />}
      {!q.data && !q.error && <Skeleton count={2} h={400} />}
      {q.data && !q.data.items.length && <Empty title="El curso no tiene alumnos activos" />}
      <div className="rc-batch">{q.data?.items.map((card) => <ReportCardDocument key={card.student.id} data={card} />)}</div>
    </div>
  );
}
