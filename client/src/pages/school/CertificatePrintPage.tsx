import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Printer, ShieldCheck } from 'lucide-react';
import { apiGet } from '../../lib/api';
import { CertificateDocument, type CertificateView } from '../../school/documents';
import { ErrorBox, Skeleton } from '../../ui';

/** Constancia de alumno regular lista para imprimir o "Guardar como PDF" (como el boletín: sin PDFs en el servidor). */
export default function CertificatePrintPage() {
  const code = useParams().code ?? '';
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['certificate', code], queryFn: () => apiGet<CertificateView>(`/school/certificates/${encodeURIComponent(code)}`) });
  return (
    <div className="stack-lg">
      <div className="row-between wrap no-print" style={{ gap: 12 }}>
        <button className="row small muted" style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', color: 'inherit' }} onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/inicio'))}>
          <ArrowLeft size={16} /> Volver
        </button>
        <div className="row wrap" style={{ gap: 8 }}>
          {q.data && <Link to={q.data.verifyPath} className="btn btn-ghost btn-sm"><ShieldCheck size={16} /> Ver verificación</Link>}
          <button className="btn btn-accent" onClick={() => window.print()} disabled={!q.data}><Printer size={18} /> Imprimir o guardar PDF</button>
        </div>
      </div>
      {q.data && <p className="small muted no-print" style={{ margin: 0 }}>En el diálogo de impresión elegí «Guardar como PDF» para descargarla, o imprimila. Desde el celular: Compartir → Imprimir.</p>}
      {q.error && <ErrorBox error={q.error} />}
      {!q.data && !q.error && <Skeleton count={1} h={600} />}
      {q.data && <CertificateDocument c={q.data} />}
    </div>
  );
}
