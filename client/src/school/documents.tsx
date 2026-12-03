/**
 * Constancia de alumno regular (espejo de api/src/controllers/documents.controller.ts): el documento imprimible
 * y la hoja para generarla desde la ficha del alumno.
 */
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { apiSend } from '../lib/api';
import { Chips, Field, Sheet, useToast } from '../ui';

export interface CertificateView {
  code: string;
  issuedAt: string;
  presentedTo: string | null;
  issuedAs: 'FAMILIA' | 'ESTUDIANTE' | 'PERSONAL';
  school: { name: string; cue: string | null; address: string | null; logoUrl: string | null };
  student: { firstName: string; lastName: string; dni: string | null };
  level: string;
  division: string;
  year: number;
  city: string | null;
  signer: { name: string | null; role: string | null };
  verifyPath: string;
}

const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
/** "a los 26 días del mes de noviembre de 2026" / "al primer día del mes de diciembre de 2026". */
const dateInWords = (iso: string) => {
  const d = new Date(iso);
  const day = d.getDate();
  return `${day === 1 ? 'al primer día' : `a los ${day} días`} del mes de ${MONTHS[d.getMonth()]} de ${d.getFullYear()}`;
};
export const dniLabel = (dni: string) => (/^\d{7,8}$/.test(dni) ? dni.replace(/\B(?=(\d{3})+(?!\d))/g, '.') : dni);

/** La hoja de la constancia (se ve igual en pantalla y al imprimir o guardar como PDF). */
export const CertificateDocument = ({ c }: { c: CertificateView }) => {
  const [qr, setQr] = useState<string | null>(null);
  const verifyUrl = `${window.location.origin}${c.verifyPath}`;
  useEffect(() => {
    import('qrcode').then((QR) => QR.toDataURL(verifyUrl, { width: 220, margin: 1, color: { dark: '#000000', light: '#ffffff' } })).then(setQr).catch(() => setQr(null));
  }, [verifyUrl]);
  return (
    <article className="doc-paper">
      <header style={{ display: 'flex', alignItems: 'center', gap: 16, borderBottom: '2px solid #111', paddingBottom: 14 }}>
        {c.school.logoUrl && <img src={c.school.logoUrl} alt="" width={64} height={64} style={{ objectFit: 'contain' }} />}
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 20, fontWeight: 900, lineHeight: 1.25 }}>{c.school.name}</div>
          <div className="doc-muted" style={{ fontSize: 13 }}>
            {[c.school.cue && `CUE ${c.school.cue}`, c.school.address].filter(Boolean).join(' · ')}
          </div>
        </div>
      </header>

      <h1>CONSTANCIA DE ALUMNO REGULAR</h1>

      <p>
        Se deja constancia de que <b>{c.student.lastName.toUpperCase()}, {c.student.firstName}</b>
        {c.student.dni && <>, DNI N° <b>{dniLabel(c.student.dni)}</b></>}, es alumno/a regular de <b>{c.division}</b>
        {c.level && <> del nivel <b>{c.level}</b></>} de esta institución en el ciclo lectivo <b>{c.year}</b>.
      </p>
      <p>
        A pedido del interesado/a y para ser presentada ante <b>{c.presentedTo || 'quien corresponda'}</b>, se extiende la presente
        {c.city ? ` en ${c.city},` : ''} {dateInWords(c.issuedAt)}.
      </p>

      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 72 }}>
        <div style={{ width: 260, textAlign: 'center', borderTop: '1px solid #111', paddingTop: 6, fontSize: 13, lineHeight: 1.4 }}>
          {c.signer.name ? <b>{c.signer.name}</b> : <span className="doc-muted">Firma y sello</span>}
          {c.signer.role && <div>{c.signer.role}</div>}
        </div>
      </div>

      <footer style={{ display: 'flex', gap: 16, alignItems: 'center', marginTop: 56, paddingTop: 14, borderTop: '1px solid #ccc', fontSize: 12, lineHeight: 1.5 }}>
        {qr && <img src={qr} alt="QR para verificar la constancia" width={96} height={96} />}
        <div className="doc-muted">
          <b style={{ color: '#111' }}>Documento verificable.</b> Escaneá el QR o entrá a <b style={{ color: '#111', wordBreak: 'break-all' }}>{verifyUrl.replace(/^https?:\/\//, '')}</b> para comprobar que es auténtica.
          <br />
          Código <b style={{ color: '#111', fontFamily: 'ui-monospace, monospace' }}>{c.code}</b> · Emitida el {new Date(c.issuedAt).toLocaleString('es-AR', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' })} desde Sentryx.
        </div>
      </footer>
    </article>
  );
};

const PRESENT_TO = ['ANSES', 'Obra social', 'Club', 'Transporte escolar'];

/** Generar una constancia nueva: pide ante quién se presenta (opcional) y abre la hoja para imprimir. */
export const CertificateSheet = ({ studentId, studentName, onClose }: { studentId: number; studentName: string; onClose: () => void }) => {
  const navigate = useNavigate();
  const toast = useToast();
  const [presentedTo, setPresentedTo] = useState('');
  const create = useMutation({
    mutationFn: () => apiSend<CertificateView>('POST', '/school/certificates', { studentId, presentedTo: presentedTo.trim() || null }),
    onSuccess: (c) => navigate(`/constancia/${c.code}`),
    onError: (e: Error) => toast(e.message, true),
  });
  return (
    <Sheet open onClose={onClose} title="Constancia de alumno regular">
      <form className="stack" onSubmit={(e) => (e.preventDefault(), create.mutate())}>
        <p className="small" style={{ margin: 0 }}>
          Constancia de que <b>{studentName}</b> es alumno/a regular este ciclo. Lleva un código y un QR: quien la recibe puede comprobar que es auténtica.
        </p>
        <Field label="¿Ante quién la vas a presentar? (opcional)" hint="Si lo dejás vacío dice «ante quien corresponda».">
          <input className="input" maxLength={120} value={presentedTo} onChange={(e) => setPresentedTo(e.target.value)} placeholder="Ej: ANSES" />
        </Field>
        <Chips value={PRESENT_TO.includes(presentedTo) ? presentedTo : ''} onChange={setPresentedTo} items={PRESENT_TO.map((p) => ({ value: p, label: p }))} />
        <button className="btn btn-accent btn-block" disabled={create.isPending}>{create.isPending ? 'Generando…' : 'Generar constancia'}</button>
      </form>
    </Sheet>
  );
};
