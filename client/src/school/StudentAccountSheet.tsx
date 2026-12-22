import { FormEvent, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, MessageCircle, Plus, QrCode, RotateCcw } from 'lucide-react';
import { apiGet, apiSend } from '../lib/api';
import { useSchool } from './SchoolContext';
import { Chips, ErrorBox, Field, Sheet, Skeleton, fmtDate, useToast } from '../ui';
import {
  ChargeBadge, FEE_KIND_LABELS, PAID_VIA_LABELS, TransferQr, invalidatePayments, money,
  type ChargeStatus, type FeeKind, type PaidVia, type PaymentAccount,
} from './payments';
import { debtBreakdown, debtMessage, waNumber, waUrl } from './debt';

interface AccountCharge {
  id: number; concept: string; kind: FeeKind; amount: number; dueDate: string; status: ChargeStatus;
  paidAt: string | null; paidVia: PaidVia | null; note: string | null; overdue: boolean;
}
interface Contact { userId: number; firstName: string; lastName: string; relationship: string; isPrimary: boolean; phone: string | null }
interface StudentAccount {
  student: { id: number; firstName: string; lastName: string; active: boolean; divisionId: number | null; division: string | null; level: string | null };
  contacts: Contact[];
  phonesHidden: boolean;
  charges: AccountCharge[];
  totals: { billed: number; paid: number; inReview: number; pending: number; overdue: number };
  today: string;
}

const parseAmount = (v: string) => Number(v.replace(/\./g, '').replace(',', '.'));
const KPI = { fontSize: 'clamp(16px, 4vw, 22px)', fontWeight: 900, whiteSpace: 'nowrap' } as const;
const dueLabel = (c: AccountCharge) =>
  c.status === 'PAID' && c.paidAt
    ? `Pagado el ${fmtDate(c.paidAt, { day: 'numeric', month: 'short' })}${c.paidVia ? ` · ${PAID_VIA_LABELS[c.paidVia]}` : ''}`
    : `${c.overdue ? 'Venció' : 'Vence'} el ${fmtDate(c.dueDate, { day: 'numeric', month: 'short' })}`;

/** Un cobro suelto para este alumno (una deuda anterior, un recargo, materiales): es una emisión de un solo alumno. */
const AddChargeForm = ({ studentId, today, onDone }: { studentId: number; today: string; onDone: () => void }) => {
  const qc = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState({ kind: 'CUOTA' as FeeKind, concept: '', amount: '', dueDate: today, notify: true });
  const [error, setError] = useState('');
  const amount = parseAmount(f.amount);
  const create = useMutation({
    mutationFn: () =>
      apiSend('POST', '/school/payments/batches', {
        concept: f.concept.trim(), kind: f.kind, amount, dueDate: f.dueDate, installments: 1, audience: { type: 'STUDENTS', ids: [studentId] }, notifyFamilies: f.notify,
      }),
    onSuccess: () => (invalidatePayments(qc), toast('Cobro agregado a la cuenta del alumno'), onDone()),
    onError: (e: Error) => setError(e.message),
  });
  const submit = (e: FormEvent) => (e.preventDefault(), setError(''), create.mutate());
  return (
    <form className="card card-pad stack" style={{ gap: 10 }} onSubmit={submit}>
      <b className="small">Agregar un cobro a este alumno</b>
      <div className="grid grid-2">
        <Field label="Tipo">
          <select className="select" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as FeeKind })}>
            {(Object.keys(FEE_KIND_LABELS) as FeeKind[]).map((k) => <option key={k} value={k}>{FEE_KIND_LABELS[k]}</option>)}
          </select>
        </Field>
        <Field label="Concepto" hint="Así lo ve la familia. Ej: Cuota de octubre 2026, Deuda de 2025.">
          <input className="input" required minLength={3} maxLength={120} value={f.concept} onChange={(e) => setF({ ...f, concept: e.target.value })} />
        </Field>
        <Field label="Monto"><input className="input" inputMode="decimal" required value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
        <Field label="Vencimiento" hint="Puede ser una fecha pasada si la deuda es anterior."><input className="input" type="date" required value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></Field>
      </div>
      <label className="row small" style={{ gap: 8, cursor: 'pointer' }}><input type="checkbox" checked={f.notify} onChange={(e) => setF({ ...f, notify: e.target.checked })} /> Avisar a la familia (plataforma y mail)</label>
      {error && <div className="alert alert-danger small">{error}</div>}
      <div className="row">
        <button type="button" className="btn btn-ghost" onClick={onDone}>Cancelar</button>
        <button className="btn btn-accent grow" disabled={create.isPending || !(amount > 0) || f.concept.trim().length < 3}>{create.isPending ? 'Agregando…' : 'Agregar cobro'}</button>
      </div>
    </form>
  );
};

