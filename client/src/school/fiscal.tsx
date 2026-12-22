/**
 * Factura electrónica de ARCA (espejo de api/src/controllers/fiscal.controller.ts y api/src/services/fiscal.ts).
 *  - FiscalInvoicesTab: pestaña "Facturas" de quien cobra. Emite la factura de los pagos ya registrados, de a una o todas.
 *  - MyFiscalInvoices: bloque de las familias en "Pagos", con las facturas de sus hijos.
 *  - FiscalDocument: el comprobante listo para imprimir o guardar como PDF, con el CAE y el QR de ARCA.
 * El certificado y la configuración los carga el equipo de Sentryx: acá el colegio solo ve con qué datos factura.
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, FileText, FlaskConical, Info, Receipt, RotateCcw, Search, Trash2 } from 'lucide-react';
import { apiGet, apiSend } from '../lib/api';
import { Badge, Card, Chips, Empty, ErrorBox, Sheet, Skeleton, useToast } from '../ui';
import { cuitLabel, money } from './payments';

export type FiscalStatus = 'PENDING' | 'AUTHORIZED' | 'REJECTED' | 'ERROR';
export type FiscalEnvironment = 'HOMOLOGACION' | 'PRODUCCION';
export interface FiscalItem { description: string; amount: number }

export interface FiscalSummary {
  id: number;
  kind: 'PLATFORM' | 'FAMILY';
  status: FiscalStatus;
  environment: FiscalEnvironment;
  /** 'Factura C' */
  label: string;
  /** 'C 00005-00000012' (null si todavía no se pidió a ARCA). */
  number: string | null;
  amount: number;
  issueDate: string | null;
  cae: string | null;
  caeDueDate: string | null;
  /** Lo que respondió ARCA, tal cual, cuando no autorizó. */
  message: string | null;
  receiverName: string;
  receiverDoc: string;
  studentId: number | null;
  chargeIds: number[];
  items: FiscalItem[];
  /** Se pidió un número a ARCA y no hubo respuesta: no se sabe si quedó autorizada. Solo se puede reintentar. */
  inDoubt: boolean;
  createdAt: string;
}

export interface FiscalDocumentView extends FiscalSummary {
  letter: string;
  voucherCode: string;
  pointOfSale: number;
  voucherNumber: number | null;
  issuer: { cuit: string; cuitLabel: string; legalName: string; address: string; ivaCondition: string; ivaConditionLabel: string; grossIncome: string | null; activityStart: string | null };
  receiver: { name: string; docLabel: string; docNumber: string | null; ivaLabel: string; address: string | null };
  serviceFrom: string;
  serviceTo: string;
  paymentDue: string;
  student: string | null;
  qrUrl: string | null;
}

interface FiscalStatusView {
  active: boolean;
  blocker: string | null;
  issuer: {
    cuit: string; legalName: string; address: string; ivaConditionLabel: string; pointOfSale: number; voucherLabel: string; voucherType: number;
    environment: FiscalEnvironment; enabled: boolean; invoiceFrom: string | null; certificateExpiresAt: string | null;
  } | null;
}
interface BillingGroup { key: string; studentId: number; student: string; chargeIds: number[]; concepts: string[]; amount: number; paidOn: string }
interface PendingView { count: number; total: number; groups: BillingGroup[] }
/** authorized y authorizedAmount cuentan solo las reales; test, las de homologación. */
interface ListView { data: FiscalSummary[]; totals: { authorized: number; authorizedAmount: number; test: number; problems: number }; pagination: { totalItems: number; currentPage: number; totalPages: number } }
interface BatchResult { issued: number; failed: number; issuedAmount: number; stopped: string | null; remaining: number; remainingTotal: number }
interface MyInvoice { id: number; label: string; number: string | null; amount: number; issueDate: string | null; items: FiscalItem[]; studentId: number | null }

