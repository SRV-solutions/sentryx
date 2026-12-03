import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, BellRing, Download, Lock, Printer } from 'lucide-react';
import { apiGet, apiSend } from '../../lib/api';
import { csvRow, downloadText } from '../../lib/csv';
import { useSchool } from '../../school/SchoolContext';
import { Entity, Action } from '../../school/permissions';
import { Badge, Card, Chips, ErrorBox, Skeleton, fmtDate, useToast } from '../../ui';
import { AttachmentLinks, MODE_LABELS, consentBadge, type ConsentMode, type ConsentStatus } from './ConsentsPage';

interface Detail {
  id: number; title: string; body: string; mode: ConsentMode; dueDate: string | null; closedAt: string | null; createdAt: string; lastRemindedAt: string | null;
  attachments: Array<{ name: string; url: string; deleted?: boolean }>; audienceLabel: string; createdBy: string | null;
  totals: { total: number; accepted: number; declined: number; pending: number };
  byDivision: Array<{ divisionId: number; name: string; total: number; accepted: number; declined: number; pending: number }>;
  responses: Array<{ id: number; studentId: number; firstName: string; lastName: string; division: string; divisionId: number; status: ConsentStatus; respondedAt: string | null; comment: string | null; respondedBy: string | null; relationship: string | null }>;
}

