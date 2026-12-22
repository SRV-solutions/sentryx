import { FormEvent, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, FileKey2, FlaskConical, Info, Landmark, Pencil, PlugZap, Receipt, Upload, XCircle } from 'lucide-react';
import { apiGet, apiSend } from '../../lib/api';
import { Badge, Card, ErrorBox, Field, PageHeader, Sheet, Skeleton, fmtDate, useToast } from '../../ui';
import { cuitLabel, type PaymentAccount } from '../../school/payments';

type Environment = 'HOMOLOGACION' | 'PRODUCCION';
type IssuerIva = 'MONOTRIBUTO' | 'EXENTO' | 'RESPONSABLE_INSCRIPTO';
type ReceiverIva = 'RESPONSABLE_INSCRIPTO' | 'EXENTO' | 'CONSUMIDOR_FINAL' | 'MONOTRIBUTO';

interface IssuerView {
  id: number;
  schoolId: number | null;
  cuit: string;
  legalName: string;
  address: string;
  ivaCondition: IssuerIva;
  ivaConditionLabel: string;
  grossIncome: string | null;
  activityStart: string | null;
  pointOfSale: number;
  voucherType: 11 | 6;
  voucherLabel: string;
  environment: Environment;
  enabled: boolean;
  invoiceFrom: string | null;
  /** Nunca viene el certificado ni la clave: solo cuándo se cargó, su huella y hasta cuándo sirve. */
  certificate: { loadedAt: string; fingerprint: string; subject: string; notAfter: string } | null;
  blocker: string | null;
  lastTest: { at: string; ok: boolean; message: string | null } | null;
}
interface FiscalData { cuit: string; legalName: string; ivaCondition: ReceiverIva; address: string }
interface SchoolRow { id: number; name: string; demo: boolean; active: boolean; fiscalData: FiscalData | null; fiscalDataBlocker: string | null; issuer: IssuerView | null }
interface ArcaView { secretConfigured: boolean; account: PaymentAccount | null; srv: IssuerView | null; schools: SchoolRow[] }
interface TestResult { ok: boolean; steps: Array<{ step: string; ok: boolean; detail: string }>; issuer: IssuerView }

const ISSUER_IVA: Array<[IssuerIva, string]> = [['MONOTRIBUTO', 'Responsable Monotributo'], ['EXENTO', 'IVA Sujeto Exento'], ['RESPONSABLE_INSCRIPTO', 'IVA Responsable Inscripto']];
const RECEIVER_IVA: Array<[ReceiverIva, string]> = [['EXENTO', 'IVA Sujeto Exento'], ['RESPONSABLE_INSCRIPTO', 'IVA Responsable Inscripto'], ['MONOTRIBUTO', 'Responsable Monotributo'], ['CONSUMIDOR_FINAL', 'Consumidor Final']];
const today = () => new Date().toISOString().slice(0, 10);
const pos = (n: number) => String(n).padStart(5, '0');

const IssuerBadge = ({ issuer }: { issuer: IssuerView | null }) =>
  !issuer ? <Badge>Sin cargar</Badge>
  : issuer.blocker ? <Badge tone="warn">{issuer.enabled ? 'Incompleto' : 'Apagado'}</Badge>
  : issuer.environment === 'HOMOLOGACION' ? <Badge tone="warn">De prueba</Badge>
  : <Badge tone="ok">Producción</Badge>;

/** Lo que hay cargado de un emisor, sin datos sensibles. */
const IssuerSummary = ({ issuer }: { issuer: IssuerView }) => (
  <div className="stack" style={{ gap: 4 }}>
    <div className="small"><b>{issuer.legalName}</b> · CUIT {cuitLabel(issuer.cuit)} · {issuer.ivaConditionLabel}</div>
    <div className="small muted">
      {issuer.voucherLabel} · punto de venta {pos(issuer.pointOfSale)} · {issuer.environment === 'PRODUCCION' ? 'producción' : 'homologación (prueba)'}
      {issuer.invoiceFrom ? ` · factura los pagos desde el ${fmtDate(issuer.invoiceFrom)}` : ''}
    </div>
    <div className="small muted">
      {issuer.certificate ? <>Certificado cargado el {fmtDate(issuer.certificate.loadedAt)} · vence el {fmtDate(issuer.certificate.notAfter)}</> : 'Sin certificado'}
      {issuer.lastTest && <> · última prueba {fmtDate(issuer.lastTest.at)}: {issuer.lastTest.ok ? 'bien' : 'con error'}</>}
    </div>
    {issuer.blocker && <div className="xs" style={{ color: 'var(--warn)' }}>{issuer.blocker}</div>}
  </div>
);

