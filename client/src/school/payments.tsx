/**
 * Cobro de cuotas por transferencia (espejo de api/src/controllers/payments.controller.ts): tipos, etiquetas y
 * las piezas que comparten la pantalla de las familias ("Pagos") y la de quien cobra ("Cobrar a estudiantes").
 */
import { useEffect, useState } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { Copy, CreditCard, Landmark } from 'lucide-react';
import { Badge, useToast } from '../ui';
import { transferText } from './debt';

export type FeeKind = 'CUOTA' | 'MATRICULA' | 'SALIDA' | 'EXTRAPROGRAMATICA' | 'OTRO';
export const FEE_KIND_LABELS: Record<FeeKind, string> = { CUOTA: 'Cuota', MATRICULA: 'Matrícula', SALIDA: 'Salida o campamento', EXTRAPROGRAMATICA: 'Extraprogramática', OTRO: 'Otro concepto' };
export type ChargeStatus = 'PENDING' | 'IN_REVIEW' | 'PAID' | 'CANCELLED';
export type ProofStatus = 'PENDING' | 'APPROVED' | 'REJECTED';
export type PaidVia = 'TRANSFER' | 'CASH' | 'OTHER';
export const PAID_VIA_LABELS: Record<PaidVia, string> = { TRANSFER: 'Transferencia', CASH: 'Efectivo', OTHER: 'Otro medio' };

export interface PaymentAccount { holder: string; cuit: string; bank: string; cbu: string | null; alias: string | null; instructions: string | null; updatedAt?: string }

export interface ProofView {
  id: number;
  status: ProofStatus;
  amount: number;
  expected: number;
  difference: number;
  paidOn: string;
  operationNumber: string | null;
  note: string | null;
  createdAt: string;
  reviewedAt: string | null;
  reviewedBy: string | null;
  rejectReason: string | null;
  payer: { id: number; name: string; dni: string | null } | null;
  charges: Array<{ id: number; concept: string; amount: number; dueDate: string; status: ChargeStatus; studentId: number; student: string }>;
  file: { id: number; name: string; mimeType: string; size: number } | null;
  duplicates: Array<{ id: number; operationNumber: string; status: string; createdAt: string; payer: string }>;
  mine?: boolean;
}

export const money = (n: number) => n.toLocaleString('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 2 }).replace(/,00$/, '');
export const cuitLabel = (c: string) => (c.length === 11 ? `${c.slice(0, 2)}-${c.slice(2, 10)}-${c.slice(10)}` : c);

/** Después de registrar, aprobar o emitir algo: todas las consultas de cobros se vuelven a pedir. */
export const invalidatePayments = (qc: QueryClient) =>
  ['payments-summary', 'payments-proofs', 'payments-charges', 'payments-batches', 'payments-debtors', 'payments-student-account', 'fiscal-pending'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));

/** Estado de una cuota con su color. */
export const ChargeBadge = ({ status, overdue }: { status: ChargeStatus; overdue?: boolean }) =>
  status === 'PAID' ? <Badge tone="ok">Pagada</Badge>
  : status === 'IN_REVIEW' ? <Badge tone="info">En revisión</Badge>
  : status === 'CANCELLED' ? <Badge>Anulada</Badge>
  : overdue ? <Badge tone="danger">Vencida</Badge>
  : <Badge tone="warn">Pendiente</Badge>;

export const ProofBadge = ({ status }: { status: ProofStatus }) =>
  status === 'APPROVED' ? <Badge tone="ok">Aprobado</Badge> : status === 'REJECTED' ? <Badge tone="danger">Rechazado</Badge> : <Badge tone="info">En revisión</Badge>;

const CopyRow = ({ label, value, display, mono }: { label: string; value: string; display?: string; mono?: boolean }) => {
  const toast = useToast();
  return (
    <div className="row-between" style={{ gap: 10, padding: '6px 0', borderBottom: '1px solid var(--border)' }}>
      <div style={{ minWidth: 0 }}>
        <div className="xs muted">{label}</div>
        <div style={{ fontWeight: 700, fontFamily: mono ? 'ui-monospace, monospace' : undefined, wordBreak: 'break-all' }}>{display ?? value}</div>
      </div>
      <button type="button" className="btn btn-sm btn-ghost" onClick={() => navigator.clipboard.writeText(value).then(() => toast(`${label} copiado`))} aria-label={`Copiar ${label}`}>
        <Copy size={14} /> Copiar
      </button>
    </div>
  );
};