/** Seguimiento de una conformidad: quién respondió, curso por curso, y recordatorio a quienes faltan. */
export default function ConsentDetailPage() {
  const id = Number(useParams().id);
  const { can } = useSchool();
  const qc = useQueryClient();
  const toast = useToast();
  const [status, setStatus] = useState<'ALL' | ConsentStatus>('ALL');
  const [divisionId, setDivisionId] = useState<number | null>(null);
  const q = useQuery({
    queryKey: ['consent', id, status, divisionId],
    queryFn: () => apiGet<Detail>(`/school/consents/${id}?status=${status}${divisionId ? `&divisionId=${divisionId}` : ''}`),
    placeholderData: keepPreviousData,
  });
  const refresh = () => (qc.invalidateQueries({ queryKey: ['consent', id] }), qc.invalidateQueries({ queryKey: ['consents'] }));
  const remind = useMutation({
    mutationFn: () => apiSend<{ students: number; families: number }>('POST', `/school/consents/${id}/remind`),
    onSuccess: (r) => (refresh(), toast(`Recordatorio enviado a ${r.families} familiar${r.families === 1 ? '' : 'es'} de ${r.students} alumno${r.students === 1 ? '' : 's'}`)),
    onError: (e: Error) => toast(e.message, true),
  });
  const close = useMutation({
    mutationFn: () => apiSend('POST', `/school/consents/${id}/close`),
    onSuccess: () => (refresh(), toast('Conformidad cerrada: ya no se aceptan respuestas')),
    onError: (e: Error) => toast(e.message, true),
  });
  if (q.error) return <ErrorBox error={q.error} />;
  if (!q.data) return <Skeleton count={3} h={120} />;
  const d = q.data;
  const canCreate = can(Entity.CONSENTS, Action.CREATE);
  const remindedRecently = !!d.lastRemindedAt && Date.now() - new Date(d.lastRemindedAt).getTime() < 12 * 3_600_000;
  const accepted = d.mode === 'CHOICE' ? 'Autorizaron' : 'Aceptaron';
  const exportCsv = () => {
    const lines = d.responses.map((r) => csvRow([`${r.lastName}, ${r.firstName}`, r.division, r.status === 'ACCEPTED' ? (d.mode === 'CHOICE' ? 'Autorizó' : 'Aceptó') : r.status === 'DECLINED' ? 'No autorizó' : 'Sin responder', r.respondedBy ?? '', r.relationship ?? '', r.respondedAt ? new Date(r.respondedAt).toLocaleString('es-AR') : '', r.comment ?? '']));
    downloadText(`conformidad-${d.id}.csv`, `alumno;curso;respuesta;respondio;vinculo;fecha;comentario\n${lines.join('\n')}`);
  };

  return (
    <div className="stack-lg">
      <Link to="/conformidades" className="row small muted no-print"><ArrowLeft size={16} /> Conformidades</Link>
      <div className="stack" style={{ gap: 6 }}>
        <div className="row wrap" style={{ gap: 8 }}>
          <h1 className="h1" style={{ margin: 0 }}>{d.title}</h1>
          <Badge>{MODE_LABELS[d.mode]}</Badge>
          {d.closedAt && <Badge>Cerrada el {fmtDate(d.closedAt, { day: 'numeric', month: 'short' })}</Badge>}
        </div>
        <div className="small muted">{d.audienceLabel} · pedida por {d.createdBy} el {fmtDate(d.createdAt, { day: 'numeric', month: 'short' })}{d.dueDate && ` · responder hasta el ${fmtDate(d.dueDate, { day: 'numeric', month: 'long' })}`}</div>
      </div>

      <div className="grid grid-2 grid-4">
        <Card><div className="xs muted">{accepted}</div><div style={{ fontSize: 26, fontWeight: 900, color: 'var(--ok)' }}>{d.totals.accepted}</div></Card>
        <Card><div className="xs muted">No autorizaron</div><div style={{ fontSize: 26, fontWeight: 900, color: d.totals.declined ? 'var(--danger)' : undefined }}>{d.totals.declined}</div></Card>
        <Card><div className="xs muted">Faltan</div><div style={{ fontSize: 26, fontWeight: 900, color: d.totals.pending ? 'var(--accent)' : undefined }}>{d.totals.pending}</div></Card>
        <Card><div className="xs muted">Respondieron</div><div style={{ fontSize: 26, fontWeight: 900 }}>{d.totals.total ? Math.round(((d.totals.accepted + d.totals.declined) / d.totals.total) * 100) : 0}%</div><div className="xs muted">de {d.totals.total} alumnos</div></Card>
      </div>

      <div className="row wrap no-print" style={{ gap: 8 }}>
        {canCreate && !d.closedAt && d.totals.pending > 0 && (
          <button className="btn" disabled={remind.isPending || remindedRecently} onClick={() => remind.mutate()} title={remindedRecently ? 'Se puede recordar una vez cada 12 horas' : undefined}>
            <BellRing size={16} /> {remindedRecently ? `Recordado el ${fmtDate(d.lastRemindedAt!, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : `Recordar a los que faltan (${d.totals.pending})`}
          </button>
        )}
        <button className="btn btn-ghost" onClick={exportCsv}><Download size={16} /> Exportar</button>
        <button className="btn btn-ghost" onClick={() => window.print()}><Printer size={16} /> Imprimir</button>
        {canCreate && !d.closedAt && <button className="btn btn-ghost" disabled={close.isPending} onClick={() => window.confirm('¿Cerrar la conformidad? Las familias ya no van a poder responder ni cambiar su respuesta.') && close.mutate()}><Lock size={16} /> Cerrar</button>}
      </div>

      <details className="card card-pad">
        <summary style={{ cursor: 'pointer', fontWeight: 700 }}>Lo que leen las familias</summary>
        <div className="small" style={{ whiteSpace: 'pre-wrap', marginTop: 10 }}>{d.body}</div>
        <div style={{ marginTop: 10 }}><AttachmentLinks list={d.attachments} /></div>
      </details>

      {d.byDivision.length > 1 && (
        <div className="table-wrap card">
          <table className="table">
            <thead><tr><th>Curso</th><th style={{ textAlign: 'right' }}>{accepted}</th><th style={{ textAlign: 'right' }}>No</th><th style={{ textAlign: 'right' }}>Faltan</th><th style={{ width: '30%' }} /></tr></thead>
            <tbody>
              {d.byDivision.map((r) => (
                <tr key={r.divisionId} style={{ cursor: 'pointer' }} onClick={() => setDivisionId(divisionId === r.divisionId ? null : r.divisionId)}>
                  <td><b>{r.name}</b>{divisionId === r.divisionId && <span className="xs muted"> · filtrado</span>}</td>
                  <td style={{ textAlign: 'right' }}>{r.accepted}</td>
                  <td style={{ textAlign: 'right' }}>{r.declined}</td>
                  <td style={{ textAlign: 'right', fontWeight: r.pending ? 700 : undefined }}>{r.pending}</td>
                  <td>
                    <div className="progress" style={{ display: 'flex' }}>
                      <span style={{ width: `${r.total ? (r.accepted / r.total) * 100 : 0}%`, background: 'var(--ok)' }} />
                      <span style={{ width: `${r.total ? (r.declined / r.total) * 100 : 0}%`, background: 'var(--danger)' }} />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="row wrap no-print" style={{ gap: 8 }}>
        <Chips value={status} onChange={setStatus} items={[{ value: 'ALL', label: 'Todos' }, { value: 'PENDING', label: 'Faltan' }, { value: 'ACCEPTED', label: accepted }, ...(d.mode === 'CHOICE' ? [{ value: 'DECLINED' as const, label: 'No autorizaron' }] : [])]} />
        {divisionId && <button className="btn btn-sm btn-ghost" onClick={() => setDivisionId(null)}>Ver todos los cursos</button>}
      </div>
      <div className="table-wrap card">
        <table className="table">
          <thead><tr><th>Alumno</th><th>Curso</th><th>Respuesta</th><th>Quién y cuándo</th></tr></thead>
          <tbody>
            {d.responses.map((r) => (
              <tr key={r.id}>
                <td><b>{r.lastName}, {r.firstName}</b></td>
                <td className="small">{r.division}</td>
                <td>{consentBadge(r.status, d.mode)}{r.comment && <div className="xs muted" style={{ maxWidth: 260 }}>“{r.comment}”</div>}</td>
                <td className="small">{r.respondedBy ? <>{r.respondedBy}{r.relationship ? ` (${r.relationship})` : ''}<div className="xs muted">{r.respondedAt && fmtDate(r.respondedAt, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</div></> : <span className="muted">—</span>}</td>
              </tr>
            ))}
            {!d.responses.length && <tr><td colSpan={4} className="small muted">No hay alumnos con ese filtro.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
