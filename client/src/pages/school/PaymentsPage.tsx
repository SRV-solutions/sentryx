import { FormEvent, useMemo, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, Receipt, Upload, Wallet } from 'lucide-react';
import { apiGet, apiSend, uploadFile } from '../../lib/api';
import { useSchool } from '../../school/SchoolContext';
import { Card, Empty, ErrorBox, Field, PageHeader, Sheet, Skeleton, fmtDate, useToast } from '../../ui';
import { MyFiscalInvoices } from '../../school/fiscal';
import { ChargeBadge, OtherMethodsCard, ProofBadge, TransferCard, money, type ChargeStatus, type PaymentAccount, type ProofView } from '../../school/payments';

interface MyCharge { id: number; studentId: number; concept: string; amount: number; dueDate: string; status: ChargeStatus; paidAt: string | null; overdue: boolean }
interface MyChild { id: number; firstName: string; lastName: string; division: string | null; charges: MyCharge[] }
interface Mine { account: PaymentAccount | null; children: MyChild[]; proofs: ProofView[]; today: string }

/** Abre el comprobante en otra pestaña (la URL firmada dura una hora). */
export const openProofFile = async (proofId: number) => {
  const tab = window.open('', '_blank');
  try {
    const { url } = await apiGet<{ url: string }>(`/school/payments/proofs/${proofId}/file`);
    if (tab) tab.location.href = url;
    else window.location.href = url;
  } catch (e) {
    tab?.close();
    throw e;
  }
};

/** Informar una transferencia: comprobante, monto, fecha y número de operación. */
const ReportPaymentSheet = ({ account, charges, onClose }: { account: PaymentAccount; charges: Array<MyCharge & { student: string }>; onClose: () => void }) => {
  const qc = useQueryClient();
  const toast = useToast();
  const total = charges.reduce((s, c) => s + c.amount, 0);
  const [file, setFile] = useState<File | null>(null);
  const [amount, setAmount] = useState(String(total));
  const [paidOn, setPaidOn] = useState(new Date().toISOString().slice(0, 10));
  const [operationNumber, setOperationNumber] = useState('');
  const [note, setNote] = useState('');
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState('');
  const send = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error('Adjuntá el comprobante (foto o PDF).');
      const value = Number(amount.replace(/\./g, '').replace(',', '.'));
      if (!value || value <= 0) throw new Error('Poné el monto que transferiste.');
      setProgress(0);
      const uploaded = await uploadFile(file, { purpose: 'PAYMENT', onProgress: setProgress });
      return apiSend('POST', '/school/payments/proofs', { chargeIds: charges.map((c) => c.id), amount: value, paidOn, operationNumber: operationNumber.trim() || null, fileId: uploaded.fileId, note: note.trim() || null });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['my-payments'] });
      toast('¡Listo! El colegio va a revisar tu comprobante y te avisamos cuando lo apruebe.');
      onClose();
    },
    onError: (e: Error) => (setError(e.message), setProgress(null)),
  });
  const submit = (e: FormEvent) => (e.preventDefault(), setError(''), send.mutate());
  const value = Number(amount.replace(/\./g, '').replace(',', '.')) || 0;

  return (
    <Sheet open onClose={onClose} title="Informar un pago">
      <form className="stack" onSubmit={submit}>
        <div className="card card-pad stack" style={{ gap: 6 }}>
          <b className="small">Estás pagando</b>
          {charges.map((c) => (
            <div key={c.id} className="row-between small"><span>{c.student} · {c.concept}</span><b>{money(c.amount)}</b></div>
          ))}
          <div className="row-between" style={{ borderTop: '1px solid var(--border)', paddingTop: 6 }}><b>Total</b><b style={{ fontSize: 18 }}>{money(total)}</b></div>
        </div>
        <TransferCard account={account} amount={total} />
        <p className="small muted" style={{ margin: 0 }}>Cuando hayas transferido, subí el comprobante que te da el banco o la billetera (captura de pantalla, foto o PDF).</p>
        <Field label="Comprobante">
          <label className="btn btn-ghost" style={{ justifyContent: 'flex-start' }}>
            <Upload size={16} /> {file ? file.name : 'Elegir foto o PDF'}
            <input type="file" accept="image/*,application/pdf" hidden onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </label>
        </Field>
        <div className="grid grid-2">
          <Field label="Monto que transferiste" hint={value && Math.abs(value - total) >= 1 ? `El total de las cuotas es ${money(total)}.` : undefined}>
            <input className="input" inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
          <Field label="Fecha de la transferencia">
            <input className="input" type="date" required max={new Date().toISOString().slice(0, 10)} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
          </Field>
        </div>
        <Field label="Número de operación (opcional)" hint="Figura en el comprobante. Ayuda al colegio a encontrar tu pago más rápido.">
          <input className="input" maxLength={60} value={operationNumber} onChange={(e) => setOperationNumber(e.target.value)} />
        </Field>
        <Field label="Comentario para el colegio (opcional)">
          <textarea className="input" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {error && <div className="alert alert-danger small">{error}</div>}
        <button className="btn btn-accent btn-block" disabled={send.isPending}>
          {send.isPending ? (progress !== null && progress < 100 ? `Subiendo el comprobante… ${progress}%` : 'Enviando…') : 'Enviar comprobante'}
        </button>
      </form>
    </Sheet>
  );
};

