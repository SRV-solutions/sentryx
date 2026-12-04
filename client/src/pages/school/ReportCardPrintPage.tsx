import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Printer } from 'lucide-react';
import { apiGet } from '../../lib/api';
import { ReportCardDocument } from '../../school/reportCard';
import { ErrorBox, Skeleton } from '../../ui';
import type { ReportCard } from '../../school/types';

/** Boletín de un alumno listo para imprimir o "Guardar como PDF" desde el navegador, con el diseño del colegio. */
export default function ReportCardPrintPage() {
  const id = Number(useParams().id);
  const navigate = useNavigate();
  // ?ciclo= imprime el boletín de un ciclo anterior.
  const yearId = Number(useSearchParams()[0].get('ciclo')) || null;
  const q = useQuery({ queryKey: ['report-card', id, yearId], queryFn: () => apiGet<ReportCard>(`/school/grades/report-card/${id}${yearId ? `?yearId=${yearId}` : ''}`) });
  return (
    <div className="stack-lg">
      <div className="row-between wrap no-print" style={{ gap: 12 }}>
        <button className="row small muted" style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', color: 'inherit' }} onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/inicio'))}>
          <ArrowLeft size={16} /> Volver
        </button>
        <button className="btn btn-accent" onClick={() => window.print()} disabled={!q.data}><Printer size={18} /> Imprimir o guardar PDF</button>
      </div>
      {q.data && <p className="small muted no-print" style={{ margin: 0 }}>En el diálogo de impresión elegí «Guardar como PDF» para descargarlo. Desde el celular: Compartir → Imprimir.</p>}
      {q.error && <ErrorBox error={q.error} />}
      {!q.data && !q.error && <Skeleton count={1} h={600} />}
      {q.data && <ReportCardDocument data={q.data} />}
    </div>
  );
}
