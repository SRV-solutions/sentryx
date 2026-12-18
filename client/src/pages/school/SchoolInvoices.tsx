import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CalendarClock, CheckCircle2, AlertTriangle, Info, ChevronDown, ChevronUp, Copy } from 'lucide-react';
import { apiGet } from '../../lib/api';
import { Badge, Card, Skeleton, fmtDate, useToast } from '../../ui';
import { CATEGORY_LABELS, type Category } from '../../school/types';
import { type ContractCharge } from '../../school/contracts';

export type InvoiceState = 'PENDING' | 'OVERDUE' | 'PAID' | 'CANCELLED';

export interface Invoice {
  id: number;
  schoolId: number;
  /** Mes que se paga ('AAAA-MM'). */
  cycle: string;
  /** Mes cuyas personas con acceso se contaron. */
  basisCycle: string;
  people: number;
  amount: number;
  detail: { charge: ContractCharge; byCategory: Record<Category, number> };
  issuedAt: string;
  dueDate: string;
  lateRateMonthly: number;
  paymentInfo: string | null;
  state: InvoiceState;
  daysToDue: number | null;
  daysLate: number;
  interest: number;
  /** Lo que hay que pagar hoy (o lo que se pagó). */
  totalDue: number;
  paidAt: string | null;
  fiscalNumber: string | null;
}

interface InvoicesResponse {
  today: string;
  currentCycle: string;
  invoices: Invoice[];
  terms: { dueDay: number; lateRateMonthly: number; billedMonths: number[] | null; billsThisMonth: boolean; paymentInfo: string | null } | null;
}

interface Line { userId: number; name: string; login: string; category: Category; amount: number }