/**
 * La cuenta de un alumno para quien cobra: lo facturado, lo pagado y lo que debe; registrar un pago (total o parcial)
 * y avisarle a la familia por WhatsApp con el mensaje ya escrito, o copiarlo para mandarlo a otro número.
 */
export const StudentAccountSheet = ({ studentId, canUpdate, canCreate, onClose }: { studentId: number; canUpdate: boolean; canCreate: boolean; onClose: () => void }) => {
  const qc = useQueryClient();
  const toast = useToast();
  const { session } = useSchool();
  const q = useQuery({ queryKey: ['payments-student-account', studentId], queryFn: () => apiGet<StudentAccount>(`/school/payments/students/${studentId}/account`) });
  const bank = useQuery({ queryKey: ['payments-account'], queryFn: () => apiGet<PaymentAccount | null>('/school/payments/account') });
  const [selected, setSelected] = useState<number[]>([]);
  const [amountText, setAmountText] = useState('');
  const [via, setVia] = useState<PaidVia>('CASH');
  const [note, setNote] = useState('');
  const [adding, setAdding] = useState(false);
  const [edited, setEdited] = useState<string | null>(null);
  const [contactId, setContactId] = useState<number | null>(null);
  const [showQr, setShowQr] = useState(false);

  const d = q.data;
  const b = useMemo(() => debtBreakdown(d?.charges ?? [], d?.today ?? ''), [d]);
  const generated = useMemo(
    () => (d ? debtMessage({ school: session?.school.name ?? 'el colegio', student: d.student, charges: d.charges, today: d.today, account: bank.data ?? null }) : ''),
    [d, bank.data, session?.school.name]
  );
  const message = edited ?? generated;

  const open = (d?.charges ?? []).filter((c) => c.status === 'PENDING' || c.status === 'IN_REVIEW');
  const closed = (d?.charges ?? []).filter((c) => c.status === 'PAID' || c.status === 'CANCELLED').reverse();
  const chosen = open.filter((c) => c.status === 'PENDING' && selected.includes(c.id));
  const chosenTotal = Math.round(chosen.reduce((s, c) => s + Math.round(c.amount * 100), 0)) / 100;
  const received = amountText.trim() ? parseAmount(amountText) : chosenTotal;
  const validAmount = received > 0 && received <= chosenTotal;
  const toggle = (id: number) => (setAmountText(''), setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id])));
  const dueIds = [...b.previous, ...b.current].map((c) => c.id);

  const pay = useMutation({
    mutationFn: () =>
      apiSend<{ paid: number; balance: { amount: number } | null }>('POST', `/school/payments/students/${studentId}/mark-paid`, {
        chargeIds: chosen.map((c) => c.id), amount: received, via, note: note.trim() || null,
      }),
    onSuccess: (r) => {
      invalidatePayments(qc);
      toast(r.balance ? `Pago parcial registrado: queda un saldo de ${money(r.balance.amount)}. Le avisamos a la familia.` : 'Pago registrado: le avisamos a la familia');
      setSelected([]); setAmountText(''); setNote(''); setEdited(null);
    },
    onError: (e: Error) => toast(e.message, true),
  });

  const contacts = d?.contacts ?? [];
  const contact = contacts.find((c) => c.userId === contactId) ?? contacts[0] ?? null;
  const number = waNumber(contact?.phone);
  const openWhatsApp = () => {
    if (!number || !message) return;
    // Siempre la misma pestaña: WhatsApp Web no se lleva bien con varias abiertas a la vez.
    const w = window.open(waUrl(number, message), 'sentryx-whatsapp');
    if (w) w.opener = null;
  };
  const copy = () => navigator.clipboard.writeText(message).then(() => toast('Mensaje copiado: pegalo en el chat que quieras'), () => toast('No se pudo copiar. Seleccioná el texto y copialo a mano.', true));

  const chargeRow = (c: AccountCharge) => (
    <label key={c.id} className="row" style={{ gap: 10, padding: '8px 0', borderTop: '1px solid var(--border)', cursor: canUpdate && c.status === 'PENDING' ? 'pointer' : 'default', opacity: c.status === 'CANCELLED' ? 0.6 : 1 }}>
      {canUpdate && c.status === 'PENDING' ? <input type="checkbox" checked={selected.includes(c.id)} onChange={() => toggle(c.id)} aria-label={`Registrar el pago de ${c.concept}`} /> : <span style={{ width: 16, flexShrink: 0 }} />}
      <span className="grow" style={{ minWidth: 0 }}>
        <span style={{ display: 'block', fontWeight: 700 }}>{c.concept}</span>
        <span className="xs muted">{FEE_KIND_LABELS[c.kind] ?? c.kind} · {c.status === 'CANCELLED' ? (c.note ?? 'Anulado') : dueLabel(c)}{c.status === 'PAID' && c.note ? ` · ${c.note}` : ''}</span>
      </span>
      <span className="stack" style={{ gap: 2, alignItems: 'flex-end' }}>
        <b>{money(c.amount)}</b>
        <ChargeBadge status={c.status} overdue={c.overdue} />
      </span>
    </label>
  );

  return (
    <Sheet open onClose={onClose} title={d ? `Cuenta de ${d.student.firstName} ${d.student.lastName}` : 'Cuenta del alumno'} size="xl">
      {q.error && <ErrorBox error={q.error} retry={() => q.refetch()} />}
      {!d && !q.error && <Skeleton count={3} h={80} />}
      {d && (
        <div className="grid grid-2" style={{ alignItems: 'start', gap: 20 }}>
          <div className="stack">
            <div className="small muted">
              {d.student.division ? `${d.student.division}${d.student.level ? ` · ${d.student.level}` : ''}` : 'Sin curso en el ciclo actual'}
              {d.student.active === false && ' · Dado de baja'} · <Link to={`/alumnos/${d.student.id}`} onClick={onClose}>Ver la ficha</Link>
            </div>
            <div className="grid grid-2 grid-4" style={{ gap: 8 }}>
              <div className="card card-pad"><div className="xs muted">Facturado</div><div style={KPI}>{money(d.totals.billed)}</div></div>
              <div className="card card-pad"><div className="xs muted">Pagado</div><div style={{ ...KPI, color: 'var(--ok)' }}>{money(d.totals.paid)}</div></div>
              <div className="card card-pad"><div className="xs muted">En revisión</div><div style={KPI}>{money(d.totals.inReview)}</div></div>
              <div className="card card-pad"><div className="xs muted">Debe</div><div style={{ ...KPI, color: d.totals.overdue ? 'var(--danger)' : undefined }}>{money(d.totals.pending)}</div></div>
            </div>
            {d.totals.pending > 0 && (
              <div className="small">
                {b.previousAmount > 0 && <>Meses anteriores: <b>{money(b.previousAmount)}</b> · </>}
                Este mes: <b>{money(b.currentAmount)}</b>
                {b.upcomingAmount > 0 && <> · Vence más adelante: <b>{money(b.upcomingAmount)}</b></>}
              </div>
            )}

            <div>
              <div className="row-between wrap">
                <h3 className="h3">Pendiente</h3>
                {canUpdate && dueIds.length > 0 && (
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => (setAmountText(''), setSelected(dueIds.every((id) => selected.includes(id)) ? [] : dueIds))}>
                    {dueIds.every((id) => selected.includes(id)) ? 'Desmarcar' : 'Marcar lo vencido y lo de este mes'}
                  </button>
                )}
              </div>
              {!open.length && <p className="small muted" style={{ margin: '6px 0' }}>{d.charges.length ? 'Está al día: no debe nada.' : 'Todavía no tiene cobros cargados.'}</p>}
              {open.map(chargeRow)}
              {open.some((c) => c.status === 'IN_REVIEW') && <p className="xs muted" style={{ margin: '6px 0 0' }}>Lo que está en revisión tiene un comprobante de la familia: se aprueba o se rechaza en la pestaña Comprobantes.</p>}
            </div>

            {canUpdate && chosen.length > 0 && (
              <form className="card card-pad stack" style={{ gap: 10 }} onSubmit={(e) => (e.preventDefault(), pay.mutate())}>
                <div className="row-between"><b className="small">Registrar un pago</b><span className="small">{chosen.length} cobro{chosen.length === 1 ? '' : 's'} · <b>{money(chosenTotal)}</b></span></div>
                <Field label="Monto recibido" hint={!validAmount ? (received > chosenTotal ? `No puede ser más que ${money(chosenTotal)}.` : 'Poné cuánto pagó.') : received < chosenTotal ? `Pago parcial: quedan pendientes ${money(Math.round((chosenTotal - received) * 100) / 100)}${chosen.length > 1 ? ' (se cubren primero los más viejos)' : ''}.` : 'Si pagó menos, poné lo que entregó: el resto queda como saldo.'}>
                  <input className="input" inputMode="decimal" placeholder={String(chosenTotal)} value={amountText} onChange={(e) => setAmountText(e.target.value)} aria-label="Monto recibido" />
                </Field>
                <Field label="Cómo pagó">
                  <Chips value={via} onChange={setVia} items={(['CASH', 'TRANSFER', 'OTHER'] as PaidVia[]).map((v) => ({ value: v, label: PAID_VIA_LABELS[v] }))} />
                </Field>
                <Field label="Nota (opcional)" hint="Ej: pagó en secretaría, recibo Nº 1234."><input className="input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
                <button className="btn btn-accent btn-block" disabled={pay.isPending || !validAmount}>{pay.isPending ? 'Registrando…' : `Registrar pago de ${money(validAmount ? received : chosenTotal)}`}</button>
              </form>
            )}

            {canCreate && d.student.divisionId && (adding ? <AddChargeForm studentId={studentId} today={d.today} onDone={() => setAdding(false)} /> : <button type="button" className="btn btn-sm btn-ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setAdding(true)}><Plus size={14} /> Agregar un cobro a este alumno</button>)}

            {closed.length > 0 && (
              <details>
                <summary className="small" style={{ cursor: 'pointer', fontWeight: 700 }}>Pagados y anulados ({closed.length})</summary>
                {closed.map(chargeRow)}
              </details>
            )}
          </div>

          <div className="stack">
            <h3 className="h3">Avisarle a la familia</h3>
            {!contacts.length && <div className="alert alert-warn small">Este alumno no tiene familiares cargados. Podés copiar el mensaje y mandarlo al número que tengas.</div>}
            {contact && (
              <div className="card card-pad stack" style={{ gap: 6 }}>
                {contacts.length > 1 ? (
                  <Field label="Contacto">
                    <select className="select" value={contact.userId} onChange={(e) => setContactId(Number(e.target.value))}>
                      {contacts.map((c) => <option key={c.userId} value={c.userId}>{c.firstName} {c.lastName} · {c.relationship}{c.isPrimary ? ' (principal)' : ''}{c.phone ? '' : ' · sin teléfono'}</option>)}
                    </select>
                  </Field>
                ) : (
                  <div className="small"><b>{contact.firstName} {contact.lastName}</b> · {contact.relationship}{contact.isPrimary ? ' (contacto principal)' : ''}</div>
                )}
                <div className="small">
                  {d.phonesHidden ? <span className="muted">Tu rol no ve teléfonos: copiá el mensaje y mandalo desde tu WhatsApp.</span>
                    : !contact.phone ? <span className="muted">Sin teléfono cargado. <Link to={`/personas/${contact.userId}`} onClick={onClose}>Cargarlo en su ficha</Link></span>
                    : number ? <>WhatsApp: <b>+{number}</b></>
                    : <span style={{ color: 'var(--danger)' }}>El teléfono cargado ({contact.phone}) está incompleto: le falta la característica. <Link to={`/personas/${contact.userId}`} onClick={onClose}>Corregirlo</Link></span>}
                </div>
              </div>
            )}
            {message ? (
              <>
                <Field label="Mensaje" hint="Podés retocarlo antes de mandarlo. En WhatsApp queda escrito: solo falta apretar Enter.">
                  <textarea className="input" rows={12} value={message} onChange={(e) => setEdited(e.target.value)} style={{ fontSize: 14, lineHeight: 1.45 }} aria-label="Mensaje para la familia" />
                </Field>
                {edited !== null && edited !== generated && <button type="button" className="btn btn-sm btn-ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setEdited(null)}><RotateCcw size={14} /> Volver al mensaje original</button>}
                <div className="row wrap">
                  <button type="button" className="btn btn-accent grow" disabled={!number} onClick={openWhatsApp} title={number ? `Abrir el chat con +${number}` : 'Falta un teléfono válido'}><MessageCircle size={16} /> Abrir WhatsApp</button>
                  <button type="button" className="btn grow" onClick={copy}><Copy size={16} /> Copiar mensaje</button>
                </div>
                <p className="xs muted" style={{ margin: 0 }}>«Copiar mensaje» sirve para mandarlo a otro número (por ejemplo al papá, si el cargado es el de la mamá): pegalo en ese chat.</p>
              </>
            ) : (
              <p className="small muted" style={{ margin: 0 }}>{d.totals.pending > 0 ? 'No tiene nada vencido ni que venza este mes: no hay nada para reclamar todavía.' : 'No hay deuda para reclamar.'}</p>
            )}
            {bank.data && (bank.data.alias || bank.data.cbu) && d.totals.pending > 0 && (
              showQr
                ? <div className="card card-pad"><TransferQr account={bank.data} amount={b.dueAmount || d.totals.pending} /></div>
                : <button type="button" className="btn btn-sm btn-ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setShowQr(true)}><QrCode size={14} /> Mostrar el QR con el alias y el monto</button>
            )}
          </div>
        </div>
      )}
    </Sheet>
  );
};