/**
 * QR con el alias (o el CBU), el monto y el titular, en texto: se lee con la cámara de otro celular para no tipear
 * el alias. No es un QR de cobro de billetera (esos los genera un procesador de pagos, como Mercado Pago o MODO).
 */
export const TransferQr = ({ account, amount, size = 168 }: { account: PaymentAccount; amount?: number; size?: number }) => {
  const [src, setSrc] = useState<string | null>(null);
  const text = transferText({ ...account, cuit: cuitLabel(account.cuit) }, amount);
  useEffect(() => {
    let alive = true;
    import('qrcode')
      .then((QR) => QR.toDataURL(text, { width: size * 2, margin: 1, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } }))
      .then((url) => alive && setSrc(url), () => alive && setSrc(null));
    return () => {
      alive = false;
    };
  }, [text, size]);
  if (!account.alias && !account.cbu) return null;
  return (
    <div className="row wrap" style={{ gap: 12, alignItems: 'center' }}>
      {src ? <img src={src} width={size} height={size} alt="Código QR con el alias y el monto para transferir" style={{ borderRadius: 8, background: '#fff', flexShrink: 0 }} /> : <div style={{ width: size, height: size, flexShrink: 0 }} />}
      <div className="xs muted" style={{ flex: '1 1 160px' }}>
        <b style={{ color: 'var(--text)' }}>QR con el alias{amount && amount > 0 ? ` y el monto (${money(amount)})` : ''}</b>
        <br />Leelo con la cámara de otro celular para tener el alias y el monto a mano, y transferí desde la app de tu banco o billetera. Es para copiar los datos: no se paga desde «Pagar con QR».
      </div>
    </div>
  );
};

/** Datos para transferir, con botones para copiar el alias y el CBU (lo más usado desde el celular) y, si se pide, el QR. */
export const TransferCard = ({ account, amount, qr }: { account: PaymentAccount; amount?: number; qr?: boolean }) => (
  <div className="card card-pad stack" style={{ gap: 4 }}>
    <h3 className="h3 row" style={{ marginBottom: 4 }}><Landmark size={18} /> Transferí a la cuenta del colegio</h3>
    {amount !== undefined && amount > 0 && <CopyRow label="Monto" value={String(amount)} display={money(amount)} />}
    {account.alias && <CopyRow label="Alias" value={account.alias} mono />}
    {account.cbu && <CopyRow label="CBU / CVU" value={account.cbu} mono />}
    <div className="small" style={{ paddingTop: 6 }}>
      <b>{account.holder}</b> · CUIT {cuitLabel(account.cuit)} · {account.bank}
    </div>
    {account.instructions && <div className="xs muted">{account.instructions}</div>}
    {qr && <div style={{ paddingTop: 10 }}><TransferQr account={account} amount={amount} /></div>}
  </div>
);

/** Otros medios de pago: todavía no están (Mercado Pago en desarrollo). */
export const OtherMethodsCard = ({ forStaff }: { forStaff?: boolean }) => (
  <div className="card card-pad row" style={{ gap: 12, opacity: 0.85 }}>
    <CreditCard size={26} className="muted" style={{ flexShrink: 0 }} />
    <div className="grow">
      <div className="row" style={{ gap: 8 }}>
        <b>Mercado Pago, tarjeta y débito</b>
        <Badge tone="accent">Próximamente</Badge>
      </div>
      <div className="xs muted">
        {forStaff
          ? 'Estamos desarrollando el cobro con Mercado Pago: las familias van a poder pagar con tarjeta, débito o dinero en cuenta, y el pago se va a aprobar solo.'
          : 'Muy pronto vas a poder pagar con Mercado Pago, tarjeta o débito desde acá. Por ahora, el pago es por transferencia.'}
      </div>
    </div>
  </div>
);