// ======================= Cuenta donde transfieren los colegios =======================

const AccountSheet = ({ account, onClose }: { account: PaymentAccount | null; onClose: () => void }) => {
  const qc = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState({ holder: account?.holder ?? '', cuit: account?.cuit ?? '', bank: account?.bank ?? '', cbu: account?.cbu ?? '', alias: account?.alias ?? '', instructions: account?.instructions ?? '' });
  const [error, setError] = useState('');
  const save = useMutation({
    mutationFn: () => apiSend('PUT', '/platform/arca/account', f),
    onSuccess: () => (['platform-arca', 'platform-invoices', 'billing-invoices'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })), toast('Cuenta guardada'), onClose()),
    onError: (e: Error) => setError(e.message),
  });
  const changed = !!account && (f.cbu.replace(/\D/g, '') !== (account.cbu ?? '') || f.alias.trim().toUpperCase() !== (account.alias ?? ''));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (changed && !window.confirm('Vas a cambiar la cuenta donde transfieren TODOS los colegios. ¿Confirmás que el CBU y el alias nuevos son correctos?')) return;
    save.mutate();
  };
  return (
    <Sheet open onClose={onClose} title="Cuenta donde transfieren los colegios">
      <form className="stack" onSubmit={submit}>
        <Field label="Titular"><input className="input" required maxLength={160} value={f.holder} onChange={(e) => setF({ ...f, holder: e.target.value })} /></Field>
        <div className="grid grid-2">
          <Field label="CUIT o CUIL del titular"><input className="input" required inputMode="numeric" value={f.cuit} onChange={(e) => setF({ ...f, cuit: e.target.value })} /></Field>
          <Field label="Banco o billetera"><input className="input" required maxLength={80} value={f.bank} onChange={(e) => setF({ ...f, bank: e.target.value })} /></Field>
        </div>
        <Field label="Alias"><input className="input" maxLength={20} value={f.alias} onChange={(e) => setF({ ...f, alias: e.target.value })} /></Field>
        <Field label="CBU o CVU" hint="22 dígitos. Alcanza con el alias o el CBU, pero mejor los dos."><input className="input" inputMode="numeric" maxLength={30} value={f.cbu} onChange={(e) => setF({ ...f, cbu: e.target.value })} /></Field>
        <Field label="Aclaración para los colegios (opcional)"><textarea className="input" rows={2} maxLength={500} value={f.instructions} onChange={(e) => setF({ ...f, instructions: e.target.value })} /></Field>
        {account && <div className="alert alert-warn small"><AlertTriangle size={18} /><div>Si cambiás el alias o el CBU, el resto del equipo de Sentryx recibe un aviso. Los colegios ven los datos nuevos al instante.</div></div>}
        {error && <div className="alert alert-danger small">{error}</div>}
        <div className="row">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancelar</button>
          <button className="btn btn-accent grow" disabled={save.isPending}>{save.isPending ? 'Guardando…' : 'Guardar'}</button>
        </div>
      </form>
    </Sheet>
  );
};

// ======================= Emisor (SRV o un colegio) =======================

const PemInput = ({ label, hint, file, onFile }: { label: string; hint: string; file: { name: string } | null; onFile: (f: { name: string; text: string } | null) => void }) => {
  const [error, setError] = useState('');
  const pick = async (f: File | undefined) => {
    setError('');
    if (!f) return onFile(null);
    if (f.size > 20_000) return setError('Ese archivo es demasiado grande para ser un certificado o una clave.');
    const text = await f.text();
    if (!text.includes('-----BEGIN')) return setError('No parece un archivo PEM: tiene que empezar con -----BEGIN.');
    onFile({ name: f.name, text });
  };
  return (
    <Field label={label} hint={error || hint}>
      <label className="btn btn-ghost" style={{ justifyContent: 'flex-start' }}>
        <Upload size={16} /> {file ? file.name : 'Elegir archivo'}
        <input type="file" accept=".crt,.cer,.pem,.key,.txt" hidden onChange={(e) => pick(e.target.files?.[0])} />
      </label>
    </Field>
  );
};

