import { FormEvent, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, RotateCcw, Ban, Calculator, Pencil, Info, AlertTriangle, FileText, Paperclip, Send, FlaskConical } from 'lucide-react';
import { apiGet, apiSend } from '../../lib/api';
import { Badge, Card, Chips, ErrorBox, Field, Sheet, Skeleton, fmtDate, useToast } from '../../ui';
import { STATE, ars, monthName, type Invoice, type InvoiceTransfer } from '../school/SchoolInvoices';
import type { FiscalSummary } from '../../school/fiscal';

interface Row extends Invoice {
  schoolName: string;
  demo: boolean;
  note: string | null;
  /** Factura de ARCA de la cuenta (si se pidió), en el entorno del emisor de SRV. */
  fiscal: FiscalSummary | null;
  /** Por qué todavía no se puede emitir (null = se puede, o ya está autorizada). */
  fiscalBlocker: string | null;
  /** Última transferencia que informó el colegio. */
  transfer: InvoiceTransfer | null;
}
interface InvoicesResponse {
  today: string;
  invoices: Row[];
  arca: { ready: boolean; blocker: string | null; environment: 'HOMOLOGACION' | 'PRODUCCION' | null; hasAccount: boolean };
  totals: { pending: number; overdue: number; overdueCount: number; paidThisYear: number };
}

const days = (n: number) => `${n} ${n === 1 ? 'día' : 'días'}`;
/** Mismo cálculo que la API: interés simple, proporcional a los días (un mes = 30 días). */
const interestOn = (inv: Invoice, paidAt: string) => {
  const late = Math.max(0, Math.round((Date.parse(`${paidAt}T00:00:00Z`) - Date.parse(`${inv.dueDate}T00:00:00Z`)) / 86_400_000));
  return { late, interest: Math.round(inv.amount * inv.lateRateMonthly * late / 30) / 100 };
};
const num = (v: string) => (v.trim() === '' ? null : Number(v.replace(',', '.')));

const useInvoiceAction = (onDone?: () => void) => {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (a: { method: 'POST' | 'PATCH'; path: string; body?: unknown; ok: string }) => apiSend(a.method, a.path, a.body ?? {}).then(() => a.ok),
    onSuccess: (ok) => {
      ['platform-invoices', 'billing-invoices', 'billing-invoice'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      toast(ok);
      onDone?.();
    },
    onError: (e: Error) => toast(e.message, true),
  });
};

/** Registrar el pago: fecha en que entró la transferencia, interés (se puede perdonar) y número de factura. */
const PayForm = ({ inv, today, onDone }: { inv: Row; today: string; onDone: () => void }) => {
  const [paidAt, setPaidAt] = useState(today);
  const [interest, setInterest] = useState<string | null>(null);
  const [fiscalNumber, setFiscalNumber] = useState(inv.fiscalNumber ?? '');
  const [note, setNote] = useState(inv.note ?? '');
  const act = useInvoiceAction(onDone);
  const calc = interestOn(inv, paidAt);
  const charged = interest === null ? calc.interest : num(interest) ?? 0;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    act.mutate({ method: 'POST', path: `/platform/invoices/${inv.id}/pay`, body: { paidAt, interestAmount: charged, fiscalNumber: fiscalNumber.trim() || null, note: note.trim() || null }, ok: 'Pago registrado' });
  };
  return (
    <form className="stack" onSubmit={submit}>
      <p className="small">{inv.schoolName} · cuenta de {monthName(inv.cycle)} · {ars(inv.amount)} · venció el {fmtDate(inv.dueDate)}</p>
      <Field label="Fecha en que entró el pago"><input className="input" type="date" required max={today} value={paidAt} onChange={(e) => (setPaidAt(e.target.value), setInterest(null))} /></Field>
      <Field label="Interés por mora" hint={calc.late ? `${days(calc.late)} de atraso al ${inv.lateRateMonthly}% mensual: ${ars(calc.interest)}. Poné 0 para perdonarlo.` : 'Pagó en término: sin interés.'}>
        <input className="input" inputMode="decimal" value={interest ?? String(calc.interest)} onChange={(e) => setInterest(e.target.value)} />
      </Field>
      <Field label="Número de factura de ARCA (opcional)" hint="El colegio lo ve en su cuenta."><input className="input" maxLength={40} placeholder="C 00001-00000012" value={fiscalNumber} onChange={(e) => setFiscalNumber(e.target.value)} /></Field>
      <Field label="Nota interna (opcional)"><input className="input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <div className="alert alert-info small"><Info size={18} /><div>Total cobrado: <b>{ars(inv.amount + charged)}</b>. Al guardar, el colegio recibe el aviso de pago registrado.</div></div>
      <div className="row">
        <button type="button" className="btn btn-ghost" onClick={onDone}>Cancelar</button>
        <button className="btn btn-accent grow" disabled={act.isPending}>{act.isPending ? 'Guardando…' : 'Registrar pago'}</button>
      </div>
    </form>
  );
};