/** Pagos de la familia: lo que debe cada hijo, cómo transferir y los comprobantes enviados. */
export default function PaymentsPage() {
  const { session, loading } = useSchool();
  const toast = useToast();
  const q = useQuery({ queryKey: ['my-payments'], queryFn: () => apiGet<Mine>('/school/payments/mine'), enabled: !!session?.isGuardian });
  const [selected, setSelected] = useState<number[]>([]);
  const [reporting, setReporting] = useState(false);
  const d = q.data;
  const all = useMemo(() => (d?.children ?? []).flatMap((c) => c.charges.map((x) => ({ ...x, student: c.firstName }))), [d]);
  const chosen = all.filter((c) => selected.includes(c.id) && c.status === 'PENDING');
  const pending = all.filter((c) => c.status === 'PENDING');
  const overdue = pending.filter((c) => c.overdue);
  const inReview = all.filter((c) => c.status === 'IN_REVIEW');
  const toggle = (id: number) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  if (!loading && !session?.isGuardian) return <Navigate to="/inicio" replace />;

  return (
    <div className="page-narrow stack-lg" style={{ margin: '0 auto', width: '100%', paddingBottom: chosen.length ? 90 : undefined }}>
      <PageHeader title="Pagos" subtitle="Cuotas de tus hijos y comprobantes" />
      {q.error && <ErrorBox error={q.error} retry={() => q.refetch()} />}
      {!d && !q.error && <Skeleton count={3} h={90} />}
      {d && !d.account && !all.length && <Empty icon={<Wallet size={36} strokeWidth={1.5} />} title="Tu colegio todavía no cobra por Sentryx" text="Cuando empiece, vas a ver acá las cuotas y los datos para transferir." />}
      {d && (d.account || all.length > 0) && (
        <>
          <div className="grid grid-2">
            <Card>
              <div className="xs muted">Para pagar</div>
              <div style={{ fontSize: 'clamp(17px, 4.6vw, 26px)', fontWeight: 900, whiteSpace: 'nowrap' }}>{money(pending.reduce((s, c) => s + c.amount, 0))}</div>
              <div className="xs" style={{ color: overdue.length ? 'var(--danger)' : undefined }}>{overdue.length ? `${overdue.length} vencida${overdue.length === 1 ? '' : 's'}` : pending.length ? `${pending.length} cuota${pending.length === 1 ? '' : 's'}` : 'Estás al día'}</div>
            </Card>
            <Card>
              <div className="xs muted">En revisión</div>
              <div style={{ fontSize: 'clamp(17px, 4.6vw, 26px)', fontWeight: 900, whiteSpace: 'nowrap' }}>{money(inReview.reduce((s, c) => s + c.amount, 0))}</div>
              <div className="xs muted">{inReview.length ? 'El colegio está revisando tu comprobante' : 'Nada en revisión'}</div>
            </Card>
          </div>

          {pending.length > 0 && <p className="small muted" style={{ margin: 0 }}>Marcá las cuotas que vas a pagar (pueden ser de varios hijos en una sola transferencia) y tocá "Informar pago".</p>}

          {d.children.map((c) => (
            <Card key={c.id}>
              <div className="stack" style={{ gap: 8 }}>
                <div className="row-between"><h2 className="h3">{c.firstName} {c.lastName}</h2>{c.division && <span className="xs muted">{c.division}</span>}</div>
                {!c.charges.length && <p className="small muted" style={{ margin: 0 }}>Sin cuotas cargadas.</p>}
                {c.charges.map((x) => (
                  <label key={x.id} className="row" style={{ gap: 10, padding: '8px 0', borderTop: '1px solid var(--border)', cursor: x.status === 'PENDING' ? 'pointer' : 'default' }}>
                    {x.status === 'PENDING' ? <input type="checkbox" checked={selected.includes(x.id)} onChange={() => toggle(x.id)} aria-label={`Pagar ${x.concept}`} /> : <span style={{ width: 16 }} />}
                    <span className="grow" style={{ minWidth: 0 }}>
                      <span style={{ display: 'block', fontWeight: 700 }}>{x.concept}</span>
                      <span className="xs muted">{x.status === 'PAID' && x.paidAt ? `Pagada el ${fmtDate(x.paidAt, { day: 'numeric', month: 'short' })}` : `Vence el ${fmtDate(x.dueDate, { day: 'numeric', month: 'short' })}`}</span>
                    </span>
                    <span className="stack" style={{ gap: 2, alignItems: 'flex-end' }}>
                      <b>{money(x.amount)}</b>
                      <ChargeBadge status={x.status} overdue={x.overdue} />
                    </span>
                  </label>
                ))}
              </div>
            </Card>
          ))}

          {d.account && pending.length > 0 && (
            <p className="small muted" style={{ margin: 0 }}>
              Transferí {chosen.length ? 'el total de lo que marcaste' : 'lo que tenés para pagar'} al alias del colegio y después subí el comprobante con "Informar pago": sin el comprobante, el colegio no puede dar la cuota por pagada.
            </p>
          )}
          {d.account ? <TransferCard account={d.account} amount={pending.length ? (chosen.length ? chosen : pending).reduce((s, c) => s + c.amount, 0) : undefined} qr={pending.length > 0} /> : <div className="alert alert-warn small">El colegio todavía no cargó los datos de su cuenta. Consultá en administración cómo pagar.</div>}
          <OtherMethodsCard />

          <section className="stack">
            <h2 className="h2 row"><Receipt size={20} /> Comprobantes enviados</h2>
            {!d.proofs.length && <p className="small muted">Todavía no enviaste comprobantes.</p>}
            {d.proofs.map((p) => (
              <Card key={p.id}>
                <div className="stack" style={{ gap: 6 }}>
                  <div className="row-between">
                    <b>{money(p.amount)}</b>
                    <ProofBadge status={p.status} />
                  </div>
                  <div className="xs muted">
                    Transferido el {fmtDate(p.paidOn, { day: 'numeric', month: 'short' })} · enviado el {fmtDate(p.createdAt, { day: 'numeric', month: 'short' })}
                    {!p.mine && p.payer && ` por ${p.payer.name}`}
                  </div>
                  <div className="small">{p.charges.map((c) => `${c.student.split(' ')[0]}: ${c.concept}`).join(' · ')}</div>
                  {p.status === 'REJECTED' && p.rejectReason && <div className="alert alert-danger small">No se aprobó: {p.rejectReason}. Las cuotas volvieron a quedar para pagar: podés enviar otro comprobante.</div>}
                  <button className="btn btn-sm btn-ghost" style={{ alignSelf: 'flex-start' }} onClick={() => openProofFile(p.id).catch((e: Error) => toast(e.message, true))}><FileText size={14} /> Ver comprobante</button>
                </div>
              </Card>
            ))}
          </section>
          <MyFiscalInvoices />
        </>
      )}

      {chosen.length > 0 && d?.account && (
        <div className="card card-pad row-between" style={{ position: 'sticky', bottom: 'calc(var(--nav-h, 64px) + 12px)', zIndex: 20, boxShadow: '0 8px 24px rgba(0,0,0,.25)' }}>
          <span className="small"><b>{chosen.length}</b> cuota{chosen.length === 1 ? '' : 's'} · <b>{money(chosen.reduce((s, c) => s + c.amount, 0))}</b></span>
          <button className="btn btn-accent" onClick={() => setReporting(true)}>Informar pago</button>
        </div>
      )}
      {reporting && d?.account && <ReportPaymentSheet account={d.account} charges={chosen} onClose={() => (setReporting(false), setSelected([]))} />}
    </div>
  );
}