const IssuerSheet = ({ scope, title, issuer, demo, secretConfigured, onClose }: { scope: 'srv' | number; title: string; issuer: IssuerView | null; demo?: boolean; secretConfigured: boolean; onClose: () => void }) => {
  const qc = useQueryClient();
  const toast = useToast();
  const [current, setCurrent] = useState(issuer);
  const [f, setF] = useState({
    cuit: issuer?.cuit ?? '', legalName: issuer?.legalName ?? '', address: issuer?.address ?? '', ivaCondition: (issuer?.ivaCondition ?? 'MONOTRIBUTO') as IssuerIva,
    grossIncome: issuer?.grossIncome ?? '', activityStart: issuer?.activityStart ?? '', pointOfSale: issuer ? String(issuer.pointOfSale) : '', voucherType: (issuer?.voucherType ?? 11) as 11 | 6,
    environment: (issuer?.environment ?? 'HOMOLOGACION') as Environment, enabled: issuer?.enabled ?? false, invoiceFrom: issuer?.invoiceFrom ?? (scope === 'srv' ? '' : today()),
  });
  const [cert, setCert] = useState<{ name: string; text: string } | null>(null);
  const [key, setKey] = useState<{ name: string; text: string } | null>(null);
  const [error, setError] = useState('');
  const [test, setTest] = useState<TestResult | null>(null);
  const set = (patch: Partial<typeof f>) => setF({ ...f, ...patch });
  const refresh = () => ['platform-arca', 'platform-invoices'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));

  const save = useMutation({
    mutationFn: () =>
      apiSend<IssuerView>('PUT', `/platform/arca/issuers/${scope}`, {
        cuit: f.cuit, legalName: f.legalName, address: f.address, ivaCondition: f.ivaCondition, grossIncome: f.grossIncome || null, activityStart: f.activityStart || null,
        pointOfSale: Number(f.pointOfSale), voucherType: f.voucherType, environment: f.environment, enabled: f.enabled, invoiceFrom: scope === 'srv' ? null : f.invoiceFrom || null,
        ...(cert && key ? { certPem: cert.text, keyPem: key.text } : {}),
      }),
    onSuccess: (saved) => {
      refresh();
      setCurrent(saved);
      setCert(null);
      setKey(null);
      setTest(null);
      toast('Emisor guardado');
    },
    onError: (e: Error) => setError(e.message),
  });
  const probe = useMutation({
    mutationFn: () => apiSend<TestResult>('POST', `/platform/arca/issuers/${scope}/test`),
    onSuccess: (r) => (setTest(r), setCurrent(r.issuer), refresh()),
    onError: (e: Error) => setError(e.message),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!!cert !== !!key) return setError('El certificado y la clave privada se cargan juntos: elegí los dos archivos.');
    if (f.environment === 'PRODUCCION' && f.enabled && (!current || current.environment !== 'PRODUCCION' || !current.enabled) && !window.confirm(`Vas a activar la facturación REAL de ${f.legalName || 'este emisor'} en ARCA. Los comprobantes que se emitan tienen validez fiscal. ¿Seguimos?`)) return;
    save.mutate();
  };
  const dirty = !!cert || !!key;

  return (
    <Sheet open onClose={onClose} title={title} size="lg">
      <form className="stack" onSubmit={submit}>
        {!secretConfigured && <div className="alert alert-danger small"><AlertTriangle size={18} /><div>Falta la variable <b>ARCA_SECRET</b> en el servidor (Railway → Variables). Sin eso no se puede guardar la clave privada ni activar la facturación.</div></div>}
        <div className="grid grid-2">
          <Field label="CUIT"><input className="input" required inputMode="numeric" value={f.cuit} onChange={(e) => set({ cuit: e.target.value })} /></Field>
          <Field label="Condición frente al IVA">
            <select className="select" value={f.ivaCondition} onChange={(e) => set({ ivaCondition: e.target.value as IssuerIva })}>{ISSUER_IVA.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          </Field>
        </div>
        <Field label="Razón social" hint="Como figura en la constancia de inscripción de ARCA."><input className="input" required maxLength={160} value={f.legalName} onChange={(e) => set({ legalName: e.target.value })} /></Field>
        <Field label="Domicilio comercial"><input className="input" required maxLength={200} value={f.address} onChange={(e) => set({ address: e.target.value })} /></Field>
        <div className="grid grid-2">
          <Field label="Ingresos Brutos (opcional)" hint="Si se deja vacío, en la factura va el CUIT."><input className="input" maxLength={40} value={f.grossIncome} onChange={(e) => set({ grossIncome: e.target.value })} /></Field>
          <Field label="Inicio de actividades (opcional)"><input className="input" type="date" value={f.activityStart} onChange={(e) => set({ activityStart: e.target.value })} /></Field>
        </div>
        <div className="grid grid-2">
          <Field label="Punto de venta" hint="El de «Web Services» dado de alta en ARCA, de uso exclusivo de Sentryx."><input className="input" required inputMode="numeric" value={f.pointOfSale} onChange={(e) => set({ pointOfSale: e.target.value.replace(/\D/g, '') })} /></Field>
          <Field label="Tipo de comprobante">
            <select className="select" value={f.voucherType} onChange={(e) => set({ voucherType: Number(e.target.value) as 11 | 6 })}>
              <option value={11}>Factura C (monotributo o exento)</option>
              <option value={6}>Factura B (todo exento)</option>
            </select>
          </Field>
        </div>
        {f.voucherType === 6 && (
          <div className="alert alert-warn small"><AlertTriangle size={18} /><div>La Factura B sale con todo el importe como <b>exento de IVA</b>. Sirve solo si el emisor es responsable inscripto y lo que cobra está exento. Confirmalo con el contador antes de activarla; con IVA discriminado todavía no se emite.</div></div>
        )}
        <div className="grid grid-2">
          <Field label="Entorno" hint={demo ? 'Un colegio de demostración solo usa homologación.' : 'Primero homologación, con el certificado de prueba. Después producción, con el real.'}>
            <select className="select" value={f.environment} onChange={(e) => set({ environment: e.target.value as Environment })}>
              <option value="HOMOLOGACION">Homologación (prueba)</option>
              {!demo && <option value="PRODUCCION">Producción (real)</option>}
            </select>
          </Field>
          {scope !== 'srv' && (
            <Field label="Facturar los pagos desde" hint="Los pagos anteriores a esta fecha no se ofrecen para facturar (ya los facturó el colegio por su cuenta).">
              <input className="input" type="date" value={f.invoiceFrom} onChange={(e) => set({ invoiceFrom: e.target.value })} />
            </Field>
          )}
        </div>

        <div className="card card-pad stack" style={{ gap: 8 }}>
          <b className="small row"><FileKey2 size={16} /> Certificado digital</b>
          {current?.certificate ? (
            <div className="xs muted" style={{ overflowWrap: 'anywhere' }}>
              Cargado el {fmtDate(current.certificate.loadedAt)} · vence el {fmtDate(current.certificate.notAfter)}
              <br />{current.certificate.subject}
              <br />Huella SHA-256: {current.certificate.fingerprint}
            </div>
          ) : (
            <div className="xs muted">Todavía no hay un certificado cargado.</div>
          )}
          <div className="grid grid-2">
            <PemInput label={current?.certificate ? 'Reemplazar certificado (.crt)' : 'Certificado (.crt)'} hint="El que devuelve ARCA al subir el pedido (CSR)." file={cert} onFile={setCert} />
            <PemInput label="Clave privada (.key)" hint="La que se generó junto con el pedido. Se guarda cifrada y no se vuelve a mostrar." file={key} onFile={setKey} />
          </div>
          <p className="xs muted" style={{ margin: 0 }}>Sentryx verifica que la clave sea la de ese certificado y que el certificado sea del CUIT cargado. El de homologación y el de producción son distintos.</p>
        </div>

        <label className="row small" style={{ gap: 8, cursor: 'pointer' }}>
          <input type="checkbox" checked={f.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
          <span><b>Facturación encendida.</b> {scope === 'srv' ? 'Las cuentas mensuales de los colegios se facturan solas.' : 'El colegio puede emitir las facturas de los pagos registrados.'}</span>
        </label>
        {error && <div className="alert alert-danger small" style={{ overflowWrap: 'anywhere' }}>{error}</div>}
        <div className="row">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cerrar</button>
          <button className="btn btn-accent grow" disabled={save.isPending}>{save.isPending ? 'Guardando…' : 'Guardar'}</button>
        </div>
      </form>

      <div className="stack" style={{ marginTop: 16, borderTop: '1px solid var(--border)', paddingTop: 14 }}>
        <div className="row-between wrap" style={{ gap: 8 }}>
          <div>
            <b className="small">Probar conexión con ARCA</b>
            <div className="xs muted">Usa lo guardado: ingresa con el certificado y consulta el último comprobante. No emite nada.</div>
          </div>
          <button type="button" className="btn" disabled={probe.isPending || !current?.certificate || dirty} title={dirty ? 'Primero guardá el certificado nuevo' : undefined} onClick={() => (setError(''), setTest(null), probe.mutate())}>
            <PlugZap size={16} /> {probe.isPending ? 'Probando…' : 'Probar conexión'}
          </button>
        </div>
        {test && (
          <div className="stack" style={{ gap: 6 }}>
            {test.steps.map((s) => (
              <div key={s.step} className="row small" style={{ gap: 8, alignItems: 'flex-start' }}>
                {s.ok ? <CheckCircle2 size={18} color="var(--ok)" style={{ flexShrink: 0 }} /> : <XCircle size={18} color="var(--danger)" style={{ flexShrink: 0 }} />}
                <div style={{ minWidth: 0 }}><b>{s.step}</b><div className={s.ok ? 'muted' : undefined} style={{ overflowWrap: 'anywhere', color: s.ok ? undefined : 'var(--danger)' }}>{s.detail}</div></div>
              </div>
            ))}
            <div className={`alert ${test.ok ? 'alert-ok' : 'alert-danger'} small`}>{test.ok ? 'Todo bien: este emisor puede facturar.' : 'ARCA no dejó seguir. El texto de arriba es lo que respondió, tal cual.'}</div>
          </div>
        )}
      </div>
    </Sheet>
  );
};

// ======================= Datos fiscales del colegio (receptor de la factura de SRV) =======================

const FiscalDataSheet = ({ school, onClose }: { school: SchoolRow; onClose: () => void }) => {
  const qc = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState<FiscalData>({ cuit: school.fiscalData?.cuit ?? '', legalName: school.fiscalData?.legalName ?? '', ivaCondition: school.fiscalData?.ivaCondition ?? 'EXENTO', address: school.fiscalData?.address ?? '' });
  const [error, setError] = useState('');
  const save = useMutation({
    mutationFn: () => apiSend('PUT', `/platform/schools/${school.id}/fiscal-data`, f),
    onSuccess: () => (['platform-arca', 'platform-invoices'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })), toast('Datos fiscales guardados'), onClose()),
    onError: (e: Error) => setError(e.message),
  });
  return (
    <Sheet open onClose={onClose} title={`Datos fiscales · ${school.name}`}>
      <form className="stack" onSubmit={(e) => (e.preventDefault(), setError(''), save.mutate())}>
        <p className="small muted" style={{ margin: 0 }}>A nombre de quién sale la factura mensual de Sentryx. Es la entidad que paga: muchas veces no es el nombre del colegio, sino la asociación, fundación o congregación dueña.</p>
        <Field label="CUIT"><input className="input" required inputMode="numeric" value={f.cuit} onChange={(e) => setF({ ...f, cuit: e.target.value })} /></Field>
        <Field label="Razón social"><input className="input" required maxLength={160} value={f.legalName} onChange={(e) => setF({ ...f, legalName: e.target.value })} /></Field>
        <Field label="Condición frente al IVA" hint="Figura en la constancia de inscripción de ARCA del colegio.">
          <select className="select" value={f.ivaCondition} onChange={(e) => setF({ ...f, ivaCondition: e.target.value as ReceiverIva })}>{RECEIVER_IVA.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        </Field>
        <Field label="Domicilio (opcional)"><input className="input" maxLength={200} value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
        {error && <div className="alert alert-danger small">{error}</div>}
        <div className="row">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancelar</button>
          <button className="btn btn-accent grow" disabled={save.isPending}>{save.isPending ? 'Guardando…' : 'Guardar'}</button>
        </div>
      </form>
    </Sheet>
  );
};