/** Editar sin cerrar la cuenta: prórroga del vencimiento, número de factura y nota. */
const EditForm = ({ inv, onDone }: { inv: Row; onDone: () => void }) => {
  const [dueDate, setDueDate] = useState(inv.dueDate);
  const [fiscalNumber, setFiscalNumber] = useState(inv.fiscalNumber ?? '');
  const [note, setNote] = useState(inv.note ?? '');
  const act = useInvoiceAction(onDone);
  const open = inv.state === 'PENDING' || inv.state === 'OVERDUE';
  const submit = (e: FormEvent) => {
    e.preventDefault();
    act.mutate({ method: 'PATCH', path: `/platform/invoices/${inv.id}`, body: { ...(open && dueDate !== inv.dueDate ? { dueDate } : {}), fiscalNumber: fiscalNumber.trim() || null, note: note.trim() || null }, ok: 'Cuenta actualizada' });
  };
  return (
    <form className="stack" onSubmit={submit}>
      <p className="small">{inv.schoolName} · cuenta de {monthName(inv.cycle)} · {ars(inv.amount)}</p>
      {open && <Field label="Vencimiento" hint="Cambiarlo es dar una prórroga: el interés se cuenta desde la fecha nueva."><input className="input" type="date" required value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></Field>}
      <Field label="Número de factura de ARCA" hint="El colegio lo ve en su cuenta."><input className="input" maxLength={40} placeholder="C 00001-00000012" value={fiscalNumber} onChange={(e) => setFiscalNumber(e.target.value)} /></Field>
      <Field label="Nota interna"><input className="input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <div className="row">
        <button type="button" className="btn btn-ghost" onClick={onDone}>Cancelar</button>
        <button className="btn btn-accent grow" disabled={act.isPending}>{act.isPending ? 'Guardando…' : 'Guardar'}</button>
      </div>
    </form>
  );
};

