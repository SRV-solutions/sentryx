import { FormEvent, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, AlertTriangle, XCircle, Search } from 'lucide-react';
import { apiGet } from '../lib/api';
import { Spinner } from '../ui';

interface Verification {
  valid: boolean;
  code: string;
  issuedAt: string;
  presentedTo: string | null;
  school: { name: string; cue: string | null };
  student: { name: string; dniEnd: string | null };
  level: string;
  division: string;
  year: number;
  stillRegular: boolean;
}

/**
 * Verificación pública de una constancia (sin cuenta): quien la recibe escanea el QR o escribe el código y
 * comprueba que la emitió el colegio. Muestra lo justo para cotejar con el papel.
 */
export default function VerifyCertificatePage() {
  const code = useParams().code ?? '';
  const navigate = useNavigate();
  const [typed, setTyped] = useState('');
  const q = useQuery({ queryKey: ['verify-certificate', code], queryFn: () => apiGet<Verification>(`/public/certificates/${encodeURIComponent(code)}`), enabled: !!code, retry: false });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const clean = typed.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (clean.length === 10) navigate(`/verificar/${clean.slice(0, 5)}-${clean.slice(5)}`);
  };
  const v = q.data;
  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 16, background: 'var(--bg)' }}>
      <div className="card card-pad stack" style={{ width: '100%', maxWidth: 520 }}>
        <div className="row" style={{ gap: 8 }}>
          <img src="https://wearesrv.com/srv-logo-96.webp" alt="" width={28} height={28} />
          <b>Sentryx</b>
          <span className="small muted">· Verificación de constancias</span>
        </div>

        {code && q.isLoading && <Spinner center />}

        {v && (
          <>
            <div className="row" style={{ gap: 10 }}>
              <CheckCircle2 size={34} style={{ color: 'var(--ok)', flexShrink: 0 }} />
              <div>
                <div className="h2">Constancia válida</div>
                <div className="small muted">La emitió {v.school.name}{v.school.cue ? ` (CUE ${v.school.cue})` : ''}.</div>
              </div>
            </div>
            <div className="card list" style={{ overflow: 'hidden' }}>
              {[
                ['Alumno/a', v.student.name],
                ['DNI', v.student.dniEnd ? `termina en ${v.student.dniEnd}` : 'Sin DNI cargado'],
                ['Curso', `${v.division}${v.level ? ` · ${v.level}` : ''}`],
                ['Ciclo lectivo', String(v.year)],
                ['Emitida', new Date(v.issuedAt).toLocaleString('es-AR', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })],
                ...(v.presentedTo ? [['Para presentar ante', v.presentedTo]] : []),
                ['Código', v.code],
              ].map(([k, val]) => (
                <div key={k} className="list-item row-between" style={{ gap: 12 }}>
                  <span className="small muted">{k}</span>
                  <b className="small" style={{ textAlign: 'right' }}>{val}</b>
                </div>
              ))}
            </div>
            {v.stillRegular ? (
              <div className="alert alert-info small"><CheckCircle2 size={18} /><div>Hoy sigue figurando como alumno/a regular.</div></div>
            ) : (
              <div className="alert alert-warn small"><AlertTriangle size={18} /><div>La constancia es auténtica, pero hoy ya no figura como alumno/a regular de ese ciclo (cambió de colegio, egresó o terminó el ciclo).</div></div>
            )}
            <p className="xs muted" style={{ margin: 0 }}>Compará estos datos con los del papel. Si no coinciden, la constancia fue modificada.</p>
          </>
        )}

        {code && q.error && (
          <div className="row" style={{ gap: 10 }}>
            <XCircle size={34} style={{ color: 'var(--danger)', flexShrink: 0 }} />
            <div>
              <div className="h2">No la encontramos</div>
              <div className="small muted">{q.error instanceof Error ? q.error.message : 'No existe una constancia con ese código.'}</div>
            </div>
          </div>
        )}

        <form className="stack" style={{ gap: 8 }} onSubmit={submit}>
          <label className="small muted" htmlFor="code">{code ? 'Verificar otro código' : 'Escribí el código que figura al pie de la constancia'}</label>
          <div className="row" style={{ gap: 8 }}>
            <input id="code" className="input grow" placeholder="XXXXX-XXXXX" maxLength={11} value={typed} onChange={(e) => setTyped(e.target.value.toUpperCase())} style={{ fontFamily: 'ui-monospace, monospace', letterSpacing: '0.08em' }} />
            <button className="btn" disabled={typed.replace(/[^A-Za-z0-9]/g, '').length !== 10}><Search size={16} /> Verificar</button>
          </div>
        </form>
        <Link to="/login" className="xs muted" style={{ textAlign: 'center' }}>Ir a Sentryx</Link>
      </div>
    </div>
  );
}