/** 'AAAA-MM-DD' → 'DD/MM/AAAA', como va en los comprobantes. */
export const dmy = (d: string | null | undefined) => (d ? d.slice(0, 10).split('-').reverse().join('/') : '—');
const pad = (n: number, len: number) => String(n).padStart(len, '0');
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const daysUntil = (d: string) => Math.ceil((Date.parse(d) - Date.now()) / 86_400_000);

const invalidateFiscal = (qc: ReturnType<typeof useQueryClient>) => ['fiscal-status', 'fiscal-pending', 'fiscal-invoices', 'fiscal-mine'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));

export const FiscalBadge = ({ inv }: { inv: Pick<FiscalSummary, 'status' | 'inDoubt' | 'environment'> }) =>
  inv.status === 'AUTHORIZED' ? (
    inv.environment === 'HOMOLOGACION' ? <Badge tone="warn">De prueba</Badge> : <Badge tone="ok">Autorizada</Badge>
  ) : inv.inDoubt ? <Badge tone="warn">Sin respuesta de ARCA</Badge>
  : inv.status === 'REJECTED' ? <Badge tone="danger">Rechazada por ARCA</Badge>
  : <Badge tone="warn">Sin emitir</Badge>;

// ======================= Comprobante imprimible =======================

const cell = { border: '1px solid #000', padding: '10px 12px' } as const;

/**
 * El comprobante como lo pide ARCA: letra y código, datos del emisor y del receptor, período del servicio,
 * detalle, total, CAE con su vencimiento y el QR que lleva a la constatación en el sitio de ARCA.
 */