/** Transferencia que informó el colegio: ver el comprobante y confirmar que entró (la cuenta pasa a pagada) o rechazarla. */
const TransferForm = ({ inv, transfer, onDone }: { inv: Row; transfer: InvoiceTransfer; onDone: () => void }) => {
  const toast = useToast();
  const calc = interestOn(inv, transfer.paidOn);
  const [interest, setInterest] = useState(String(calc.interest));
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const act = useInvoiceAction(onDone);
  const charged = num(interest) ?? 0;
  const expected = Math.round((inv.amount + charged) * 100) / 100;
  const diff = Math.round((transfer.amount - expected) * 100) / 100;
  const file = useMutation({
    mutationFn: () => apiGet<{ url: string }>(`/platform/invoice-payments/${transfer.id}/file`),
    onSuccess: (r) => void window.open(r.url, '_blank', 'noopener'),
    onError: (e: Error) => toast(e.message, true),
  });
  return (
    <div className="stack">
      <p className="small" style={{ margin: 0 }}>{inv.schoolName} · cuenta de {monthName(inv.cycle)} · {ars(inv.amount)} · venció el {fmtDate(inv.dueDate)}</p>
      <div className="card card-pad stack" style={{ gap: 4 }}>
        <div className="row-between small"><span>Monto informado</span><b style={{ fontSize: 18 }}>{ars(transfer.amount)}</b></div>
        <div className="row-between small"><span>Fecha de la transferencia</span><b>{fmtDate(transfer.paidOn)}</b></div>
        {transfer.operationNumber && <div className="row-between small"><span>Número de operación</span><b style={{ fontFamily: 'ui-monospace, monospace' }}>{transfer.operationNumber}</b></div>}
        <div className="row-between small"><span>Informó</span><span>{transfer.reportedBy ?? 'El colegio'} · {fmtDate(transfer.createdAt)}</span></div>
        {transfer.note && <div className="small muted" style={{ overflowWrap: 'anywhere' }}>«{transfer.note}»</div>}
        {transfer.hasFile && <button type="button" className="btn btn-sm" style={{ alignSelf: 'flex-start', marginTop: 6 }} disabled={file.isPending} onClick={() => file.mutate()}><Paperclip size={14} /> {file.isPending ? 'Abriendo…' : 'Ver el comprobante'}</button>}
      </div>
      {rejecting ? (
        <form className="stack" onSubmit={(e) => (e.preventDefault(), act.mutate({ method: 'POST', path: `/platform/invoice-payments/${transfer.id}/reject`, body: { reason: reason.trim() }, ok: 'Transferencia rechazada: el colegio recibe el aviso' }))}>
          <Field label="Motivo del rechazo" hint="Lo lee el colegio. Ej: no figura en la cuenta, el monto no coincide."><textarea className="input" rows={2} required minLength={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <div className="row">
            <button type="button" className="btn btn-ghost" onClick={() => setRejecting(false)}>Volver</button>
            <button className="btn grow" style={{ color: 'var(--danger)' }} disabled={act.isPending}>{act.isPending ? 'Guardando…' : 'Rechazar la transferencia'}</button>
          </div>
        </form>
      ) : (
        <form className="stack" onSubmit={(e) => (e.preventDefault(), act.mutate({ method: 'POST', path: `/platform/invoice-payments/${transfer.id}/approve`, body: { interestAmount: charged }, ok: 'Pago confirmado' }))}>
          <Field label="Interés por mora" hint={calc.late ? `${days(calc.late)} de atraso a la fecha de la transferencia, al ${inv.lateRateMonthly}% mensual: ${ars(calc.interest)}. Poné 0 para perdonarlo.` : 'Transfirió en término: sin interés.'}>
            <input className="input" inputMode="decimal" value={interest} onChange={(e) => setInterest(e.target.value)} />
          </Field>
          <div className={`alert ${Math.abs(diff) >= 1 ? 'alert-warn' : 'alert-info'} small`}>
            <Info size={18} />
            <div>
              Corresponde cobrar <b>{ars(expected)}</b>.{' '}
              {Math.abs(diff) >= 1 ? <>El colegio informó {ars(Math.abs(diff))} {diff > 0 ? 'de más' : 'de menos'}. </> : 'Coincide con lo informado. '}
              Confirmá solo después de ver la plata en la cuenta: la cuenta queda pagada con fecha {fmtDate(transfer.paidOn)}.
            </div>
          </div>
          <div className="row">
            <button type="button" className="btn btn-ghost" style={{ color: 'var(--danger)' }} onClick={() => setRejecting(true)}>Rechazar</button>
            <button className="btn btn-accent grow" disabled={act.isPending}>{act.isPending ? 'Guardando…' : 'Confirmar que entró'}</button>
          </div>
        </form>
      )}
    </div>
  );
};

/** Estado de la factura de ARCA de una cuenta, con lo que se puede hacer. */
const FiscalLine = ({ inv, busy, issue }: { inv: Row; busy: boolean; issue: (inv: Row) => void }) => {
  const f = inv.fiscal;
  if (inv.state === 'CANCELLED' && !f) return null;
  if (f?.status === 'AUTHORIZED')
    return (
      <div className="xs row" style={{ gap: 6 }}>
        <Link to={`/plataforma/facturas/${f.id}`} className="row" style={{ gap: 4 }}><FileText size={13} /> {f.label} {f.number?.slice(2)}</Link>
        {f.environment === 'HOMOLOGACION' && <Badge tone="warn">De prueba</Badge>}
      </div>
    );
  if (f)
    return (
      <div className="xs stack" style={{ gap: 2 }}>
        <span style={{ color: 'var(--danger)', overflowWrap: 'anywhere' }}>{f.inDoubt ? 'ARCA no respondió' : 'ARCA no autorizó la factura'}{f.message ? `: ${f.message}` : ''}</span>
        <button className="btn btn-sm" style={{ alignSelf: 'flex-start' }} disabled={busy} onClick={() => issue(inv)}><RotateCcw size={13} /> Reintentar la factura</button>
      </div>
    );
  if (inv.fiscalNumber) return <div className="xs muted">Factura {inv.fiscalNumber} (cargada a mano)</div>;
  if (inv.demo) return null;
  if (inv.fiscalBlocker) return <div className="xs" style={{ color: 'var(--warn)' }}>Factura pendiente de emitir: {inv.fiscalBlocker}</div>;
  return <button className="btn btn-sm" style={{ marginTop: 2 }} disabled={busy} onClick={() => issue(inv)}><Send size={13} /> Emitir la factura en ARCA</button>;
};

/** Cuentas mensuales de todos los colegios: qué falta cobrar, qué está en mora y qué ya entró. */
export const PlatformInvoices = () => {
  const qc = useQueryClient();
  const toast = useToast();
  const [scope, setScope] = useState<'open' | 'all'>('open');
  const [sheet, setSheet] = useState<{ kind: 'pay' | 'edit' | 'transfer'; inv: Row } | null>(null);
  const q = useQuery({ queryKey: ['platform-invoices', scope], queryFn: () => apiGet<InvoicesResponse>(`/platform/invoices?scope=${scope}`) });
  const act = useInvoiceAction();
  const d = q.data;
  const post = (inv: Row, action: 'cancel' | 'reopen' | 'recalculate', ok: string) => act.mutate({ method: 'POST', path: `/platform/invoices/${inv.id}/${action}`, ok });
  const fiscal = useMutation({
    mutationFn: (inv: Row) => apiSend<FiscalSummary>('POST', `/platform/invoices/${inv.id}/fiscal`),
    onSuccess: (f) => {
      ['platform-invoices', 'billing-invoices'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      if (f.status === 'AUTHORIZED') toast(`${f.label} ${f.number ?? ''} autorizada${f.environment === 'HOMOLOGACION' ? ' (de prueba)' : ''}`);
      else toast(f.message ? `ARCA no la autorizó: ${f.message}` : 'ARCA no la autorizó.', true);
    },
    onError: (e: Error) => (qc.invalidateQueries({ queryKey: ['platform-invoices'] }), toast(e.message, true)),
  });
  const issue = (inv: Row) =>
    (d?.arca.environment === 'HOMOLOGACION' || inv.fiscal || window.confirm(`¿Emitir en ARCA la factura de ${monthName(inv.cycle)} de ${inv.schoolName} por ${ars(inv.amount)}? Una vez autorizada no se puede borrar.`)) && fiscal.mutate(inv);
  const reported = d?.invoices.filter((i) => i.transfer?.status === 'PENDING' && (i.state === 'PENDING' || i.state === 'OVERDUE')) ?? [];

  return (
    <section className="stack">
      <div className="row-between wrap">
        <h2 className="h2">Cuentas mensuales</h2>
        <Chips value={scope} onChange={setScope} items={[{ value: 'open', label: 'Pendientes y este año' }, { value: 'all', label: 'Todas' }]} />
      </div>
      {q.error && <ErrorBox error={q.error} retry={() => q.refetch()} />}
      {!d && !q.error && <Skeleton count={2} h={70} />}
      {d && (
        <>
          <div className="grid grid-2 grid-4">
            <Card><div className="stat" style={{ padding: 0 }}><div className="value">{ars(d.totals.pending)}</div><div className="label">Por cobrar, en término</div></div></Card>
            <Card><div className="stat" style={{ padding: 0 }}><div className="value" style={d.totals.overdueCount ? { color: 'var(--danger)' } : undefined}>{ars(d.totals.overdue)}</div><div className="label">En mora, con interés ({d.totals.overdueCount})</div></div></Card>
            <Card><div className="stat" style={{ padding: 0 }}><div className="value">{ars(d.totals.paidThisYear)}</div><div className="label">Cobrado este año</div></div></Card>
          </div>
          {!!reported.length && (
            <div className="alert alert-warn small">
              <AlertTriangle size={18} />
              <div className="stack" style={{ gap: 6 }}>
                <b>{reported.length === 1 ? 'Un colegio informó una transferencia' : `${reported.length} colegios informaron una transferencia`}: revisá que haya entrado y confirmala.</b>
                {reported.map((inv) => (
                  <div key={inv.id} className="row-between wrap" style={{ gap: 8 }}>
                    <span>{inv.schoolName} · {monthName(inv.cycle)} · {ars(inv.transfer!.amount)} del {fmtDate(inv.transfer!.paidOn, { day: 'numeric', month: 'short' })}</span>
                    <button className="btn btn-sm btn-accent" onClick={() => setSheet({ kind: 'transfer', inv })}>Revisar</button>
                  </div>
                ))}
              </div>
            </div>
          )}
          {!d.arca.ready && (
            <div className="alert alert-info small">
              <Info size={18} />
              <div>La factura de ARCA no se emite sola: {d.arca.blocker} Se configura en <Link to="/plataforma/arca">ARCA y cobro</Link>. Mientras tanto podés cargar el número a mano en cada cuenta.</div>
            </div>
          )}
          {d.arca.ready && d.arca.environment === 'HOMOLOGACION' && (
            <div className="alert alert-warn small">
              <FlaskConical size={18} />
              <div>ARCA está en homologación: las facturas que se emiten son de prueba, los colegios no las ven y no reemplazan a la real. Cuando esté probado, pasá el emisor a producción en <Link to="/plataforma/arca">ARCA y cobro</Link>.</div>
            </div>
          )}
          {!d.arca.hasAccount && (
            <div className="alert alert-info small">
              <Info size={18} />
              <div>Todavía no cargaste la cuenta donde transfieren los colegios: ven el texto de su acuerdo. Cargala en <Link to="/plataforma/arca">ARCA y cobro</Link> para que tengan el alias y el CBU con botón de copiar.</div>
            </div>
          )}
          {!d.invoices.length && (
            <div className="alert alert-info small">
              <Info size={18} />
              <div>Todavía no hay cuentas. Se emiten solas el día 1 de cada mes para los colegios cuyo acuerdo tiene activada la cuenta mensual (Plataforma → Colegios → Acuerdos).</div>
            </div>
          )}
          {!!d.invoices.length && (
            <div className="table-wrap card">
              <table className="table">
                <thead><tr><th>Colegio</th><th>Mes</th><th>Estado</th><th>Vence</th><th style={{ textAlign: 'right' }}>Importe</th><th /></tr></thead>
                <tbody>
                  {d.invoices.map((inv) => {
                    const open = inv.state === 'PENDING' || inv.state === 'OVERDUE';
                    return (
                      <tr key={inv.id} style={inv.state === 'CANCELLED' ? { opacity: 0.6 } : undefined}>
                        <td>
                          <span style={{ fontWeight: 600 }}>{inv.schoolName}</span> {inv.demo && <Badge tone="warn">Demo</Badge>}
                          <div className="xs muted">{inv.people} personas{inv.note ? ` · ${inv.note}` : ''}</div>
                          <FiscalLine inv={inv} busy={fiscal.isPending} issue={issue} />
                        </td>
                        <td className="small" style={{ textTransform: 'capitalize' }}>{monthName(inv.cycle)}</td>
                        <td className="small">
                          <Badge tone={STATE[inv.state].tone}>{STATE[inv.state].label}</Badge>
                          {inv.state === 'OVERDUE' && <div className="xs" style={{ color: 'var(--danger)' }}>{days(inv.daysLate)} de atraso</div>}
                          {inv.state === 'PAID' && inv.paidAt && <div className="xs muted">el {fmtDate(inv.paidAt, { day: 'numeric', month: 'short' })}</div>}
                          {open && inv.transfer?.status === 'PENDING' && <div className="xs" style={{ color: 'var(--accent)', fontWeight: 700 }}>Transferencia informada</div>}
                          {open && inv.transfer?.status === 'REJECTED' && <div className="xs muted">Transferencia rechazada</div>}
                        </td>
                        <td className="small">{fmtDate(inv.dueDate, { day: 'numeric', month: 'short' })}</td>
                        <td style={{ textAlign: 'right', fontWeight: 700 }}>
                          {ars(inv.state === 'CANCELLED' ? inv.amount : inv.totalDue)}
                          {inv.interest > 0 && <div className="xs muted">{ars(inv.amount)} + {ars(inv.interest)} de interés</div>}
                        </td>
                        <td>
                          <div className="row wrap" style={{ justifyContent: 'flex-end', gap: 4 }}>
                            {open && inv.transfer?.status === 'PENDING' && <button className="btn btn-sm btn-accent" onClick={() => setSheet({ kind: 'transfer', inv })}><Paperclip size={14} /> Revisar transferencia</button>}
                            {open && inv.transfer?.status !== 'PENDING' && <button className="btn btn-sm btn-accent" onClick={() => setSheet({ kind: 'pay', inv })}><CheckCircle2 size={14} /> Registrar pago</button>}
                            {inv.state !== 'CANCELLED' && <button className="btn btn-sm btn-ghost" title="Vencimiento, factura y nota" onClick={() => setSheet({ kind: 'edit', inv })}><Pencil size={14} /></button>}
                            {open && <button className="btn btn-sm btn-ghost" title="Recalcular con el acuerdo de hoy" disabled={act.isPending} onClick={() => window.confirm(`¿Recalcular la cuenta de ${inv.schoolName} con el acuerdo y las personas como están hoy?`) && post(inv, 'recalculate', 'Cuenta recalculada')}><Calculator size={14} /></button>}
                            {open && <button className="btn btn-sm btn-ghost" title="Anular" style={{ color: 'var(--danger)' }} disabled={act.isPending} onClick={() => window.confirm(`¿Anular la cuenta de ${monthName(inv.cycle)} de ${inv.schoolName}? El colegio deja de verla.`) && post(inv, 'cancel', 'Cuenta anulada')}><Ban size={14} /></button>}
                            {!open && <button className="btn btn-sm btn-ghost" title="Volver a pendiente" disabled={act.isPending} onClick={() => window.confirm(`¿Volver a dejar pendiente la cuenta de ${monthName(inv.cycle)} de ${inv.schoolName}?`) && post(inv, 'reopen', 'La cuenta volvió a pendiente')}><RotateCcw size={14} /></button>}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      <Sheet open={!!sheet} onClose={() => setSheet(null)} title={sheet?.kind === 'pay' ? 'Registrar pago' : sheet?.kind === 'transfer' ? 'Transferencia informada' : 'Editar cuenta'}>
        {sheet?.kind === 'transfer' && sheet.inv.transfer && <TransferForm inv={sheet.inv} transfer={sheet.inv.transfer} onDone={() => setSheet(null)} />}
        {sheet?.kind === 'pay' && d && <PayForm inv={sheet.inv} today={d.today} onDone={() => setSheet(null)} />}
        {sheet?.kind === 'edit' && <EditForm inv={sheet.inv} onDone={() => setSheet(null)} />}
      </Sheet>
    </section>
  );
};