export const ars = (n: number) => n.toLocaleString('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 });
export const monthName = (c: string) => new Date(`${c}-15T12:00:00`).toLocaleDateString('es-AR', { month: 'long', year: 'numeric' });
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

/** [3,4,5,6,7,8,9,10,11,12] → "de marzo a diciembre" */
export const billedMonthsLabel = (months: number[] | null) => {
  if (!months?.length || months.length === 12) return 'todos los meses';
  const sorted = [...months].sort((a, b) => a - b);
  const consecutive = sorted.every((m, i) => !i || m === sorted[i - 1] + 1);
  return consecutive && sorted.length > 1 ? `de ${MONTHS[sorted[0] - 1]} a ${MONTHS[sorted[sorted.length - 1] - 1]}` : sorted.map((m) => MONTHS[m - 1]).join(', ');
};

export const STATE: Record<InvoiceState, { label: string; tone: 'ok' | 'warn' | 'danger' | 'info' | undefined }> = {
  PENDING: { label: 'Pendiente', tone: 'info' },
  OVERDUE: { label: 'Vencida', tone: 'danger' },
  PAID: { label: 'Pagada', tone: 'ok' },
  CANCELLED: { label: 'Anulada', tone: undefined },
};

const days = (n: number) => `${n} ${n === 1 ? 'día' : 'días'}`;

/** Cómo se llega al importe: el mismo cálculo del acuerdo, con las personas del mes anterior. */
const Breakdown = ({ inv }: { inv: Invoice }) => {
  const c = inv.detail.charge;
  const [open, setOpen] = useState(false);
  const lines = useQuery({ queryKey: ['billing-invoice', inv.id], queryFn: () => apiGet<{ lines: Line[] }>(`/school/billing/invoices/${inv.id}`), enabled: open });
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="row-between small">
        <span>{c.pricingMode === 'FLAT' ? 'Monto fijo mensual' : `${Math.min(c.people, c.maxPeople ?? c.people)} personas × ${ars(c.pricePerPerson ?? 0)}`}</span>
        <b>{ars(c.base)}</b>
      </div>
      {c.extraPeopleAmount > 0 && <div className="row-between small"><span>{c.extraPeople} personas por encima del tope × {ars(c.extraPersonPrice ?? 0)}</span><b>{ars(c.extraPeopleAmount)}</b></div>}
      {c.extraStudentsAmount > 0 && <div className="row-between small"><span>{c.extraStudents} alumnos por encima del tope × {ars(c.extraStudentPrice ?? 0)}</span><b>{ars(c.extraStudentsAmount)}</b></div>}
      {c.upgradesAmount > 0 && <div className="row-between small"><span>Personas con un plan superior al incluido</span><b>{ars(c.upgradesAmount)}</b></div>}
      {inv.interest > 0 && <div className="row-between small" style={{ color: 'var(--danger)' }}><span>Interés por {days(inv.daysLate)} de atraso ({inv.lateRateMonthly}% mensual)</span><b>{ars(inv.interest)}</b></div>}
      <p className="xs muted">
        Se cuentan las {inv.people} personas que tuvieron acceso en {monthName(inv.basisCycle)}:{' '}
        {(Object.keys(inv.detail.byCategory) as Category[]).filter((k) => inv.detail.byCategory[k]).map((k) => `${inv.detail.byCategory[k]} ${CATEGORY_LABELS[k].split(' /')[0].toLowerCase()}`).join(' · ')}.
      </p>
      <button type="button" className="btn btn-sm btn-ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setOpen(!open)}>
        {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />} {open ? 'Ocultar las personas contadas' : 'Ver las personas contadas'}
      </button>
      {open && !lines.data && <Skeleton count={1} h={60} />}
      {open && lines.data && (
        <div className="table-wrap" style={{ maxHeight: 320, overflow: 'auto' }}>
          <table className="table">
            <thead><tr><th>Persona</th><th>Categoría</th></tr></thead>
            <tbody>
              {lines.data.lines.map((l) => (
                <tr key={l.userId}><td>{l.name}{l.login && <div className="xs muted">{l.login}</div>}</td><td className="small">{CATEGORY_LABELS[l.category].split(' /')[0]}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

const PaymentInfo = ({ text }: { text: string }) => {
  const toast = useToast();
  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="row-between">
        <div className="small" style={{ fontWeight: 700 }}>Datos para transferir</div>
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => navigator.clipboard?.writeText(text).then(() => toast('Datos copiados'), () => toast('No se pudo copiar', true))}><Copy size={14} /> Copiar</button>
      </div>
      <div className="small" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{text}</div>
    </div>
  );
};

/** La cuenta que está para pagar: importe, hasta cuándo y qué pasa si se atrasa. */
const DueCard = ({ inv, demo }: { inv: Invoice; demo?: boolean }) => {
  const overdue = inv.state === 'OVERDUE';
  return (
    <Card>
      <div className="stack" style={{ gap: 12 }}>
        <div className="row-between wrap">
          <h2 className="h3 row">{overdue ? <AlertTriangle size={18} color="var(--danger)" /> : <CalendarClock size={18} />} Cuenta de {monthName(inv.cycle)}</h2>
          <Badge tone={STATE[inv.state].tone}>{overdue ? `Vencida hace ${days(inv.daysLate)}` : STATE[inv.state].label}</Badge>
        </div>
        <div>
          <div className="small muted">{overdue ? 'Total a pagar hoy, con interés' : 'Total a pagar'}</div>
          <div style={{ fontSize: 34, fontWeight: 900, lineHeight: 1.15, color: overdue ? 'var(--danger)' : undefined }}>{ars(inv.totalDue)}</div>
          <div className="small">
            {overdue ? (
              <>Venció el <b>{fmtDate(inv.dueDate)}</b>. Importe original {ars(inv.amount)} + {ars(inv.interest)} de interés.</>
            ) : (
              <>Vence el <b>{fmtDate(inv.dueDate, { weekday: 'long', day: 'numeric', month: 'long' })}</b>{inv.daysToDue === 0 ? ' (hoy)' : inv.daysToDue !== null ? ` · ${inv.daysToDue === 1 ? 'falta 1 día' : `faltan ${inv.daysToDue} días`}` : ''}.</>
            )}
          </div>
        </div>
        {demo && <div className="alert alert-warn small"><Info size={18} /><div>Colegio de demostración: esta cuenta es un ejemplo y no se cobra.</div></div>}
        <div className={`alert ${overdue ? 'alert-danger' : 'alert-info'} small`}>
          <Info size={18} />
          <div>
            {overdue
              ? <>La cuenta está en mora. Suma un interés del <b>{inv.lateRateMonthly}% mensual</b>, proporcional a los días de atraso: el total sube cada día hasta que se registre el pago.</>
              : <>Pagando hasta el vencimiento no hay recargo. Después suma un interés del <b>{inv.lateRateMonthly}% mensual</b>, proporcional a los días de atraso (un mes entero de atraso son {ars(inv.amount * inv.lateRateMonthly / 100)}).</>}
          </div>
        </div>
        <Breakdown inv={inv} />
        {inv.paymentInfo && <PaymentInfo text={inv.paymentInfo} />}
        <p className="xs muted">
          Esta cuenta es el aviso de pago. La factura (el comprobante fiscal) la emite SRV aparte{inv.fiscalNumber ? <>: es la <b>{inv.fiscalNumber}</b></> : ''}. Cuando SRV registra la transferencia, la cuenta pasa a pagada.
        </p>
      </div>
    </Card>
  );
};

/**
 * Cuentas mensuales del colegio con Sentryx: la que está para pagar (con vencimiento y mora) y las anteriores.
 * No muestra nada si el acuerdo no tiene activada la cuenta mensual.
 */
export const SchoolInvoices = ({ demo }: { demo?: boolean }) => {
  const q = useQuery({ queryKey: ['billing-invoices'], queryFn: () => apiGet<InvoicesResponse>('/school/billing/invoices') });
  const d = q.data;
  if (!d || (!d.terms && !d.invoices.length)) return null;
  const open = d.invoices.filter((i) => i.state === 'PENDING' || i.state === 'OVERDUE');
  const closed = d.invoices.filter((i) => i.state === 'PAID');
  return (
    <section className="stack">
      <h2 className="h2">Para pagar</h2>
      {open.map((inv) => <DueCard key={inv.id} inv={inv} demo={demo} />)}
      {!open.length && (
        <div className="alert alert-ok small">
          <CheckCircle2 size={18} />
          <div>
            <b>No hay nada para pagar.</b>{' '}
            {d.terms
              ? d.terms.billsThisMonth
                ? 'La cuenta de este mes está al día.'
                : `Este mes no se factura: el acuerdo cobra ${billedMonthsLabel(d.terms.billedMonths)}. La plataforma sigue funcionando igual.`
              : ''}
          </div>
        </div>
      )}
      {d.terms && (
        <p className="xs muted">
          Cómo se cobra: la cuenta de cada mes aparece acá el día 1, calculada con las personas que tuvieron acceso el mes anterior. Se factura {billedMonthsLabel(d.terms.billedMonths)}, vence el día {d.terms.dueDay} y
          después del vencimiento suma un interés del {d.terms.lateRateMonthly}% mensual, proporcional a los días de atraso.
        </p>
      )}
      {!!closed.length && (
        <div className="table-wrap card">
          <table className="table">
            <thead><tr><th>Mes</th><th>Vencimiento</th><th>Pago</th><th>Factura</th><th style={{ textAlign: 'right' }}>Importe</th></tr></thead>
            <tbody>
              {closed.map((inv) => (
                <tr key={inv.id}>
                  <td style={{ textTransform: 'capitalize', fontWeight: 600 }}>{monthName(inv.cycle)}</td>
                  <td className="small">{fmtDate(inv.dueDate, { day: 'numeric', month: 'short' })}</td>
                  <td className="small"><Badge tone="ok">Pagada</Badge> {inv.paidAt && fmtDate(inv.paidAt, { day: 'numeric', month: 'short' })}{inv.daysLate > 0 && <span className="muted"> · {days(inv.daysLate)} de atraso</span>}</td>
                  <td className="small">{inv.fiscalNumber ?? '—'}</td>
                  <td style={{ textAlign: 'right', fontWeight: 700 }}>{ars(inv.totalDue)}{inv.interest > 0 && <div className="xs muted">incluye {ars(inv.interest)} de interés</div>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
