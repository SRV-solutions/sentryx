import { FormEvent, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, RotateCcw, Ban, Calculator, Pencil, Info } from 'lucide-react';
import { apiGet, apiSend } from '../../lib/api';
import { Badge, Card, Chips, ErrorBox, Field, Sheet, Skeleton, fmtDate, useToast } from '../../ui';
import { STATE, ars, monthName, type Invoice } from '../school/SchoolInvoices';

interface Row extends Invoice { schoolName: string; demo: boolean; note: string | null }
interface InvoicesResponse {
  today: string;
  invoices: Row[];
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

/** Cuentas mensuales de todos los colegios: qué falta cobrar, qué está en mora y qué ya entró. */
export const PlatformInvoices = () => {
  const [scope, setScope] = useState<'open' | 'all'>('open');
  const [sheet, setSheet] = useState<{ kind: 'pay' | 'edit'; inv: Row } | null>(null);
  const q = useQuery({ queryKey: ['platform-invoices', scope], queryFn: () => apiGet<InvoicesResponse>(`/platform/invoices?scope=${scope}`) });
  const act = useInvoiceAction();
  const d = q.data;
  const post = (inv: Row, action: 'cancel' | 'reopen' | 'recalculate', ok: string) => act.mutate({ method: 'POST', path: `/platform/invoices/${inv.id}/${action}`, ok });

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
                          <div className="xs muted">{inv.people} personas{inv.fiscalNumber ? ` · Factura ${inv.fiscalNumber}` : open ? ' · falta la factura de ARCA' : ''}{inv.note ? ` · ${inv.note}` : ''}</div>
                        </td>
                        <td className="small" style={{ textTransform: 'capitalize' }}>{monthName(inv.cycle)}</td>
                        <td className="small">
                          <Badge tone={STATE[inv.state].tone}>{STATE[inv.state].label}</Badge>
                          {inv.state === 'OVERDUE' && <div className="xs" style={{ color: 'var(--danger)' }}>{days(inv.daysLate)} de atraso</div>}
                          {inv.state === 'PAID' && inv.paidAt && <div className="xs muted">el {fmtDate(inv.paidAt, { day: 'numeric', month: 'short' })}</div>}
                        </td>
                        <td className="small">{fmtDate(inv.dueDate, { day: 'numeric', month: 'short' })}</td>
                        <td style={{ textAlign: 'right', fontWeight: 700 }}>
                          {ars(inv.state === 'CANCELLED' ? inv.amount : inv.totalDue)}
                          {inv.interest > 0 && <div className="xs muted">{ars(inv.amount)} + {ars(inv.interest)} de interés</div>}
                        </td>
                        <td>
                          <div className="row wrap" style={{ justifyContent: 'flex-end', gap: 4 }}>
                            {open && <button className="btn btn-sm btn-accent" onClick={() => setSheet({ kind: 'pay', inv })}><CheckCircle2 size={14} /> Registrar pago</button>}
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
      <Sheet open={!!sheet} onClose={() => setSheet(null)} title={sheet?.kind === 'pay' ? 'Registrar pago' : 'Editar cuenta'}>
        {sheet?.kind === 'pay' && d && <PayForm inv={sheet.inv} today={d.today} onDone={() => setSheet(null)} />}
        {sheet?.kind === 'edit' && <EditForm inv={sheet.inv} onDone={() => setSheet(null)} />}
      </Sheet>
    </section>
  );
};
