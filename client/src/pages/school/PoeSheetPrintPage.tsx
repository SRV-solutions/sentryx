import { useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Printer } from 'lucide-react';
import { apiGet } from '../../lib/api';
import { PoeSheetDocument } from '../../school/poeDocuments';
import { Empty, ErrorBox, Skeleton } from '../../ui';
import type { PoeSheetData } from '../../school/poe';

/** Planilla del POE de una materia lista para imprimir (hoja apaisada). */
export default function PoeSheetPrintPage() {
  const { divisionId, subjectId } = useParams();
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['poe-sheet', Number(divisionId), Number(subjectId)], queryFn: () => apiGet<PoeSheetData>(`/school/poe/sheet?divisionId=${divisionId}&subjectId=${subjectId}`) });
  const hasRows = !!q.data?.entries.length;
  return (
    <div className="stack-lg">
      {/* Solo mientras esta página está abierta: el resto de los documentos se imprime en vertical. */}
      <style>{'@media print { @page { size: A4 landscape; margin: 10mm; } }'}</style>
      <div className="row-between wrap no-print" style={{ gap: 12 }}>
        <button className="row small muted" style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', color: 'inherit' }} onClick={() => (window.history.length > 1 ? navigate(-1) : navigate(`/materias/${divisionId}/${subjectId}/poe`))}>
          <ArrowLeft size={16} /> Volver
        </button>
        <button className="btn btn-accent" onClick={() => window.print()} disabled={!hasRows}><Printer size={18} /> Imprimir o guardar PDF</button>
      </div>
      {hasRows && <p className="small muted no-print" style={{ margin: 0 }}>Sale en hoja A4 apaisada. Las columnas sin fecha quedan en blanco para completar a mano.</p>}
      {q.error && <ErrorBox error={q.error} />}
      {q.isLoading && <Skeleton count={1} h={400} />}
      {q.data && !hasRows && <Empty title="La planilla no tiene estudiantes" text="Agregalos desde la carga del POE de la materia." />}
      {q.data && hasRows && <PoeSheetDocument data={q.data} />}
    </div>
  );
}