// ======================= Página =======================

type Open = { kind: 'account' } | { kind: 'issuer'; scope: 'srv' | number } | { kind: 'fiscal'; schoolId: number };

/** ARCA y cobro (equipo Sentryx): cuenta de SRV, emisor de SRV y, por colegio, datos fiscales y certificado propio. */
export default function PlatformArcaPage() {
  const [open, setOpen] = useState<Open | null>(null);
  const q = useQuery({ queryKey: ['platform-arca'], queryFn: () => apiGet<ArcaView>('/platform/arca') });
  const d = q.data;
  const school = (id: number) => d?.schools.find((s) => s.id === id) ?? null;
  return (
    <div className="stack-lg">
      <PageHeader title="ARCA y cobro" subtitle="Factura electrónica de Sentryx y de cada colegio, y la cuenta donde transfieren los colegios" />
      {q.error && <ErrorBox error={q.error} retry={() => q.refetch()} />}
      {!d && !q.error && <Skeleton count={3} h={90} />}
      {d && (
        <>
          {!d.secretConfigured && (
            <div className="alert alert-danger small">
              <AlertTriangle size={18} />
              <div><b>Falta ARCA_SECRET en el servidor.</b> Es la contraseña con la que se cifran las claves privadas. Cargala en Railway → Variables (un texto largo al azar, que no cambie nunca) y volvé a desplegar. Hasta entonces no se pueden cargar certificados.</div>
            </div>
          )}
          <Card>
            <div className="stack" style={{ gap: 8 }}>
              <div className="row-between wrap">
                <h2 className="h3 row"><Landmark size={18} /> Cuenta donde transfieren los colegios</h2>
                <button className="btn btn-sm" onClick={() => setOpen({ kind: 'account' })}><Pencil size={14} /> {d.account ? 'Editar' : 'Cargar'}</button>
              </div>
              {d.account ? (
                <div className="small">
                  <b>{d.account.holder}</b> · CUIT {cuitLabel(d.account.cuit)} · {d.account.bank}
                  <div className="muted">{d.account.alias ? `Alias ${d.account.alias}` : ''}{d.account.alias && d.account.cbu ? ' · ' : ''}{d.account.cbu ? `CBU ${d.account.cbu}` : ''}</div>
                </div>
              ) : (
                <div className="small muted">Sin cargar. Mientras tanto, cada colegio ve el texto de «Datos para transferir» de su acuerdo.</div>
              )}
              <p className="xs muted" style={{ margin: 0 }}>Cada colegio la ve en Facturación, con botones para copiar el alias y el CBU, y desde ahí informa la transferencia con el comprobante.</p>
            </div>
          </Card>
          <Card>
            <div className="stack" style={{ gap: 8 }}>
              <div className="row-between wrap">
                <h2 className="h3 row"><Receipt size={18} /> Sentryx factura a los colegios</h2>
                <div className="row" style={{ gap: 8 }}>
                  <IssuerBadge issuer={d.srv} />
                  <button className="btn btn-sm" onClick={() => setOpen({ kind: 'issuer', scope: 'srv' })}><Pencil size={14} /> {d.srv ? 'Editar' : 'Cargar'}</button>
                </div>
              </div>
              {d.srv ? <IssuerSummary issuer={d.srv} /> : <div className="small muted">Sin cargar. Las cuentas mensuales se generan igual; la factura queda pendiente de emitir (o se carga el número a mano).</div>}
              {d.srv?.environment === 'HOMOLOGACION' && !d.srv.blocker && (
                <div className="alert alert-warn small"><FlaskConical size={18} /><div>En homologación las facturas son de prueba: los colegios no las ven y no reemplazan a la factura real.</div></div>
              )}
              <p className="xs muted" style={{ margin: 0 }}>Con el emisor encendido, la factura de cada cuenta mensual se emite sola el día 1, al CUIT cargado en los datos fiscales del colegio. Los colegios de demostración nunca se facturan.</p>
            </div>
          </Card>

          <h2 className="h2">Colegios</h2>
          <div className="alert alert-info small">
            <Info size={18} />
            <div><b>Datos fiscales</b>: a nombre de quién le factura Sentryx al colegio. <b>Emisor propio</b>: el certificado del colegio, para que el colegio facture a las familias con su CUIT. Son dos cosas independientes.</div>
          </div>
          <div className="table-wrap card">
            <table className="table">
              <thead><tr><th>Colegio</th><th>Datos fiscales (recibe la factura de Sentryx)</th><th>Emisor propio (factura a las familias)</th></tr></thead>
              <tbody>
                {d.schools.map((s) => (
                  <tr key={s.id} style={s.active ? undefined : { opacity: 0.6 }}>
                    <td><span style={{ fontWeight: 600 }}>{s.name}</span> {s.demo && <Badge tone="warn">Demo</Badge>}</td>
                    <td className="small">
                      {s.fiscalData ? <>{s.fiscalData.legalName}<div className="xs muted">CUIT {cuitLabel(s.fiscalData.cuit)}</div></> : <span className="muted">{s.demo ? 'No hace falta: no se factura' : 'Sin cargar'}</span>}
                      {s.fiscalData && s.fiscalDataBlocker && <div className="xs" style={{ color: 'var(--warn)' }}>{s.fiscalDataBlocker}</div>}
                      <div><button className="btn btn-sm btn-ghost" style={{ marginTop: 4 }} onClick={() => setOpen({ kind: 'fiscal', schoolId: s.id })}><Pencil size={14} /> {s.fiscalData ? 'Editar' : 'Cargar'}</button></div>
                    </td>
                    <td className="small">
                      <IssuerBadge issuer={s.issuer} />
                      {s.issuer && <div className="xs muted" style={{ marginTop: 2 }}>CUIT {cuitLabel(s.issuer.cuit)} · {s.issuer.voucherLabel} · PV {pos(s.issuer.pointOfSale)}{s.issuer.certificate ? ` · certificado hasta ${fmtDate(s.issuer.certificate.notAfter)}` : ''}</div>}
                      {s.issuer?.blocker && <div className="xs" style={{ color: 'var(--warn)' }}>{s.issuer.blocker}</div>}
                      <div><button className="btn btn-sm btn-ghost" style={{ marginTop: 4 }} onClick={() => setOpen({ kind: 'issuer', scope: s.id })}><FileKey2 size={14} /> {s.issuer ? 'Editar y probar' : 'Cargar certificado'}</button></div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {d && open?.kind === 'account' && <AccountSheet account={d.account} onClose={() => setOpen(null)} />}
      {d && open?.kind === 'issuer' && open.scope === 'srv' && <IssuerSheet scope="srv" title="Emisor de Sentryx (SRV)" issuer={d.srv} secretConfigured={d.secretConfigured} onClose={() => setOpen(null)} />}
      {d && open?.kind === 'issuer' && open.scope !== 'srv' && school(open.scope) && (
        <IssuerSheet key={open.scope} scope={open.scope} title={`Emisor · ${school(open.scope)!.name}`} issuer={school(open.scope)!.issuer} demo={school(open.scope)!.demo} secretConfigured={d.secretConfigured} onClose={() => setOpen(null)} />
      )}
      {d && open?.kind === 'fiscal' && school(open.schoolId) && <FiscalDataSheet school={school(open.schoolId)!} onClose={() => setOpen(null)} />}
    </div>
  );
}
