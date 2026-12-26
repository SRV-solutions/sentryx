import { FormEvent, useEffect, useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, Download, FileText, HandCoins, Search, Users, X } from 'lucide-react';
import { apiGet, apiSend } from '../../lib/api';
import { downloadText, csvRow } from '../../lib/csv';
import { useSchool } from '../../school/SchoolContext';
import { Entity, Action } from '../../school/permissions';
import { Badge, Card, Chips, Empty, ErrorBox, Field, PageHeader, Sheet, Skeleton, Tabs, fmtDate, useToast } from '../../ui';
import type { Structure } from '../../school/types';
import {
  ChargeBadge, FEE_KIND_LABELS, OtherMethodsCard, PAID_VIA_LABELS, ProofBadge, TransferCard, cuitLabel, invalidatePayments, money,
  type ChargeStatus, type FeeKind, type PaidVia, type PaymentAccount, type ProofView,
} from '../../school/payments';
import { openProofFile } from './PaymentsPage';
import { StudentAccountSheet } from '../../school/StudentAccountSheet';
import { FiscalInvoicesTab } from '../../school/fiscal';

interface Summary {
  pending: number; pendingAmount: number; overdue: number; overdueAmount: number; inReview: number; inReviewAmount: number;
  paidThisMonth: number; paidThisMonthAmount: number; pendingProofs: number; hasAccount: boolean; today: string;
  /** Por tipo de cobro: lo que falta cobrar y lo cobrado en el año. */
  byKind: KindTotals[]; year: number;
}
interface KindTotals { kind: FeeKind; open: number; openAmount: number; overdueAmount: number; paid: number; paidAmount: number }
interface ChargeRow {
  id: number; concept: string; kind: FeeKind; amount: number; dueDate: string; status: ChargeStatus; paidAt: string | null; paidVia: PaidVia | null; note: string | null;
  studentId: number; firstName: string; lastName: string; divisionId: number | null; division: string | null; family: string | null; overdue: boolean;
}
interface Batch {
  id: number; concept: string; kind: FeeKind; amount: number; dueDate: string; charges: number; cancelledAt: string | null; createdAt: string; createdBy: string;
  paid: number; pending: number; inReview: number; cancelled: number; paidAmount: number; audienceLabel: string;
}
interface DebtorRow {
  studentId: number; firstName: string; lastName: string; active: boolean; divisionId: number | null; division: string | null; contact: string | null;
  billed: number; paid: number; inReview: number; pending: number; overdue: number; pendingCount: number; oldestDue: string | null;
}
type Tab = 'comprobantes' | 'alumnos' | 'cuotas' | 'emitir' | 'facturas' | 'cuenta';
const KPI = { fontSize: 'clamp(15px, 4.2vw, 20px)', fontWeight: 900, whiteSpace: 'nowrap' } as const;

const useDebounced = <T,>(value: T, ms = 300) => {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
};
const parseAmount = (v: string) => Number(v.replace(/\./g, '').replace(',', '.'));
const invalidateAll = invalidatePayments;

// ======================= Comprobantes =======================