export const FiscalDocument = ({ doc }: { doc: FiscalDocumentView }) => {
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    if (!doc.qrUrl) return setQr(null);
    import('qrcode')
      .then((QR) => QR.toDataURL(doc.qrUrl!, { width: 360, margin: 0, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } }))
      .then((url) => alive && setQr(url), () => alive && setQr(null));
    return () => {
      alive = false;
    };
  }, [doc.qrUrl]);
  const authorized = doc.status === 'AUTHORIZED';
  const test = doc.environment === 'HOMOLOGACION';
  const exempt = doc.letter === 'B';
  return (
    <div className="fiscal-doc" style={{ background: '#fff', color: '#000', maxWidth: 820, margin: '0 auto', fontSize: 13, lineHeight: 1.45, border: '1px solid #000' }}>
      {(!authorized || test) && (
        <div style={{ padding: '8px 12px', borderBottom: '1px solid #000', fontWeight: 800, textAlign: 'center', letterSpacing: 0.3 }}>
          {!authorized ? 'COMPROBANTE NO AUTORIZADO POR ARCA: NO ES VÁLIDO COMO FACTURA' : 'COMPROBANTE DE PRUEBA (HOMOLOGACIÓN): SIN VALIDEZ FISCAL'}
        </div>
      )}
      <div style={{ textAlign: 'center', fontWeight: 800, padding: '4px 0', borderBottom: '1px solid #000', letterSpacing: 1 }}>ORIGINAL</div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr auto 1fr', borderBottom: '1px solid #000' }}>
        <div style={{ padding: '14px 12px' }}>
          <div style={{ fontSize: 20, fontWeight: 900, lineHeight: 1.2, marginBottom: 8 }}>{doc.issuer.legalName}</div>
          <div><b>Razón social:</b> {doc.issuer.legalName}</div>
          <div><b>Domicilio comercial:</b> {doc.issuer.address}</div>
          <div><b>Condición frente al IVA:</b> {doc.issuer.ivaConditionLabel}</div>
        </div>
        <div style={{ borderLeft: '1px solid #000', borderRight: '1px solid #000', padding: '6px 14px', textAlign: 'center', alignSelf: 'start', borderBottom: '1px solid #000' }}>
          <div style={{ fontSize: 38, fontWeight: 900, lineHeight: 1 }}>{doc.letter}</div>
          <div style={{ fontSize: 10, fontWeight: 700 }}>COD. {doc.voucherCode}</div>
        </div>
        <div style={{ padding: '14px 12px' }}>
          <div style={{ fontSize: 22, fontWeight: 900, lineHeight: 1.2, marginBottom: 8 }}>FACTURA</div>
          <div><b>Punto de venta:</b> {pad(doc.pointOfSale, 5)} &nbsp; <b>Comp. Nro:</b> {doc.voucherNumber ? pad(doc.voucherNumber, 8) : '—'}</div>
          <div><b>Fecha de emisión:</b> {dmy(doc.issueDate)}</div>
          <div><b>CUIT:</b> {doc.issuer.cuit}</div>
          <div><b>Ingresos Brutos:</b> {doc.issuer.grossIncome || doc.issuer.cuit}</div>
          <div><b>Fecha de inicio de actividades:</b> {dmy(doc.issuer.activityStart)}</div>
        </div>
      </div>
      <div style={{ ...cell, border: 0, borderBottom: '1px solid #000' }}>
        <b>Período facturado desde:</b> {dmy(doc.serviceFrom)} &nbsp; <b>hasta:</b> {dmy(doc.serviceTo)} &nbsp; <b>Vencimiento para el pago:</b> {dmy(doc.paymentDue)}
      </div>
      <div style={{ ...cell, border: 0, borderBottom: '1px solid #000', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '2px 16px' }}>
        <div><b>{doc.receiver.docLabel}{doc.receiver.docNumber ? ':' : ''}</b> {doc.receiver.docNumber ?? ''}</div>
        <div><b>Apellido y nombre / Razón social:</b> {doc.receiver.name}</div>
        <div><b>Condición frente al IVA:</b> {doc.receiver.ivaLabel}</div>
        <div><b>Domicilio:</b> {doc.receiver.address || '—'}</div>
        <div><b>Condición de venta:</b> Otra</div>
        {doc.student && <div><b>Estudiante:</b> {doc.student}</div>}
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr style={{ background: '#e6e6e6', WebkitPrintColorAdjust: 'exact', printColorAdjust: 'exact' }}>
            <th style={{ textAlign: 'left', padding: '6px 12px', borderBottom: '1px solid #000' }}>Producto / Servicio</th>
            <th style={{ textAlign: 'right', padding: '6px 12px', borderBottom: '1px solid #000', width: 90 }}>Cantidad</th>
            <th style={{ textAlign: 'right', padding: '6px 12px', borderBottom: '1px solid #000', width: 150 }}>Subtotal</th>
          </tr>
        </thead>
        <tbody>
          {doc.items.map((it, i) => (
            <tr key={i}>
              <td style={{ padding: '6px 12px' }}>{it.description}</td>
              <td style={{ padding: '6px 12px', textAlign: 'right' }}>1,00</td>
              <td style={{ padding: '6px 12px', textAlign: 'right' }}>{money(it.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ minHeight: 60 }} />
      <div style={{ borderTop: '1px solid #000', padding: '10px 12px', display: 'grid', justifyContent: 'end', gap: 2, textAlign: 'right' }}>
        <div><b>{exempt ? 'Importe exento:' : 'Subtotal:'}</b> <span style={{ display: 'inline-block', minWidth: 130 }}>{money(doc.amount)}</span></div>
        <div><b>Importe otros tributos:</b> <span style={{ display: 'inline-block', minWidth: 130 }}>{money(0)}</span></div>
        <div style={{ fontSize: 16 }}><b>Importe total:</b> <span style={{ display: 'inline-block', minWidth: 130, fontWeight: 900 }}>{money(doc.amount)}</span></div>
      </div>
      {exempt && <div style={{ borderTop: '1px solid #000', padding: '6px 12px', fontSize: 11 }}>Régimen de Transparencia Fiscal al Consumidor (Ley 27.743) · IVA contenido: {money(0)}</div>}
      <div style={{ borderTop: '1px solid #000', padding: '12px', display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
        {qr && <img src={qr} width={118} height={118} alt="Código QR del comprobante: lleva a la constatación en el sitio de ARCA" />}
        <div style={{ flex: '1 1 200px' }}>
          <div style={{ fontWeight: 900, fontSize: 18, fontStyle: 'italic' }}>ARCA</div>
          <div style={{ fontWeight: 700 }}>{authorized && !test ? 'Comprobante autorizado' : test && authorized ? 'Comprobante de prueba' : 'Comprobante sin autorizar'}</div>
          <div style={{ fontSize: 10 }}>Esta Agencia no se responsabiliza por los datos ingresados en el detalle de la operación.</div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div><b>CAE N°:</b> {doc.cae ?? '—'}</div>
          <div><b>Fecha de vto. de CAE:</b> {dmy(doc.caeDueDate)}</div>
        </div>
      </div>
    </div>
  );
};

// ======================= Quien cobra: pestaña "Facturas" =======================

const groupLine = (g: BillingGroup) => [...new Set(g.concepts)].join(' · ');

/**
 * Vista previa y emisión de todas las facturas pendientes. Emite de a tandas chicas y muestra el avance; si ARCA
 * deja de responder o rechaza una, corta ahí y lo dice. Nunca emite si los pagos cambiaron desde la vista previa.
 */
const BatchSheet = ({ pending, issuer, onClose }: { pending: PendingView; issuer: NonNullable<FiscalStatusView['issuer']>; onClose: () => void }) => {
  const qc = useQueryClient();
  const [agree, setAgree] = useState(false);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState<{ issued: number; amount: number; stopped: string | null; remaining: number } | null>(null);
  const [progress, setProgress] = useState(0);
  const test = issuer.environment === 'HOMOLOGACION';

  const run = async () => {
    setRunning(true);
    let expectedCount = pending.count;
    let expectedTotal = pending.total;
    let issued = 0;
    let amount = 0;
    let stopped: string | null = null;
    try {
      while (expectedCount > 0) {
        const r = await apiSend<BatchResult>('POST', '/school/fiscal/invoices/batch', { confirm: true, expectedCount, expectedTotal, limit: 5 });
        issued += r.issued;
        amount += r.issuedAmount;
        setProgress(issued);
        expectedCount = r.remaining;
        expectedTotal = r.remainingTotal;
        if (r.stopped) stopped = r.stopped;
        // Sin avance (ARCA cortó, o no quedó nada que esta tanda pudiera emitir): no se insiste.
        if (r.stopped || r.issued === 0) break;
      }
    } catch (e) {
      stopped = (e as Error).message;
    }
    invalidateFiscal(qc);
    setDone({ issued, amount, stopped, remaining: expectedCount });
    setRunning(false);
  };

  return (
    <Sheet open onClose={() => !running && onClose()} title="Emitir las facturas pendientes" size="lg">
      {done ? (
        <div className="stack">
          <div className={`alert ${done.stopped ? 'alert-warn' : 'alert-ok'} small`}>
            {done.stopped ? <AlertTriangle size={18} /> : <CheckCircle2 size={18} />}
            <div>
              <b>{done.issued ? `${plural(done.issued, 'factura emitida', 'facturas emitidas')} por ${money(done.amount)}.` : 'No se emitió ninguna factura.'}</b>
              {done.stopped && <div style={{ marginTop: 4 }}>Se detuvo porque ARCA respondió: <span style={{ overflowWrap: 'anywhere' }}>{done.stopped}</span></div>}
              {done.remaining > 0 && <div style={{ marginTop: 4 }}>{plural(done.remaining, 'pago quedó', 'pagos quedaron')} sin facturar. Revisá el problema en la lista y volvé a intentar.</div>}
            </div>
          </div>
          <button className="btn btn-accent btn-block" onClick={onClose}>Listo</button>
        </div>
      ) : (
        <div className="stack">
          <p className="small" style={{ margin: 0 }}>
            Se va a emitir <b>una {issuer.voucherLabel} por cada pago</b>, a nombre del familiar principal de cada estudiante, con el CUIT {cuitLabel(issuer.cuit)} y el punto de venta {pad(issuer.pointOfSale, 5)}.
          </p>
          <div className="table-wrap" style={{ maxHeight: 300, overflow: 'auto' }}>
            <table className="table">
              <thead><tr><th>Estudiante</th><th>Pagó el</th><th style={{ textAlign: 'right' }}>Importe</th></tr></thead>
              <tbody>
                {pending.groups.map((g) => (
                  <tr key={g.key}>
                    <td>{g.student}<div className="xs muted">{groupLine(g)}</div></td>
                    <td className="small">{dmy(g.paidOn)}</td>
                    <td style={{ textAlign: 'right', fontWeight: 700 }}>{money(g.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {pending.count > pending.groups.length && <p className="xs muted" style={{ margin: 0 }}>Se muestran las primeras {pending.groups.length}. Se emiten las {pending.count}.</p>}
          <div className="row-between" style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
            <b>{plural(pending.count, 'factura', 'facturas')}</b>
            <b style={{ fontSize: 18 }}>{money(pending.total)}</b>
          </div>
          {test ? (
            <div className="alert alert-warn small"><FlaskConical size={18} /><div>El colegio está en modo de prueba (homologación): estos comprobantes no tienen validez y las familias no los ven.</div></div>
          ) : (
            <div className="alert alert-warn small"><AlertTriangle size={18} /><div>Una factura autorizada por ARCA no se borra ni se corrige: solo se anula con una nota de crédito, que hoy se hace desde el sitio de ARCA.</div></div>
          )}
          <label className="row small" style={{ gap: 8, alignItems: 'flex-start', cursor: 'pointer' }}>
            <input type="checkbox" checked={agree} disabled={running} onChange={(e) => setAgree(e.target.checked)} style={{ marginTop: 3 }} />
            <span>Revisé la lista y quiero emitir {plural(pending.count, 'factura', 'facturas')} por {money(pending.total)}.</span>
          </label>
          <div className="row">
            <button type="button" className="btn btn-ghost" disabled={running} onClick={onClose}>Cancelar</button>
            <button className="btn btn-accent grow" disabled={!agree || running} onClick={run}>
              {running ? `Emitiendo… ${progress} de ${pending.count}` : `Emitir ${plural(pending.count, 'factura', 'facturas')}`}
            </button>
          </div>
          {running && <p className="xs muted" style={{ margin: 0 }}>No cierres esta ventana. ARCA autoriza de a una: puede tardar unos segundos por factura.</p>}
        </div>
      )}
    </Sheet>
  );
};

/**
 * Pestaña "Facturas" de Cobrar a estudiantes.
 * canIssue: quien puede registrar pagos (payments:update) también emite, reintenta y descarta. Sin eso es solo lectura.
 */
export const FiscalInvoicesTab = ({ canIssue }: { canIssue: boolean }) => {
  const qc = useQueryClient();
  const toast = useToast();
  const [filter, setFilter] = useState<'ALL' | 'AUTHORIZED' | 'PROBLEM'>('ALL');
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [batch, setBatch] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => (setQ(search.trim()), setPage(1)), 300);
    return () => clearTimeout(t);
  }, [search]);

  const status = useQuery({ queryKey: ['fiscal-status'], queryFn: () => apiGet<FiscalStatusView>('/school/fiscal/status') });
  const active = !!status.data?.active;
  const pending = useQuery({ queryKey: ['fiscal-pending'], queryFn: () => apiGet<PendingView>('/school/fiscal/pending'), enabled: active });
  const list = useQuery({
    queryKey: ['fiscal-invoices', filter, q, page],
    queryFn: () => apiGet<ListView>(`/school/fiscal/invoices?status=${filter}&page=${page}&limit=30${q ? `&q=${encodeURIComponent(q)}` : ''}`),
    placeholderData: keepPreviousData,
    enabled: !!status.data,
  });
  const act = useMutation({
    mutationFn: (a: { method: 'POST' | 'DELETE'; path: string; body?: unknown }) => apiSend<FiscalSummary | undefined>(a.method, a.path, a.body),
    onSuccess: (inv, a) => {
      invalidateFiscal(qc);
      if (a.method === 'DELETE') return toast('Descartada: el pago volvió a quedar sin facturar');
      if (inv?.status === 'AUTHORIZED') toast(`${inv.label} ${inv.number ?? ''} autorizada`);
      else toast(inv?.message ? `ARCA no la autorizó: ${inv.message}` : 'ARCA no la autorizó. Mirá el motivo en la lista.', true);
    },
    onError: (e: Error) => (invalidateFiscal(qc), toast(e.message, true)),
  });

  if (status.error) return <ErrorBox error={status.error} retry={() => status.refetch()} />;
  if (!status.data) return <Skeleton count={2} h={80} />;
  const s = status.data;
  const issuer = s.issuer;
  const test = issuer?.environment === 'HOMOLOGACION';
  const certDays = issuer?.certificateExpiresAt ? daysUntil(issuer.certificateExpiresAt) : null;
  const p = pending.data;
  const d = list.data;
  const issueOne = (g: BillingGroup) =>
    window.confirm(`¿Emitir la ${issuer?.voucherLabel ?? 'factura'} de ${g.student} por ${money(g.amount)}?${test ? '' : '\n\nUna vez autorizada por ARCA no se puede borrar.'}`) &&
    act.mutate({ method: 'POST', path: '/school/fiscal/invoices', body: { chargeIds: g.chargeIds } });

  return (
    <div className="stack">
      {!s.active && (
        <div className="alert alert-info small">
          <Info size={18} />
          <div>
            <b>El colegio todavía no emite facturas desde Sentryx.</b> {s.blocker}
            <div style={{ marginTop: 4 }}>
              Para activarlo, el colegio tramita en ARCA su certificado digital y un punto de venta de «Web Services», y el equipo de Sentryx lo carga. Mientras tanto, los cobros y los comprobantes funcionan igual.
            </div>
          </div>
        </div>
      )}
      {issuer && (
        <Card>
          <div className="stack" style={{ gap: 6 }}>
            <div className="row-between wrap">
              <h3 className="h3 row"><Receipt size={18} /> El colegio factura como</h3>
              {test ? <Badge tone="warn">Modo de prueba</Badge> : s.active ? <Badge tone="ok">Activa</Badge> : <Badge>Apagada</Badge>}
            </div>
            <div className="small">
              <b>{issuer.legalName}</b> · CUIT {cuitLabel(issuer.cuit)} · {issuer.ivaConditionLabel}
            </div>
            <div className="small muted">
              {issuer.voucherLabel} · punto de venta {pad(issuer.pointOfSale, 5)}
              {issuer.invoiceFrom ? ` · se facturan los pagos desde el ${dmy(issuer.invoiceFrom)}` : ''}
              {issuer.certificateExpiresAt ? ` · certificado vigente hasta el ${dmy(issuer.certificateExpiresAt)}` : ''}
            </div>
            {test && <div className="alert alert-warn small"><FlaskConical size={18} /><div>Modo de prueba (homologación de ARCA): los comprobantes que emitas no tienen validez fiscal y las familias no los ven. Sirve para probar antes de facturar en serio.</div></div>}
            {certDays !== null && certDays <= 30 && (
              <div className="alert alert-danger small"><AlertTriangle size={18} /><div>{certDays <= 0 ? 'El certificado de ARCA está vencido: no se puede facturar.' : `El certificado de ARCA vence en ${plural(certDays, 'día', 'días')}.`} Hay que generar uno nuevo en ARCA y pasárselo al equipo de Sentryx.</div></div>
            )}
            <p className="xs muted" style={{ margin: 0 }}>Estos datos y el certificado los carga el equipo de Sentryx. Si algo está mal, escribinos.</p>
          </div>
        </Card>
      )}

      {s.active && issuer && (
        <Card>
          <div className="stack" style={{ gap: 10 }}>
            <div className="row-between wrap" style={{ gap: 10 }}>
              <div>
                <h3 className="h3">Pagos sin facturar</h3>
                <div className="small muted">
                  {!p ? 'Buscando…' : p.count ? <>{plural(p.count, 'pago', 'pagos')} por <b style={{ color: 'var(--text)' }}>{money(p.total)}</b>. Va una factura por estudiante y por pago.</> : 'Todos los pagos registrados ya tienen su factura.'}
                </div>
              </div>
              {canIssue && !!p?.count && <button className="btn btn-accent" onClick={() => setBatch(true)}><FileText size={16} /> Emitir todas</button>}
            </div>
            {pending.error && <ErrorBox error={pending.error} retry={() => pending.refetch()} />}
            {!!p?.count && (
              <div className="table-wrap" style={{ maxHeight: 340, overflow: 'auto' }}>
                <table className="table">
                  <thead><tr><th>Estudiante</th><th>Pagó el</th><th style={{ textAlign: 'right' }}>Importe</th>{canIssue && <th />}</tr></thead>
                  <tbody>
                    {p.groups.map((g) => (
                      <tr key={g.key}>
                        <td>{g.student}<div className="xs muted">{groupLine(g)}</div></td>
                        <td className="small">{dmy(g.paidOn)}</td>
                        <td style={{ textAlign: 'right', fontWeight: 700 }}>{money(g.amount)}</td>
                        {canIssue && <td style={{ textAlign: 'right' }}><button className="btn btn-sm" disabled={act.isPending} onClick={() => issueOne(g)}>Emitir</button></td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </Card>
      )}

      {d && (d.totals.authorized > 0 || d.totals.test > 0 || d.totals.problems > 0) && (
        <>
          <div className="row-between wrap" style={{ gap: 10 }}>
            <Chips
              value={filter}
              onChange={(v) => (setFilter(v), setPage(1))}
              items={[
                { value: 'ALL', label: 'Todas' },
                { value: 'AUTHORIZED', label: `Emitidas (${d.totals.authorized + d.totals.test})` },
                { value: 'PROBLEM', label: `Con problemas (${d.totals.problems})` },
              ]}
            />
            <div className="row" style={{ gap: 6, flex: '1 1 220px', maxWidth: 340 }}>
              <Search size={16} className="muted" />
              <input className="input" placeholder="Buscar por familiar, DNI o concepto" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Buscar facturas" />
            </div>
          </div>
          {d.totals.problems > 0 && filter !== 'AUTHORIZED' && (
            <p className="xs muted" style={{ margin: 0 }}>
              «Sin respuesta de ARCA» quiere decir que se pidió la factura y se cortó la conexión: tocá Reintentar y Sentryx averigua si ARCA la autorizó, sin emitirla dos veces.
            </p>
          )}
          {!d.data.length ? (
            <Empty title="No hay facturas con ese filtro" icon={<FileText size={28} />} />
          ) : (
            <div className="table-wrap card">
              <table className="table">
                <thead><tr><th>Factura</th><th>A nombre de</th><th>Detalle</th><th style={{ textAlign: 'right' }}>Importe</th><th /></tr></thead>
                <tbody>
                  {d.data.map((inv) => (
                    <tr key={inv.id}>
                      <td>
                        <div style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{inv.number ?? inv.label}</div>
                        <div className="xs muted">{dmy(inv.issueDate ?? inv.createdAt)}</div>
                        <FiscalBadge inv={inv} />
                      </td>
                      <td className="small">{inv.receiverName}<div className="xs muted">{inv.receiverDoc}</div></td>
                      <td className="small">
                        {inv.items.map((it) => it.description).join(' · ')}
                        {inv.status !== 'AUTHORIZED' && inv.message && <div className="xs" style={{ color: 'var(--danger)', overflowWrap: 'anywhere' }}>ARCA: {inv.message}</div>}
                      </td>
                      <td style={{ textAlign: 'right', fontWeight: 700 }}>{money(inv.amount)}</td>
                      <td>
                        <div className="row wrap" style={{ justifyContent: 'flex-end', gap: 4 }}>
                          {inv.status === 'AUTHORIZED' && <Link className="btn btn-sm btn-ghost" to={`/facturas/${inv.id}`}><FileText size={14} /> Ver</Link>}
                          {canIssue && inv.status !== 'AUTHORIZED' && (
                            <button className="btn btn-sm" disabled={act.isPending} onClick={() => act.mutate({ method: 'POST', path: `/school/fiscal/invoices/${inv.id}/retry` })}><RotateCcw size={14} /> Reintentar</button>
                          )}
                          {canIssue && inv.status !== 'AUTHORIZED' && !inv.inDoubt && (
                            <button className="btn btn-sm btn-ghost" title="Descartar: el pago vuelve a quedar sin facturar" style={{ color: 'var(--danger)' }} disabled={act.isPending} onClick={() => window.confirm('¿Descartar este comprobante? ARCA no lo autorizó: el pago vuelve a quedar sin facturar.') && act.mutate({ method: 'DELETE', path: `/school/fiscal/invoices/${inv.id}` })}>
                              <Trash2 size={14} />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {d.pagination.totalPages > 1 && (
            <div className="row" style={{ justifyContent: 'center', gap: 10 }}>
              <button className="btn btn-sm btn-ghost" disabled={page <= 1} onClick={() => setPage(page - 1)}>Anterior</button>
              <span className="small muted">Página {d.pagination.currentPage} de {d.pagination.totalPages}</span>
              <button className="btn btn-sm btn-ghost" disabled={page >= d.pagination.totalPages} onClick={() => setPage(page + 1)}>Siguiente</button>
            </div>
          )}
          {d.totals.authorized > 0 && <p className="xs muted" style={{ margin: 0 }}>{plural(d.totals.authorized, 'factura emitida', 'facturas emitidas')} por {money(d.totals.authorizedAmount)}. Las familias las ven y las descargan en «Pagos».{d.totals.test > 0 ? ` Aparte hay ${plural(d.totals.test, 'comprobante de prueba', 'comprobantes de prueba')}, sin validez.` : ''}</p>}
        </>
      )}
      {list.error && <ErrorBox error={list.error} retry={() => list.refetch()} />}
      {batch && p && issuer && <BatchSheet pending={p} issuer={issuer} onClose={() => setBatch(false)} />}
    </div>
  );
};

// ======================= Familias: bloque en "Pagos" =======================

/** Facturas de mis hijos, para ver y descargar. No muestra nada si el colegio no emitió ninguna. */
export const MyFiscalInvoices = () => {
  const q = useQuery({ queryKey: ['fiscal-mine'], queryFn: () => apiGet<MyInvoice[]>('/school/fiscal/mine') });
  if (!q.data?.length) return null;
  return (
    <section className="stack" style={{ gap: 8 }}>
      <h2 className="h2">Facturas</h2>
      <div className="card">
        {q.data.map((inv, i) => (
          <Link key={inv.id} to={`/facturas/${inv.id}`} className="row-between" style={{ gap: 10, padding: '12px 14px', borderTop: i ? '1px solid var(--border)' : undefined, color: 'inherit', textDecoration: 'none' }}>
            <div className="row" style={{ gap: 10, minWidth: 0 }}>
              <FileText size={20} className="muted" style={{ flexShrink: 0 }} />
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 700 }}>{inv.label} {inv.number?.slice(2) ?? ''}</div>
                <div className="xs muted" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{dmy(inv.issueDate)} · {inv.items.map((it) => it.description).join(' · ')}</div>
              </div>
            </div>
            <div style={{ textAlign: 'right', flexShrink: 0 }}>
              <div style={{ fontWeight: 700 }}>{money(inv.amount)}</div>
              <div className="xs" style={{ color: 'var(--primary)' }}>Ver o descargar</div>
            </div>
          </Link>
        ))}
      </div>
    </section>
  );
};
