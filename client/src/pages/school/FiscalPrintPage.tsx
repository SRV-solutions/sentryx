import { useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ExternalLink, Printer } from 'lucide-react';
import { apiGet } from '../../lib/api';
import { FiscalDocument, type FiscalDocumentView } from '../../school/fiscal';
import { ErrorBox, Skeleton } from '../../ui';

/**
 * Factura de ARCA lista para imprimir o "Guardar como PDF" (como el boletín: sin PDFs en el servidor).
 * Sirve para la factura del colegio a una familia, para la de Sentryx al colegio y, con `platform`, para la consola.
 */
export default function FiscalPrintPage({ platform }: { platform?: boolean }) {
  const id = Number(useParams().id) || 0;
  const navigate = useNavigate();
  const q = useQuery({
    queryKey: ['fiscal-document', platform ? 'platform' : 'school', id],
    queryFn: () => apiGet<FiscalDocumentView>(platform ? `/platform/fiscal-invoices/${id}` : `/school/fiscal/invoices/${id}`),
    enabled: id > 0,
  });
  return (
    <div className="stack-lg">
      <div className="row-between wrap no-print" style={{ gap: 12 }}>
        <button className="row small muted" style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', color: 'inherit' }} onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/inicio'))}>
          <ArrowLeft size={16} /> Volver
        </button>
        <div className="row wrap" style={{ gap: 8 }}>
          {q.data?.qrUrl && <a className="btn btn-ghost btn-sm" href={q.data.qrUrl} target="_blank" rel="noreferrer"><ExternalLink size={16} /> Constatar en ARCA</a>}
          <button className="btn btn-accent" onClick={() => window.print()} disabled={!q.data}><Printer size={18} /> Imprimir o guardar PDF</button>
        </div>
      </div>
      {q.data && <p className="small muted no-print" style={{ margin: 0 }}>En el diálogo de impresión elegí «Guardar como PDF» para descargarla, o imprimila. Desde el celular: Compartir → Imprimir.</p>}
      {q.error && <ErrorBox error={q.error} />}
      {!q.data && !q.error && <Skeleton count={1} h={600} />}
      {q.data && <FiscalDocument doc={q.data} />}
    </div>
  );
}