const ReviewSheet = ({ proof, onClose }: { proof: ProofView; onClose: () => void }) => {
  const qc = useQueryClient();
  const toast = useToast();
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState('');
  useEffect(() => {
    apiGet<{ url: string }>(`/school/payments/proofs/${proof.id}/file`).then((r) => setPreview(r.url)).catch((e: Error) => setPreviewError(e.message || 'No pudimos abrir el archivo.'));
  }, [proof.id]);
  const approve = useMutation({
    mutationFn: () => apiSend('POST', `/school/payments/proofs/${proof.id}/approve`),
    onSuccess: () => (invalidateAll(qc), toast('Pago aprobado: le avisamos a la familia'), onClose()),
    onError: (e: Error) => toast(e.message, true),
  });
  const reject = useMutation({
    mutationFn: () => apiSend('POST', `/school/payments/proofs/${proof.id}/reject`, { reason: reason.trim() }),
    onSuccess: () => (invalidateAll(qc), toast('Comprobante rechazado: la familia ya tiene el motivo'), onClose()),
    onError: (e: Error) => toast(e.message, true),
  });
  const isPdf = proof.file?.mimeType === 'application/pdf';
  return (
    <Sheet open onClose={onClose} title={`Comprobante de ${proof.payer?.name ?? 'una familia'}`} size="xl">
      <div className="grid grid-2" style={{ alignItems: 'start' }}>
        <div className="card" style={{ overflow: 'hidden', minHeight: 300, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--surface-2)' }}>
          {!preview && <span className="small muted" style={{ padding: 16, textAlign: 'center' }}>{previewError ? `No pudimos mostrar el archivo: ${previewError}` : 'Cargando el comprobante…'}</span>}
          {preview && (isPdf ? <iframe title="Comprobante" src={preview} style={{ width: '100%', height: 520, border: 0 }} /> : <img src={preview} alt="Comprobante de la transferencia" style={{ width: '100%', height: 'auto', display: 'block' }} />)}
        </div>
        <div className="stack">
          <div className="row-between"><span className="small muted">Informó</span><b style={{ fontSize: 24 }}>{money(proof.amount)}</b></div>
          {proof.difference !== 0 && (
            <div className="alert alert-warn small"><AlertTriangle size={18} /><div>Las cuotas suman {money(proof.expected)}: transfirió {money(Math.abs(proof.difference))} de {proof.difference > 0 ? 'más' : 'menos'}.</div></div>
          )}
          {proof.duplicates.length > 0 && (
            <div className="alert alert-danger small">
              <AlertTriangle size={18} />
              <div>El número de operación {proof.operationNumber} también está en {proof.duplicates.map((d) => `el comprobante de ${d.payer} del ${fmtDate(d.createdAt, { day: 'numeric', month: 'short' })}`).join(' y ')}. Revisá que no sea el mismo pago informado dos veces.</div>
            </div>
          )}
          <div className="small stack" style={{ gap: 4 }}>
            <div><span className="muted">Transferido el</span> <b>{fmtDate(proof.paidOn)}</b></div>
            {proof.operationNumber && <div><span className="muted">Nº de operación</span> <b style={{ fontFamily: 'ui-monospace, monospace' }}>{proof.operationNumber}</b></div>}
            {proof.payer?.dni && <div><span className="muted">DNI de quien paga</span> <b>{proof.payer.dni}</b></div>}
            <div><span className="muted">Enviado el</span> {fmtDate(proof.createdAt, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</div>
            {proof.note && <div className="card card-pad xs">“{proof.note}”</div>}
          </div>
          <div className="card list" style={{ overflow: 'hidden' }}>
            {proof.charges.map((c) => (
              <div key={c.id} className="list-item" style={{ gap: 8 }}>
                <span className="grow small"><b>{c.student}</b><br /><span className="muted">{c.concept} · vence {fmtDate(c.dueDate, { day: 'numeric', month: 'short' })}</span></span>
                <b className="small">{money(c.amount)}</b>
              </div>
            ))}
          </div>
          <p className="xs muted" style={{ margin: 0 }}>Antes de aprobar, fijate en el extracto del banco que el dinero haya entrado a la cuenta del colegio.</p>
          {proof.status === 'PENDING' ? (
            rejecting ? (
              <div className="stack" style={{ gap: 8 }}>
                <Field label="¿Por qué se rechaza?" hint="Le llega a la familia por la plataforma y por mail.">
                  <textarea className="input" rows={2} maxLength={300} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ej: no encontramos la transferencia en el banco; el monto no coincide" />
                </Field>
                <div className="row">
                  <button className="btn btn-ghost" onClick={() => setRejecting(false)}>Volver</button>
                  <button className="btn btn-danger grow" disabled={reason.trim().length < 3 || reject.isPending} onClick={() => reject.mutate()}><X size={16} /> Rechazar comprobante</button>
                </div>
              </div>
            ) : (
              <div className="row">
                <button className="btn btn-ghost" onClick={() => setRejecting(true)}><X size={16} /> Rechazar</button>
                <button className="btn btn-accent grow" disabled={approve.isPending} onClick={() => approve.mutate()}><Check size={16} /> {approve.isPending ? 'Aprobando…' : 'Aprobar pago'}</button>
              </div>
            )
          ) : (
            <div className="small">
              <ProofBadge status={proof.status} /> {proof.reviewedBy && <>por {proof.reviewedBy}</>} {proof.reviewedAt && <>el {fmtDate(proof.reviewedAt, { day: 'numeric', month: 'short' })}</>}
              {proof.rejectReason && <div className="muted">Motivo: {proof.rejectReason}</div>}
            </div>
          )}
        </div>
      </div>
    </Sheet>
  );
};

const ProofsTab = () => {
  const toast = useToast();
  const [status, setStatus] = useState<'PENDING' | 'APPROVED' | 'REJECTED' | 'ALL'>('PENDING');
  const [open, setOpen] = useState<ProofView | null>(null);
  const q = useQuery({ queryKey: ['payments-proofs', status], queryFn: () => apiGet<{ data: ProofView[] }>(`/school/payments/proofs?status=${status}&limit=100`), placeholderData: keepPreviousData });
  return (
    <div className="stack">
      <Chips value={status} onChange={setStatus} items={[{ value: 'PENDING', label: 'Por revisar' }, { value: 'APPROVED', label: 'Aprobados' }, { value: 'REJECTED', label: 'Rechazados' }, { value: 'ALL', label: 'Todos' }]} />
      {q.error && <ErrorBox error={q.error} retry={() => q.refetch()} />}
      {!q.data && !q.error && <Skeleton count={3} h={90} />}
      {q.data && !q.data.data.length && <Empty icon={<FileText size={36} strokeWidth={1.5} />} title={status === 'PENDING' ? 'No hay comprobantes por revisar' : 'No hay comprobantes'} text={status === 'PENDING' ? 'Cuando una familia informe una transferencia, aparece acá y te avisamos.' : undefined} />}
      {q.data?.data.map((p) => (
        <Card key={p.id}>
          <div className="row wrap" style={{ gap: 12, alignItems: 'flex-start' }}>
            <div className="grow" style={{ minWidth: 220 }}>
              <div className="row" style={{ gap: 8 }}><b>{p.payer?.name}</b><ProofBadge status={p.status} />{p.duplicates.length > 0 && <Badge tone="danger">Nº de operación repetido</Badge>}{p.difference !== 0 && <Badge tone="warn">Monto distinto</Badge>}</div>
              <div className="xs muted">Transferido el {fmtDate(p.paidOn, { day: 'numeric', month: 'short' })} · enviado {fmtDate(p.createdAt, { day: 'numeric', month: 'short' })}{p.operationNumber && ` · op. ${p.operationNumber}`}</div>
              <div className="small" style={{ marginTop: 4 }}>{p.charges.map((c) => `${c.student} · ${c.concept}`).join(' — ')}</div>
            </div>
            <div className="stack" style={{ gap: 6, alignItems: 'flex-end', marginLeft: 'auto' }}>
              <b style={{ fontSize: 20 }}>{money(p.amount)}</b>
              <div className="row" style={{ gap: 6 }}>
                <button className="btn btn-sm btn-ghost" onClick={() => openProofFile(p.id).catch((e: Error) => toast(e.message, true))}><FileText size={14} /> Archivo</button>
                <button className="btn btn-sm" onClick={() => setOpen(p)}>{p.status === 'PENDING' ? 'Revisar' : 'Ver'}</button>
              </div>
            </div>
          </div>
        </Card>
      ))}
      {open && <ReviewSheet proof={open} onClose={() => setOpen(null)} />}
    </div>
  );
};

// ======================= Deuda por alumno =======================

const DEBTOR_FILTERS: Array<{ value: 'DEBT' | 'OVERDUE' | 'ALL'; label: string }> = [
  { value: 'DEBT', label: 'Con deuda' },
  { value: 'OVERDUE', label: 'Con algo vencido' },
  { value: 'ALL', label: 'Todos los alumnos' },
];

/** Cuánto debe cada alumno respecto de lo facturado. Al tocar uno se abre su cuenta: pagos, WhatsApp y QR. */
const DebtorsTab = ({ openStudent }: { openStudent: (id: number) => void }) => {
  const toast = useToast();
  const [only, setOnly] = useState<'DEBT' | 'OVERDUE' | 'ALL'>('DEBT');
  const [divisionId, setDivisionId] = useState('');
  const [text, setText] = useState('');
  const [page, setPage] = useState(1);
  const q = useDebounced(text.trim());
  useEffect(() => setPage(1), [only, divisionId, q]);
  const structure = useQuery({ queryKey: ['structure'], queryFn: () => apiGet<Structure>('/school/structure') });
  const params = (p: number, limit = 50) => new URLSearchParams({ only, page: String(p), limit: String(limit), ...(divisionId ? { divisionId } : {}), ...(q ? { q } : {}) }).toString();
  const list = useQuery({
    queryKey: ['payments-debtors', only, divisionId, q, page],
    queryFn: () => apiGet<{ data: DebtorRow[]; totals: { count: number; pending: number; overdue: number }; pagination: { totalPages: number } }>(`/school/payments/debtors?${params(page)}`),
    placeholderData: keepPreviousData,
  });
  const exportCsv = async () => {
    const rows: DebtorRow[] = [];
    for (let p = 1; p <= 50; p++) {
      const r = await apiGet<{ data: DebtorRow[]; pagination: { totalPages: number } }>(`/school/payments/debtors?${params(p, 200)}`);
      rows.push(...r.data);
      if (p >= r.pagination.totalPages) break;
    }
    const lines = rows.map((r) => csvRow([`${r.lastName}, ${r.firstName}`, r.division ?? '', r.contact ?? '', r.billed, r.paid, r.inReview, r.pending, r.overdue, r.pendingCount, r.oldestDue ?? '']));
    downloadText(`deuda-por-alumno-${new Date().toISOString().slice(0, 10)}.csv`, `alumno;curso;contacto;facturado;pagado;en revisión;debe;vencido;cobros pendientes;vence desde\n${lines.join('\n')}`);
    toast(`${rows.length} alumno${rows.length === 1 ? '' : 's'} exportado${rows.length === 1 ? '' : 's'}`);
  };
  const divisions = structure.data?.divisions ?? [];
  const d = list.data;
  return (
    <div className="stack">
      <Chips value={only} onChange={setOnly} items={DEBTOR_FILTERS} />
      <div className="row wrap">
        <label className="input row" style={{ gap: 8, flex: '2 1 220px' }}>
          <Search size={16} className="muted" />
          <input style={{ border: 0, outline: 0, background: 'transparent', color: 'inherit', flex: 1, font: 'inherit', minWidth: 0 }} placeholder="Buscar alumno o DNI" value={text} onChange={(e) => setText(e.target.value)} aria-label="Buscar alumno" />
        </label>
        <select className="select" style={{ flex: '1 1 160px' }} value={divisionId} onChange={(e) => setDivisionId(e.target.value)} aria-label="Curso">
          <option value="">Todos los cursos</option>
          {divisions.map((dv) => <option key={dv.id} value={dv.id}>{dv.name}</option>)}
        </select>
        <button className="btn btn-ghost" onClick={() => exportCsv().catch((e: Error) => toast(e.message, true))}><Download size={16} /> Exportar</button>
      </div>
      {list.error && <ErrorBox error={list.error} retry={() => list.refetch()} />}
      {!d && !list.error && <Skeleton count={3} h={60} />}
      {d && (
        <>
          <div className="small muted">
            {d.totals.count} alumno{d.totals.count === 1 ? '' : 's'} · deben <b style={{ color: 'var(--text)' }}>{money(d.totals.pending)}</b>
            {d.totals.overdue > 0 && <> · vencido <b style={{ color: 'var(--danger)' }}>{money(d.totals.overdue)}</b></>}
          </div>
          {!d.data.length && <Empty icon={<Users size={36} strokeWidth={1.5} />} title={only === 'ALL' ? 'No hay alumnos con ese filtro' : 'Nadie debe con ese filtro'} text={only === 'ALL' ? undefined : 'Para buscar a un alumno que está al día, elegí "Todos los alumnos".'} />}
          {d.data.length > 0 && (
            <div className="table-wrap card">
              <table className="table">
                <thead><tr><th>Alumno</th><th style={{ textAlign: 'right' }}>Facturado</th><th style={{ textAlign: 'right' }}>Pagado</th><th style={{ textAlign: 'right' }}>Debe</th><th style={{ textAlign: 'right' }}>Vencido</th><th /></tr></thead>
                <tbody>
                  {d.data.map((r) => (
                    <tr key={r.studentId} style={{ cursor: 'pointer' }} onClick={() => openStudent(r.studentId)}>
                      <td>
                        <b>{r.lastName}, {r.firstName}</b>
                        <div className="xs muted">{r.division ?? 'Sin curso'}{r.contact ? ` · ${r.contact}` : ''}</div>
                      </td>
                      <td style={{ textAlign: 'right' }} className="small">{money(r.billed)}</td>
                      <td style={{ textAlign: 'right', color: r.paid ? 'var(--ok)' : undefined }} className="small">{money(r.paid)}{r.inReview > 0 && <div className="xs muted">{money(r.inReview)} en revisión</div>}</td>
                      <td style={{ textAlign: 'right', fontWeight: 700 }}>{money(r.pending)}{r.pendingCount > 0 && <div className="xs muted" style={{ fontWeight: 400 }}>{r.pendingCount} cobro{r.pendingCount === 1 ? '' : 's'}</div>}</td>
                      <td style={{ textAlign: 'right', color: r.overdue ? 'var(--danger)' : undefined }}>{money(r.overdue)}{r.overdue > 0 && r.oldestDue && <div className="xs muted">desde {fmtDate(r.oldestDue, { day: 'numeric', month: 'short' })}</div>}</td>
                      <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}><button className="btn btn-sm btn-ghost" onClick={(e) => (e.stopPropagation(), openStudent(r.studentId))}>Ver cuenta</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {d.pagination.totalPages > 1 && (
            <div className="row" style={{ justifyContent: 'center' }}>
              <button className="btn btn-sm btn-ghost" disabled={page <= 1} onClick={() => setPage(page - 1)}>Anterior</button>
              <span className="small muted">Página {page} de {d.pagination.totalPages}</span>
              <button className="btn btn-sm btn-ghost" disabled={page >= d.pagination.totalPages} onClick={() => setPage(page + 1)}>Siguiente</button>
            </div>
          )}
        </>
      )}
    </div>
  );
};

// ======================= Cuotas =======================

const ChargeActionSheet = ({ charge, mode, onClose }: { charge: ChargeRow; mode: 'paid' | 'cancel'; onClose: () => void }) => {
  const qc = useQueryClient();
  const toast = useToast();
  const [via, setVia] = useState<PaidVia>('CASH');
  const [text, setText] = useState('');
  const save = useMutation({
    mutationFn: () => (mode === 'paid' ? apiSend('POST', `/school/payments/charges/${charge.id}/mark-paid`, { via, note: text.trim() || null }) : apiSend('POST', `/school/payments/charges/${charge.id}/cancel`, { reason: text.trim() })),
    onSuccess: () => (invalidateAll(qc), toast(mode === 'paid' ? 'Pago registrado: le avisamos a la familia' : 'Cuota anulada'), onClose()),
    onError: (e: Error) => toast(e.message, true),
  });
  return (
    <Sheet open onClose={onClose} title={mode === 'paid' ? 'Registrar un pago' : 'Anular la cuota'}>
      <form className="stack" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <div className="card card-pad small"><b>{charge.lastName}, {charge.firstName}</b> · {charge.concept} · <b>{money(charge.amount)}</b></div>
        {mode === 'paid' ? (
          <>
            <Field label="Cómo pagó">
              <Chips value={via} onChange={setVia} items={(['CASH', 'TRANSFER', 'OTHER'] as PaidVia[]).map((v) => ({ value: v, label: PAID_VIA_LABELS[v] }))} />
            </Field>
            <Field label="Nota (opcional)" hint="Ej: pagó en secretaría, recibo Nº 1234."><input className="input" maxLength={300} value={text} onChange={(e) => setText(e.target.value)} /></Field>
          </>
        ) : (
          <Field label="Motivo" hint="Queda en el historial. A la familia solo le avisamos que ya no tiene que pagarla."><input className="input" required minLength={3} maxLength={300} value={text} onChange={(e) => setText(e.target.value)} placeholder="Ej: beca del 100%, cargada por error" /></Field>
        )}
        <button className={`btn btn-block ${mode === 'paid' ? 'btn-accent' : 'btn-danger'}`} disabled={save.isPending || (mode === 'cancel' && text.trim().length < 3)}>{mode === 'paid' ? 'Registrar pago' : 'Anular cuota'}</button>
      </form>
    </Sheet>
  );
};

const CHARGE_FILTERS: Array<{ value: string; label: string }> = [
  { value: 'OPEN', label: 'Pendientes y en revisión' },
  { value: 'OVERDUE', label: 'Vencidas' },
  { value: 'IN_REVIEW', label: 'En revisión' },
  { value: 'PAID', label: 'Pagadas' },
  { value: 'CANCELLED', label: 'Anuladas' },
  { value: 'ALL', label: 'Todas' },
];

const ChargesTab = ({ batchId, clearBatch, canUpdate, byKind, year, openStudent }: { batchId: number | null; clearBatch: () => void; canUpdate: boolean; byKind: KindTotals[]; year?: number; openStudent: (id: number) => void }) => {
  const toast = useToast();
  const [status, setStatus] = useState('OPEN');
  const [divisionId, setDivisionId] = useState('');
  const [kind, setKind] = useState<FeeKind | ''>('');
  const [text, setText] = useState('');
  const [page, setPage] = useState(1);
  const [action, setAction] = useState<{ charge: ChargeRow; mode: 'paid' | 'cancel' } | null>(null);
  const q = useDebounced(text.trim());
  useEffect(() => setPage(1), [status, divisionId, kind, q, batchId]);
  const structure = useQuery({ queryKey: ['structure'], queryFn: () => apiGet<Structure>('/school/structure') });
  const params = (p: number, limit = 50) => new URLSearchParams({ status, page: String(p), limit: String(limit), ...(divisionId ? { divisionId } : {}), ...(kind ? { kind } : {}), ...(q ? { q } : {}), ...(batchId ? { batchId: String(batchId) } : {}) }).toString();
  const list = useQuery({
    queryKey: ['payments-charges', status, divisionId, kind, q, batchId, page],
    queryFn: () => apiGet<{ data: ChargeRow[]; totals: { count: number; amount: number }; pagination: { totalPages: number } }>(`/school/payments/charges?${params(page)}`),
    placeholderData: keepPreviousData,
  });
  const exportCsv = async () => {
    const rows: ChargeRow[] = [];
    for (let p = 1; p <= 50; p++) {
      const r = await apiGet<{ data: ChargeRow[]; pagination: { totalPages: number } }>(`/school/payments/charges?${params(p, 200)}`);
      rows.push(...r.data);
      if (p >= r.pagination.totalPages) break;
    }
    const lines = rows.map((r) => csvRow([`${r.lastName}, ${r.firstName}`, r.division ?? '', r.family ?? '', r.concept, FEE_KIND_LABELS[r.kind], r.amount, r.dueDate, r.status === 'PENDING' && r.overdue ? 'VENCIDA' : r.status, r.paidAt ? r.paidAt.slice(0, 10) : '', r.paidVia ? PAID_VIA_LABELS[r.paidVia] : '', r.note ?? '']));
    downloadText(`cuotas-${new Date().toISOString().slice(0, 10)}.csv`, `alumno;curso;familia;concepto;tipo;monto;vence;estado;pagada;medio;nota\n${lines.join('\n')}`);
    toast(`${rows.length} cuotas exportadas`);
  };
  const divisions = structure.data?.divisions ?? [];
  const d = list.data;
  return (
    <div className="stack">
      {byKind.length > 0 && !batchId && (
        <div className="table-wrap card">
          <table className="table">
            <thead><tr><th>Tipo de cobro</th><th style={{ textAlign: 'right' }}>Por cobrar</th><th style={{ textAlign: 'right' }}>Vencido</th><th style={{ textAlign: 'right' }}>Cobrado en {year}</th></tr></thead>
            <tbody>
              {byKind.map((k) => (
                <tr key={k.kind}>
                  <td><button type="button" className="btn btn-sm btn-ghost" style={{ padding: 0, fontWeight: kind === k.kind ? 900 : 600 }} onClick={() => setKind(kind === k.kind ? '' : k.kind)} title="Filtrar por este tipo">{FEE_KIND_LABELS[k.kind] ?? k.kind}</button></td>
                  <td style={{ textAlign: 'right' }}>{money(k.openAmount)}<div className="xs muted">{k.open}</div></td>
                  <td style={{ textAlign: 'right', color: k.overdueAmount ? 'var(--danger)' : undefined }}>{money(k.overdueAmount)}</td>
                  <td style={{ textAlign: 'right', color: 'var(--ok)' }}>{money(k.paidAmount)}<div className="xs muted">{k.paid}</div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {batchId && <div className="alert alert-info small row-between"><span>Mostrando los cobros de una emisión.</span><button className="btn btn-sm btn-ghost" onClick={clearBatch}>Ver todas</button></div>}
      <Chips value={status} onChange={setStatus} items={CHARGE_FILTERS} />
      <div className="row wrap">
        <label className="input row" style={{ gap: 8, flex: '2 1 220px' }}>
          <Search size={16} className="muted" />
          <input style={{ border: 0, outline: 0, background: 'transparent', color: 'inherit', flex: 1, font: 'inherit', minWidth: 0 }} placeholder="Buscar alumno, DNI o concepto" value={text} onChange={(e) => setText(e.target.value)} aria-label="Buscar" />
        </label>
        <select className="select" style={{ flex: '1 1 160px' }} value={divisionId} onChange={(e) => setDivisionId(e.target.value)} aria-label="Curso">
          <option value="">Todos los cursos</option>
          {divisions.map((dv) => <option key={dv.id} value={dv.id}>{dv.name}</option>)}
        </select>
        <select className="select" style={{ flex: '1 1 160px' }} value={kind} onChange={(e) => setKind(e.target.value as FeeKind | '')} aria-label="Tipo de cobro">
          <option value="">Todos los tipos</option>
          {(Object.keys(FEE_KIND_LABELS) as FeeKind[]).map((k) => <option key={k} value={k}>{FEE_KIND_LABELS[k]}</option>)}
        </select>
        <button className="btn btn-ghost" onClick={() => exportCsv().catch((e: Error) => toast(e.message, true))}><Download size={16} /> Exportar</button>
      </div>
      {list.error && <ErrorBox error={list.error} retry={() => list.refetch()} />}
      {!d && !list.error && <Skeleton count={3} h={60} />}
      {d && (
        <>
          <div className="small muted">{d.totals.count} cuota{d.totals.count === 1 ? '' : 's'} · <b style={{ color: 'var(--text)' }}>{money(d.totals.amount)}</b></div>
          {!d.data.length && <Empty icon={<HandCoins size={36} strokeWidth={1.5} />} title="No hay cuotas con ese filtro" />}
          {d.data.length > 0 && (
            <div className="table-wrap card">
              <table className="table">
                <thead><tr><th>Alumno</th><th>Concepto</th><th style={{ textAlign: 'right' }}>Monto</th><th>Vence</th><th>Estado</th>{canUpdate && <th />}</tr></thead>
                <tbody>
                  {d.data.map((r) => (
                    <tr key={r.id}>
                      <td>
                        <button type="button" className="btn btn-sm btn-ghost" style={{ padding: 0, fontWeight: 800 }} onClick={() => openStudent(r.studentId)} title="Ver la cuenta del alumno">{r.lastName}, {r.firstName}</button>
                        <div className="xs muted">{r.division ?? 'Sin curso'}{r.family ? ` · ${r.family}` : ''}</div>
                      </td>
                      <td className="small">{r.concept}<div className="xs muted">{FEE_KIND_LABELS[r.kind]}</div></td>
                      <td style={{ textAlign: 'right', fontWeight: 700 }}>{money(r.amount)}</td>
                      <td className="small">{fmtDate(r.dueDate, { day: 'numeric', month: 'short' })}</td>
                      <td className="small">
                        <ChargeBadge status={r.status} overdue={r.overdue} />
                        {r.status === 'PAID' && r.paidAt && <div className="xs muted">{fmtDate(r.paidAt, { day: 'numeric', month: 'short' })}{r.paidVia ? ` · ${PAID_VIA_LABELS[r.paidVia]}` : ''}</div>}
                        {r.status === 'CANCELLED' && r.note && <div className="xs muted">{r.note}</div>}
                      </td>
                      {canUpdate && (
                        <td style={{ whiteSpace: 'nowrap' }}>
                          {r.status === 'PENDING' && (
                            <span className="row" style={{ gap: 4, justifyContent: 'flex-end' }}>
                              <button className="btn btn-sm btn-ghost" onClick={() => setAction({ charge: r, mode: 'paid' })}>Registrar pago</button>
                              <button className="btn btn-sm btn-ghost" style={{ color: 'var(--danger)' }} onClick={() => setAction({ charge: r, mode: 'cancel' })}>Anular</button>
                            </span>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {d.pagination.totalPages > 1 && (
            <div className="row" style={{ justifyContent: 'center' }}>
              <button className="btn btn-sm btn-ghost" disabled={page <= 1} onClick={() => setPage(page - 1)}>Anterior</button>
              <span className="small muted">Página {page} de {d.pagination.totalPages}</span>
              <button className="btn btn-sm btn-ghost" disabled={page >= d.pagination.totalPages} onClick={() => setPage(page + 1)}>Siguiente</button>
            </div>
          )}
        </>
      )}
      {action && <ChargeActionSheet charge={action.charge} mode={action.mode} onClose={() => setAction(null)} />}
    </div>
  );
};

// ======================= Emitir cobros =======================

const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const suggestedDue = () => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth() + (d.getDate() > 10 ? 1 : 0), 10);
};
const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
/** Concepto sugerido según el tipo: la cuota del mes que viene o la matrícula del año que corresponde. */
const suggestedConcept = (kind: FeeKind) => {
  const next = suggestedDue();
  if (kind === 'CUOTA') return `Cuota de ${MONTHS[next.getMonth()]} ${next.getFullYear()}`;
  if (kind === 'MATRICULA') return `Matrícula ${next.getFullYear() + (next.getMonth() >= 8 ? 1 : 0)}`;
  return '';
};
const CONCEPT_HINTS: Record<FeeKind, string> = {
  CUOTA: 'Así lo ven las familias. Ej: Cuota de marzo 2027.',
  MATRICULA: 'Así lo ven las familias. Ej: Matrícula 2027, Reserva de vacante 2027.',
  SALIDA: 'Así lo ven las familias. Ej: Campamento de 5º año, Salida al museo, Viaje de egresados.',
  EXTRAPROGRAMATICA: 'Así lo ven las familias. Ej: Taller de robótica, Inglés extraprogramático.',
  OTRO: 'Así lo ven las familias. Ej: Materiales, Seguro escolar, Comedor de marzo.',
};
/** Espejo de la API: suma meses sin pasarse de mes y divide el total en cuotas al centavo. */
const addMonths = (iso: string, n: number) => {
  const [y, m, d] = iso.split('-').map(Number);
  const first = new Date(y, m - 1 + n, 1);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return isoDay(new Date(first.getFullYear(), first.getMonth(), Math.min(d, last)));
};
const splitAmount = (total: number, n: number) => {
  const cents = Math.round(total * 100);
  const each = Math.floor(cents / n);
  return Array.from({ length: n }, (_, i) => (i === n - 1 ? cents - each * (n - 1) : each) / 100);
};
type AudienceType = 'SCHOOL' | 'LEVEL' | 'DIVISION' | 'STUDENTS';

const BatchesTab = ({ canCreate, showCharges }: { canCreate: boolean; showCharges: (batchId: number) => void }) => {
  const qc = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState(() => ({ concept: suggestedConcept('CUOTA'), kind: 'CUOTA' as FeeKind, amount: '', dueDate: isoDay(suggestedDue()), installments: 1, type: 'SCHOOL' as AudienceType, ids: [] as number[], notify: true }));
  const [pickFrom, setPickFrom] = useState('');
  const [error, setError] = useState('');
  const structure = useQuery({ queryKey: ['structure'], queryFn: () => apiGet<Structure>('/school/structure') });
  const batches = useQuery({ queryKey: ['payments-batches'], queryFn: () => apiGet<Batch[]>('/school/payments/batches') });
  const courseStudents = useQuery({
    queryKey: ['payments-course-students', pickFrom],
    queryFn: () => apiGet<Array<{ id: number; firstName: string; lastName: string }>>(`/school/payments/students?divisionId=${pickFrom}`),
    enabled: canCreate && f.type === 'STUDENTS' && !!pickFrom,
  });
  const audience = useDebounced({ type: f.type, ids: f.ids });
  const preview = useQuery({
    queryKey: ['payments-batch-preview', audience],
    queryFn: () => apiSend<{ students: number; divisions: number; label: string }>('POST', '/school/payments/batches/preview', { audience }),
    enabled: canCreate && (audience.type === 'SCHOOL' || audience.ids.length > 0),
    retry: false,
  });
  const create = useMutation({
    mutationFn: () =>
      apiSend<{ charges: number; skipped: number; missing: number; installments: number }>('POST', '/school/payments/batches', {
        concept: f.concept.trim(), kind: f.kind, amount: parseAmount(f.amount), dueDate: f.dueDate, installments: f.installments, audience: { type: f.type, ids: f.ids }, notifyFamilies: f.notify,
      }),
    onSuccess: (r) => {
      invalidateAll(qc);
      toast(
        `Cobro emitido para ${r.charges} alumno${r.charges === 1 ? '' : 's'}${r.installments > 1 ? ` en ${r.installments} cuotas` : ''}` +
          `${r.skipped ? ` (${r.skipped} ya lo tenían)` : ''}${r.missing ? ` (${r.missing} sin curso activo quedaron afuera)` : ''}${f.notify ? '. Les avisamos a las familias.' : ''}`
      );
      setF((x) => ({ ...x, amount: '' }));
    },
    onError: (e: Error) => setError(e.message),
  });
  const cancel = useMutation({
    mutationFn: (b: Batch) => apiSend<{ cancelled: number; kept: number }>('POST', `/school/payments/batches/${b.id}/cancel`),
    onSuccess: (r) => (invalidateAll(qc), toast(`Emisión anulada: ${r.cancelled} cobro${r.cancelled === 1 ? '' : 's'} pendiente${r.cancelled === 1 ? '' : 's'} anulado${r.cancelled === 1 ? '' : 's'}${r.kept ? `; ${r.kept} pagado${r.kept === 1 ? '' : 's'} o en revisión no se tocaron` : ''}`)),
    onError: (e: Error) => toast(e.message, true),
  });
  const levels = structure.data?.levels ?? [];
  const divisions = structure.data?.divisions ?? [];
  const toggle = (id: number) => setF((x) => ({ ...x, ids: x.ids.includes(id) ? x.ids.filter((i) => i !== id) : [...x.ids, id] }));
  // Al cambiar el tipo se cambia el concepto sugerido, salvo que ya lo hayan escrito a mano.
  const setKind = (kind: FeeKind) => setF((x) => ({ ...x, kind, concept: x.concept.trim() === suggestedConcept(x.kind) ? suggestedConcept(kind) : x.concept }));
  const amount = parseAmount(f.amount);
  const parts = amount > 0 && f.installments > 1 && f.dueDate ? splitAmount(amount, f.installments).map((a, i) => ({ amount: a, dueDate: addMonths(f.dueDate, i) })) : [];
  const inCourse = courseStudents.data ?? [];
  const allPicked = inCourse.length > 0 && inCourse.every((st) => f.ids.includes(st.id));
  const toggleCourse = () => setF((x) => ({ ...x, ids: allPicked ? x.ids.filter((id) => !inCourse.some((st) => st.id === id)) : [...new Set([...x.ids, ...inCourse.map((st) => st.id)])] }));
  const submit = (e: FormEvent) => (e.preventDefault(), setError(''), create.mutate());

  return (
    <div className="stack-lg">
      {canCreate && (
        <Card>
          <form className="stack" onSubmit={submit}>
            <div>
              <h2 className="h3">Emitir un cobro</h2>
              <p className="xs muted">Cuotas, matrícula, salidas, campamentos, talleres o cualquier otro concepto. A todo el colegio, a un nivel, a un curso o solo a los alumnos que elijas.</p>
            </div>
            <div className="grid grid-2">
              <Field label="Tipo" hint="Separa la cuota y la matrícula de lo demás (lo pide el contador).">
                <select className="select" value={f.kind} onChange={(e) => setKind(e.target.value as FeeKind)}>
                  {(Object.keys(FEE_KIND_LABELS) as FeeKind[]).map((k) => <option key={k} value={k}>{FEE_KIND_LABELS[k]}</option>)}
                </select>
              </Field>
              <Field label="Concepto" hint={CONCEPT_HINTS[f.kind]}><input className="input" required minLength={3} maxLength={f.installments > 1 ? 100 : 120} value={f.concept} onChange={(e) => setF({ ...f, concept: e.target.value })} /></Field>
              <Field label={f.installments > 1 ? 'Monto total por alumno' : 'Monto por alumno'}><input className="input" inputMode="decimal" required placeholder="185000" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
              <Field label="Forma de pago" hint="En cuotas mensuales sirve para campamentos, viajes o la matrícula.">
                <select className="select" value={f.installments} onChange={(e) => setF({ ...f, installments: Number(e.target.value) })}>
                  <option value={1}>Un solo pago</option>
                  {Array.from({ length: 11 }, (_, i) => i + 2).map((n) => <option key={n} value={n}>{n} cuotas mensuales</option>)}
                </select>
              </Field>
              <Field label={f.installments > 1 ? 'Vencimiento de la primera cuota' : 'Vencimiento'}><input className="input" type="date" required value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></Field>
            </div>
            {parts.length > 0 && (
              <div className="small muted">
                {parts.length} cuotas por alumno: {parts.map((p, i) => <span key={i}>{i > 0 && ' · '}<b style={{ color: 'var(--text)' }}>{money(p.amount)}</b> el {fmtDate(p.dueDate, { day: 'numeric', month: 'short' })}</span>)}
              </div>
            )}
            <Field label="A quién">
              <Chips
                value={f.type}
                onChange={(type) => setF({ ...f, type, ids: [] })}
                items={[{ value: 'SCHOOL', label: 'Todo el colegio' }, { value: 'LEVEL', label: 'Niveles' }, { value: 'DIVISION', label: 'Cursos' }, { value: 'STUDENTS', label: 'Alumnos' }]}
              />
            </Field>
            {f.type === 'LEVEL' && (
              <div className="chips" style={{ flexWrap: 'wrap' }}>
                {levels.map((l) => <button type="button" key={l.id} className={`chip ${f.ids.includes(l.id) ? 'active' : ''}`} onClick={() => toggle(l.id)}>{l.name}</button>)}
              </div>
            )}
            {f.type === 'DIVISION' && (
              <div className="stack" style={{ gap: 6 }}>
                {levels.map((l) => {
                  const own = divisions.filter((dv) => dv.levelId === l.id);
                  if (!own.length) return null;
                  return (
                    <div key={l.id}>
                      <div className="xs muted" style={{ marginBottom: 4 }}>{l.name}</div>
                      <div className="chips" style={{ flexWrap: 'wrap' }}>{own.map((dv) => <button type="button" key={dv.id} className={`chip ${f.ids.includes(dv.id) ? 'active' : ''}`} onClick={() => toggle(dv.id)}>{dv.name}</button>)}</div>
                    </div>
                  );
                })}
              </div>
            )}
            {f.type === 'STUDENTS' && (
              <div className="stack" style={{ gap: 8 }}>
                <div className="row wrap">
                  <select className="select" style={{ flex: '1 1 200px' }} value={pickFrom} onChange={(e) => setPickFrom(e.target.value)} aria-label="Curso del que elegís alumnos">
                    <option value="">Elegí un curso para ver sus alumnos</option>
                    {divisions.map((dv) => <option key={dv.id} value={dv.id}>{dv.name}</option>)}
                  </select>
                  {inCourse.length > 0 && <button type="button" className="btn btn-sm btn-ghost" onClick={toggleCourse}>{allPicked ? 'Quitar a todo el curso' : 'Marcar a todo el curso'}</button>}
                  {f.ids.length > 0 && <button type="button" className="btn btn-sm btn-ghost" onClick={() => setF({ ...f, ids: [] })}>Limpiar ({f.ids.length})</button>}
                </div>
                {courseStudents.error && <div className="alert alert-danger small">{(courseStudents.error as Error).message}</div>}
                {pickFrom && courseStudents.data && !inCourse.length && <p className="small muted">Ese curso no tiene alumnos activos.</p>}
                {inCourse.length > 0 && (
                  <div className="chips" style={{ flexWrap: 'wrap' }}>
                    {inCourse.map((st) => <button type="button" key={st.id} className={`chip ${f.ids.includes(st.id) ? 'active' : ''}`} onClick={() => toggle(st.id)}>{st.lastName}, {st.firstName}</button>)}
                  </div>
                )}
                <p className="xs muted">Podés elegir alumnos de varios cursos: cambiá de curso y seguí marcando. Sirve para cobrar solo a quienes van a una salida o a un campamento.</p>
              </div>
            )}
            <label className="row small" style={{ gap: 8, cursor: 'pointer' }}><input type="checkbox" checked={f.notify} onChange={(e) => setF({ ...f, notify: e.target.checked })} /> Avisar a las familias (plataforma y mail)</label>
            {preview.data && (f.type === 'SCHOOL' || f.ids.length > 0) && (
              <div className="alert alert-info small">
                <div>Se emite para <b>{preview.data.students} alumno{preview.data.students === 1 ? '' : 's'}</b> de {preview.data.divisions} curso{preview.data.divisions === 1 ? '' : 's'} ({preview.data.label}){amount > 0 && <> · total <b>{money(amount * preview.data.students)}</b></>}. Los alumnos que ya tienen un cobro con este concepto se saltean.</div>
              </div>
            )}
            {error && <div className="alert alert-danger small">{error}</div>}
            <button className="btn btn-accent" disabled={create.isPending || !amount || (f.type !== 'SCHOOL' && !f.ids.length) || !preview.data?.students}>{create.isPending ? 'Emitiendo…' : 'Emitir cobro'}</button>
          </form>
        </Card>
      )}

      <section className="stack">
        <h2 className="h3">Emisiones</h2>
        {batches.error && <ErrorBox error={batches.error} retry={() => batches.refetch()} />}
        {!batches.data && !batches.error && <Skeleton count={2} h={70} />}
        {batches.data && !batches.data.length && <p className="small muted">Todavía no emitiste cobros.</p>}
        {batches.data?.map((b) => {
          const active = b.charges - b.cancelled;
          return (
            <Card key={b.id}>
              <div className="stack" style={{ gap: 6, opacity: b.cancelledAt ? 0.6 : 1 }}>
                <div className="row-between wrap">
                  <div className="row" style={{ gap: 8 }}><b>{b.concept}</b><Badge>{FEE_KIND_LABELS[b.kind] ?? b.kind}</Badge>{b.cancelledAt && <Badge tone="danger">Anulada</Badge>}</div>
                  <b>{money(b.amount)}</b>
                </div>
                <div className="xs muted">{b.audienceLabel} · vence {fmtDate(b.dueDate, { day: 'numeric', month: 'short' })} · emitida por {b.createdBy} el {fmtDate(b.createdAt, { day: 'numeric', month: 'short' })}</div>
                <div className="progress"><span style={{ width: `${active ? Math.round((b.paid / active) * 100) : 0}%`, background: 'var(--ok)' }} /></div>
                <div className="row-between wrap small">
                  <span>{b.paid} de {active} pagados · <b>{money(b.paidAmount)}</b> cobrado{b.inReview ? ` · ${b.inReview} en revisión` : ''}</span>
                  <span className="row" style={{ gap: 6 }}>
                    <button className="btn btn-sm btn-ghost" onClick={() => showCharges(b.id)}>Ver quiénes</button>
                    {canCreate && !b.cancelledAt && <button className="btn btn-sm btn-ghost" style={{ color: 'var(--danger)' }} disabled={cancel.isPending} onClick={() => window.confirm(`¿Anular "${b.concept}"? Se anulan sus cobros pendientes; los pagados o en revisión quedan como están.`) && cancel.mutate(b)}>Anular</button>}
                  </span>
                </div>
              </div>
            </Card>
          );
        })}
      </section>
    </div>
  );
};

// ======================= Cuenta del colegio =======================

const AccountTab = ({ canManage }: { canManage: boolean }) => {
  const qc = useQueryClient();
  const toast = useToast();
  const account = useQuery({ queryKey: ['payments-account'], queryFn: () => apiGet<PaymentAccount | null>('/school/payments/account') });
  const [f, setF] = useState({ holder: '', cuit: '', bank: '', cbu: '', alias: '', instructions: '' });
  const [error, setError] = useState('');
  useEffect(() => {
    const a = account.data;
    if (a) setF({ holder: a.holder, cuit: cuitLabel(a.cuit), bank: a.bank, cbu: a.cbu ?? '', alias: a.alias ?? '', instructions: a.instructions ?? '' });
  }, [account.data]);
  const save = useMutation({
    mutationFn: () => apiSend<PaymentAccount>('PUT', '/school/payments/account', { ...f, cbu: f.cbu || null, alias: f.alias || null, instructions: f.instructions || null }),
    onSuccess: () => (qc.invalidateQueries({ queryKey: ['payments-account'] }), qc.invalidateQueries({ queryKey: ['payments-summary'] }), qc.invalidateQueries({ queryKey: ['school-session'] }), toast('Datos de la cuenta guardados')),
    onError: (e: Error) => setError(e.message),
  });
  if (account.isLoading) return <Skeleton count={2} h={120} />;
  return (
    <div className="stack-lg">
      {canManage ? (
        <Card>
          <form className="stack" onSubmit={(e) => (e.preventDefault(), setError(''), save.mutate())}>
            <h2 className="h3">Cuenta donde las familias transfieren</h2>
            <p className="small muted" style={{ margin: 0 }}>La plata va directo a esta cuenta: Sentryx no la toca. Solo la Representante Legal puede cambiar estos datos; cada cambio queda en la auditoría y le avisa.</p>
            <div className="grid grid-2">
              <Field label="Titular" hint="Razón social que figura en la cuenta."><input className="input" required minLength={3} maxLength={160} value={f.holder} onChange={(e) => setF({ ...f, holder: e.target.value })} /></Field>
              <Field label="CUIT"><input className="input" required inputMode="numeric" placeholder="30-12345678-9" value={f.cuit} onChange={(e) => setF({ ...f, cuit: e.target.value })} /></Field>
              <Field label="Banco o billetera"><input className="input" required maxLength={80} placeholder="Banco Galicia" value={f.bank} onChange={(e) => setF({ ...f, bank: e.target.value })} /></Field>
              <Field label="Alias"><input className="input" maxLength={20} placeholder="COLEGIO.CUOTAS" value={f.alias} onChange={(e) => setF({ ...f, alias: e.target.value.toUpperCase() })} /></Field>
              <Field label="CBU o CVU" hint="22 dígitos."><input className="input" inputMode="numeric" maxLength={26} value={f.cbu} onChange={(e) => setF({ ...f, cbu: e.target.value })} /></Field>
              <Field label="Indicaciones para las familias (opcional)"><input className="input" maxLength={500} placeholder="Poné en el concepto el nombre y el curso del alumno." value={f.instructions} onChange={(e) => setF({ ...f, instructions: e.target.value })} /></Field>
            </div>
            {error && <div className="alert alert-danger small">{error}</div>}
            <button className="btn btn-accent" disabled={save.isPending}>{save.isPending ? 'Guardando…' : 'Guardar'}</button>
          </form>
        </Card>
      ) : (
        !account.data && <div className="alert alert-warn small">Todavía no hay datos de la cuenta. Los carga la Representante Legal.</div>
      )}
      {account.data && (
        <section className="stack">
          <h2 className="h3">Así lo ven las familias</h2>
          <TransferCard account={account.data} />
        </section>
      )}
      <OtherMethodsCard forStaff />
    </div>
  );
};

// ======================= Página =======================

/** Cobrar a estudiantes: comprobantes por revisar, estado de las cuotas, emisiones y la cuenta del colegio. */
export default function CollectionsPage() {
  const { loading, can } = useSchool();
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab | null) ?? 'comprobantes';
  const batchId = Number(params.get('emision')) || null;
  const studentId = Number(params.get('alumno')) || null;
  const setTab = (t: Tab, extra: Record<string, string> = {}) => setParams({ tab: t, ...extra }, { replace: true });
  /** La cuenta de un alumno se abre encima de la pestaña en la que se esté (y queda en la dirección, para compartirla o volver). */
  const openStudent = (id: number | null) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (id) next.set('alumno', String(id));
      else next.delete('alumno');
      return next;
    }, { replace: true });
  const summary = useQuery({ queryKey: ['payments-summary'], queryFn: () => apiGet<Summary>('/school/payments/summary'), enabled: can(Entity.PAYMENTS, Action.READ) });
  if (!loading && !can(Entity.PAYMENTS, Action.READ)) return <Navigate to="/inicio" replace />;
  const s = summary.data;
  const canManage = can(Entity.PAYMENTS, Action.MANAGE);

  return (
    <div className="stack-lg">
      <PageHeader title="Cobrar a estudiantes" subtitle="Cuotas, matrícula, salidas, campamentos y otros cobros: qué debe cada alumno, pagos y comprobantes" />
      {s && !s.hasAccount && (
        <div className="alert alert-warn small row-between wrap">
          <span>Todavía no están los datos de la cuenta del colegio: sin eso las familias no ven "Pagos".</span>
          {canManage ? <button className="btn btn-sm" onClick={() => setTab('cuenta')}>Cargar la cuenta</button> : <span className="muted">Los carga la Representante Legal.</span>}
        </div>
      )}
      {s && (
        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(46%, 190px), 1fr))' }}>
          <Card><div className="xs muted">Comprobantes por revisar</div><div style={{ ...KPI, color: s.pendingProofs ? 'var(--accent)' : undefined }}>{s.pendingProofs}</div><div className="xs muted">{money(s.inReviewAmount)} en revisión</div></Card>
          <Card><div className="xs muted">Pendiente de cobro</div><div style={KPI}>{money(s.pendingAmount)}</div><div className="xs muted">{s.pending} cuota{s.pending === 1 ? '' : 's'}</div></Card>
          <Card><div className="xs muted">Vencido</div><div style={{ ...KPI, color: s.overdue ? 'var(--danger)' : undefined }}>{money(s.overdueAmount)}</div><div className="xs muted">{s.overdue} cuota{s.overdue === 1 ? '' : 's'}</div></Card>
          <Card><div className="xs muted">Cobrado este mes</div><div style={{ ...KPI, color: 'var(--ok)' }}>{money(s.paidThisMonthAmount)}</div><div className="xs muted">{s.paidThisMonth} cuota{s.paidThisMonth === 1 ? '' : 's'}</div></Card>
        </div>
      )}
      <Tabs
        value={tab}
        onChange={(t) => setTab(t)}
        items={[
          { value: 'comprobantes', label: <>Comprobantes{s?.pendingProofs ? <span className="count" style={{ marginLeft: 6 }}>{s.pendingProofs}</span> : null}</> },
          { value: 'alumnos', label: 'Deuda por alumno' },
          { value: 'cuotas', label: 'Cuotas y cobros' },
          { value: 'emitir', label: 'Emitir cobros' },
          { value: 'facturas', label: 'Facturas' },
          { value: 'cuenta', label: 'Cuenta del colegio' },
        ]}
      />
      {tab === 'comprobantes' && <ProofsTab />}
      {tab === 'alumnos' && <DebtorsTab openStudent={openStudent} />}
      {tab === 'cuotas' && <ChargesTab batchId={batchId} clearBatch={() => setTab('cuotas')} canUpdate={can(Entity.PAYMENTS, Action.UPDATE)} byKind={s?.byKind ?? []} year={s?.year} openStudent={openStudent} />}
      {tab === 'emitir' && <BatchesTab canCreate={can(Entity.PAYMENTS, Action.CREATE)} showCharges={(id) => setTab('cuotas', { emision: String(id) })} />}
      {tab === 'facturas' && <FiscalInvoicesTab canIssue={can(Entity.PAYMENTS, Action.UPDATE)} />}
      {tab === 'cuenta' && <AccountTab canManage={canManage} />}
      {studentId && <StudentAccountSheet key={studentId} studentId={studentId} canUpdate={can(Entity.PAYMENTS, Action.UPDATE)} canCreate={can(Entity.PAYMENTS, Action.CREATE)} onClose={() => openStudent(null)} />}
    </div>
  );
}
