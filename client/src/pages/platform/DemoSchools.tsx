import { FormEvent, useEffect, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Link2, QrCode, Send } from 'lucide-react';
import { apiSend } from '../../lib/api';
import { Chips, Field, Sheet, useToast } from '../../ui';
import { ars, PLAN_CODES, PLAN_NAMES, type PlanCode } from '../../school/plans';
import { cycleLabel, periodLabel, type ContractCharge, type ContractTerms, type PricingMode } from '../../school/contracts';
import type { LevelType } from '../../school/types';
import type { Credential } from '../../school/CredentialsSheet';

export interface DemoAccounts {
  schoolName: string;
  loginUrl?: string;
  /** Contraseña compartida de todas las cuentas de relleno del colegio demo. */
  password: string;
  accounts: Array<{ role: string; login: string; description: string }>;
  totals?: DemoTotals;
  /** Lo que muestra la Facturación del demo recién creado. */
  billing?: { people: number; total: number; contract?: ContractCharge | null };
  /** Acuerdo con el que se creó el demo (aunque empiece más adelante). */
  contract?: ContractCharge | null;
}

interface DemoLevel { years: number; divisions: number }
interface DemoConfig { levels: Partial<Record<LevelType, DemoLevel>>; studentsPerCourse: number; guardiansPerStudent: number }
export interface DemoTotals {
  byLevel: Array<{ level: LevelType; courses: number; students: number; teachers: number; subjects: number }>;
  courses: number;
  students: number;
  guardians: number;
  teachers: number;
  staff: number;
  studentAccounts: number;
  people: number;
  pricePerPerson: number;
  monthly: number;
}

const LEVELS: Array<{ type: LevelType; label: string; yearsLabel: string; maxYears: number; defaults: DemoLevel }> = [
  { type: 'INICIAL', label: 'Inicial', yearsLabel: 'Salas', maxYears: 3, defaults: { years: 3, divisions: 1 } },
  { type: 'PRIMARIO', label: 'Primario', yearsLabel: 'Grados', maxYears: 7, defaults: { years: 7, divisions: 1 } },
  { type: 'SECUNDARIO', label: 'Secundario', yearsLabel: 'Años', maxYears: 7, defaults: { years: 5, divisions: 1 } },
];
/** Años de Primaria y Secundaria según la jurisdicción del colegio que se visita (la técnica suma un año de Secundaria). */
const STRUCTURES: Array<{ label: string; primary: number; secondary: number }> = [
  { label: 'Ciudad de Buenos Aires (7 y 5)', primary: 7, secondary: 5 },
  { label: 'Provincia de Buenos Aires (6 y 6)', primary: 6, secondary: 6 },
  { label: 'Técnica de Ciudad (7 y 6)', primary: 7, secondary: 6 },
  { label: 'Técnica de Provincia (6 y 7)', primary: 6, secondary: 7 },
];
const DEFAULT_CONFIG: DemoConfig = { levels: Object.fromEntries(LEVELS.map((l) => [l.type, l.defaults])), studentsPerCourse: 30, guardiansPerStudent: 2 };

const useDebounced = <T,>(value: T, ms = 300) => {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
};

/** Selector numérico chico: 1..max. */
const Count = ({ value, max, onChange, label }: { value: number; max: number; onChange: (n: number) => void; label: string }) => (
  <select className="select" aria-label={label} value={value} onChange={(e) => onChange(Number(e.target.value))} style={{ minWidth: 70 }}>
    {Array.from({ length: max }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
  </select>
);

/**
 * Totales del colegio que se va a armar: personas con acceso y lo que pagaría por mes. Con un acuerdo, muestra
 * el precio del acuerdo mientras rige y, al lado, el de lista.
 */
export const DemoTotalsCard = ({ totals, billing, charge }: { totals: DemoTotals; billing?: { people: number; total: number }; charge?: ContractCharge | null }) => {
  const list = charge && billing ? null : billing?.total ?? totals.monthly;
  const monthly = charge ? charge.total : (billing?.total ?? totals.monthly);
  return (
    <div className="card card-pad stack" style={{ gap: 8 }}>
      {totals.byLevel.map((l) => (
        <div key={l.level} className="row-between small">
          <span>{LEVELS.find((x) => x.type === l.level)?.label}</span>
          <span className="muted">{l.courses} cursos · {l.students} alumnos · {l.teachers} docentes · {l.subjects} materias</span>
        </div>
      ))}
      <div className="row-between small" style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
        <span>Personas con acceso</span>
        <b>{billing?.people ?? totals.people}</b>
      </div>
      <div className="xs muted">{totals.staff} de conducción y administración + {totals.teachers} docentes + {totals.guardians} familiares + {totals.studentAccounts} estudiantes de Secundario. Los {totals.students - totals.studentAccounts} alumnos de Inicial y Primario no se cobran.</div>
      {charge ? (
        <>
          <div className="row-between">
            <span className="small">Por mes con el acuerdo ({periodLabel(charge)})</span>
            <span style={{ fontSize: 22, fontWeight: 900, color: 'var(--ok, inherit)' }}>{ars(monthly)}</span>
          </div>
          <div className="xs muted">
            Plan {PLAN_NAMES[charge.includedPlan]} para todos · {charge.pricingMode === 'FLAT' ? 'monto fijo mensual' : `${ars(charge.pricePerPerson ?? 0)} por persona`}.
            {' '}A precio de lista del plan {PLAN_NAMES[charge.includedPlan]} serían {ars(charge.listTotal)}; al terminar el acuerdo vuelve al precio de lista de cada persona ({ars(totals.monthly)} en el Básico).
          </div>
        </>
      ) : (
        <div className="row-between">
          <span className="small">Por mes, a precio de lista ({ars(totals.pricePerPerson)} por persona)</span>
          <span style={{ fontSize: 22, fontWeight: 900 }}>{ars(list ?? monthly)}</span>
        </div>
      )}
      <div className="xs muted">Son unos {ars(Math.round(monthly / Math.max(1, totals.students)))} por alumno por mes.</div>
    </div>
  );
};

/** Mes actual 'AAAA-MM' y el que queda `n` meses después. */
const thisCycle = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
const addMonths = (cycle: string, n: number) => {
  const [y, m] = cycle.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
interface DemoAgreement { on: boolean; includedPlan: PlanCode; pricingMode: PricingMode; amount: string; startCycle: string; months: number }
const DEFAULT_AGREEMENT: DemoAgreement = { on: false, includedPlan: 'INTEGRAL', pricingMode: 'PER_PERSON', amount: '500', startCycle: thisCycle(), months: 3 };
const PLAN_LABELS: Record<PlanCode, string> = { BASICO: 'Básico', AMPLIADO: 'Ampliado', PROFESIONAL: 'Profesional (recibos y legajo docente)', INTEGRAL: 'Integral (acceso a todo)' };

/** El acuerdo del formulario como lo espera la API (null si es precio de lista o falta el monto). */
const agreementTerms = (a: DemoAgreement): (ContractTerms & { notes: null }) | null => {
  const value = Number(a.amount.replace(/\./g, '').replace(',', '.'));
  if (!a.on || !a.amount.trim() || !Number.isFinite(value) || value < 0) return null;
  const endCycle = addMonths(a.startCycle, a.months - 1);
  const price = a.pricingMode === 'FLAT' ? `${ars(value)} fijos por mes` : `${ars(value)} por persona`;
  return {
    name: `${PLAN_NAMES[a.includedPlan]} a ${price} · ${a.months} ${a.months === 1 ? 'mes' : 'meses'}`.slice(0, 80),
    startCycle: a.startCycle,
    endCycle,
    includedPlan: a.includedPlan,
    pricingMode: a.pricingMode,
    pricePerPerson: a.pricingMode === 'PER_PERSON' ? value : null,
    monthlyAmount: a.pricingMode === 'FLAT' ? value : null,
    maxPeople: null,
    extraPersonPrice: null,
    maxStudents: null,
    extraStudentPrice: null,
    notes: null,
  };
};

const slugify = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
const refresh = (qc: ReturnType<typeof useQueryClient>) => ['platform-schools', 'platform-billing', 'schools'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));

/**
 * Alta de un colegio de demostración a medida: se eligen niveles, años y cursos; las materias, los docentes,
 * los alumnos y las familias se arman solos. Muestra en vivo cuántas personas con acceso suma y cuánto pagaría.
 */
export const NewDemoSchoolSheet = ({ onClose, onCreated }: { onClose: () => void; onCreated: (d: DemoAccounts) => void }) => {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [config, setConfig] = useState<DemoConfig>(DEFAULT_CONFIG);
  const [agreement, setAgreement] = useState<DemoAgreement>(DEFAULT_AGREEMENT);
  const [error, setError] = useState('');
  const terms = agreementTerms(agreement);
  const debounced = useDebounced({ config, contract: terms });
  const preview = useQuery({
    queryKey: ['demo-preview', debounced],
    queryFn: () => apiSend<{ totals: DemoTotals; charge: ContractCharge | null }>('POST', '/platform/demo-schools/preview', { config: debounced.config, ...(debounced.contract ? { contract: debounced.contract } : {}) }),
    enabled: Object.keys(debounced.config.levels).length > 0,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const create = useMutation({
    mutationFn: () =>
      apiSend<{ school: { name: string }; loginUrl: string; password: string; accounts: DemoAccounts['accounts']; totals: DemoTotals; billing: DemoAccounts['billing']; contract: ContractCharge | null }>('POST', '/platform/demo-schools', {
        name: name.trim(), slug, config, ...(terms ? { contract: terms } : {}),
      }),
    onSuccess: (r) => {
      refresh(qc);
      onCreated({ schoolName: r.school.name, loginUrl: r.loginUrl, password: r.password, accounts: r.accounts, totals: r.totals, billing: r.billing, contract: r.contract });
    },
    onError: (e: Error) => setError(e.message),
  });
  const submit = (e: FormEvent) => (e.preventDefault(), setError(''), create.mutate());
  const setLevel = (type: LevelType, patch: Partial<DemoLevel> | null) =>
    setConfig((c) => {
      const levels = { ...c.levels };
      if (patch === null) delete levels[type];
      else levels[type] = { ...(levels[type] ?? LEVELS.find((l) => l.type === type)!.defaults), ...patch };
      return { ...c, levels };
    });
  const noLevels = !Object.keys(config.levels).length;
  const setDeal = (patch: Partial<DemoAgreement>) => setAgreement((a) => ({ ...a, ...patch }));
  const missingAmount = agreement.on && !terms;
  const tooBig = preview.error as Error | null;

  return (
    <Sheet open onClose={onClose} title="Nuevo colegio demo" size="xl">
      <form className="stack" onSubmit={submit}>
        <p className="small muted">
          Armá el colegio con el tamaño real del que vas a visitar: las materias de cada año, los docentes, los alumnos y las familias se crean solos, con datos ficticios y emails <b>@example.com</b> que no existen ni reciben correo. Así la Facturación del demo muestra cuánto pagaría ese colegio por mes. No se factura.
        </p>
        <div className="grid grid-2">
          <Field label="Nombre del colegio" hint="El del colegio que vas a visitar: es el que va a ver en pantalla.">
            <input className="input" required minLength={3} maxLength={160} value={name} onChange={(e) => (setName(e.target.value), !slugTouched && setSlug(slugify(`demo ${e.target.value}`)))} placeholder="Ej: Instituto San Antonio de Padua" />
          </Field>
          <Field label="Identificador (link de ingreso)" hint={`${window.location.origin}/c/${slug || 'demo-mi-colegio'}`}>
            <input className="input" required minLength={3} value={slug} onChange={(e) => (setSlugTouched(true), setSlug(slugify(e.target.value)))} />
          </Field>
        </div>

        <h3 className="h3">Niveles y cursos</h3>
        <div className="chips" style={{ flexWrap: 'wrap' }}>
          {STRUCTURES.map((x) => {
            const active = config.levels.PRIMARIO?.years === x.primary && config.levels.SECUNDARIO?.years === x.secondary;
            return (
              <button type="button" key={x.label} className={`chip ${active ? 'active' : ''}`} onClick={() => setConfig((c) => ({ ...c, levels: { ...c.levels, ...(c.levels.PRIMARIO ? { PRIMARIO: { ...c.levels.PRIMARIO, years: x.primary } } : {}), ...(c.levels.SECUNDARIO ? { SECUNDARIO: { ...c.levels.SECUNDARIO, years: x.secondary } } : {}) } }))}>{x.label}</button>
            );
          })}
        </div>
        <div className="table-wrap card">
          <table className="table">
            <thead><tr><th>Nivel</th><th>Cuántos años tiene</th><th>Cursos por año</th><th style={{ textAlign: 'right' }}>Total</th></tr></thead>
            <tbody>
              {LEVELS.map((l) => {
                const on = config.levels[l.type];
                return (
                  <tr key={l.type} style={{ opacity: on ? 1 : 0.55 }}>
                    <td>
                      <label className="row" style={{ gap: 8, cursor: 'pointer', fontWeight: 700 }}>
                        <input type="checkbox" checked={!!on} onChange={(e) => setLevel(l.type, e.target.checked ? {} : null)} /> {l.label}
                      </label>
                    </td>
                    <td>{on ? <span className="row" style={{ gap: 6 }}><Count label={`${l.yearsLabel} de ${l.label}`} value={on.years} max={l.maxYears} onChange={(years) => setLevel(l.type, { years })} /> <span className="xs muted">{l.yearsLabel.toLowerCase()}</span></span> : <span className="muted small">No tiene</span>}</td>
                    <td>{on && <Count label={`Cursos por año de ${l.label}`} value={on.divisions} max={6} onChange={(divisions) => setLevel(l.type, { divisions })} />}</td>
                    <td className="small" style={{ textAlign: 'right' }}>{on ? `${on.years * on.divisions} cursos` : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="grid grid-2">
          <Field label="Alumnos por curso">
            <input className="input" type="number" min={1} max={45} required value={config.studentsPerCourse} onChange={(e) => setConfig({ ...config, studentsPerCourse: Math.max(1, Math.min(45, Number(e.target.value) || 1)) })} />
          </Field>
          <Field label="Familiares con acceso por alumno" hint="Cada madre, padre o tutor con acceso es una persona que se cobra.">
            <select className="select" value={config.guardiansPerStudent} onChange={(e) => setConfig({ ...config, guardiansPerStudent: Number(e.target.value) })}>
              <option value={1}>1 por alumno</option>
              <option value={2}>2 por alumno</option>
            </select>
          </Field>
        </div>

        <h3 className="h3">Plan del demo</h3>
        <Chips value={agreement.on ? 'deal' : 'list'} onChange={(v) => setDeal({ on: v === 'deal' })} items={[{ value: 'list', label: 'Precio de lista' }, { value: 'deal', label: 'Con un acuerdo' }]} />
        {agreement.on && (
          <div className="card card-pad stack" style={{ gap: 10 }}>
            <p className="xs muted" style={{ margin: 0 }}>Mientras rige, todo el colegio tiene las funciones del plan elegido y la Facturación muestra este precio. Al terminar, vuelve al precio de lista. Después lo podés cambiar desde "Acuerdo y topes".</p>
            <div className="grid grid-2">
              <Field label="Plan incluido para todos">
                <select className="select" value={agreement.includedPlan} onChange={(e) => setDeal({ includedPlan: e.target.value as PlanCode })}>
                  {PLAN_CODES.map((code) => <option key={code} value={code}>{PLAN_LABELS[code]}</option>)}
                </select>
              </Field>
              <Field label="Cómo se cobra">
                <Chips value={agreement.pricingMode} onChange={(pricingMode) => setDeal({ pricingMode })} items={[{ value: 'PER_PERSON', label: 'Por persona' }, { value: 'FLAT', label: 'Monto fijo por mes' }]} />
              </Field>
              <Field label={agreement.pricingMode === 'FLAT' ? 'Monto fijo por mes, por todo el colegio' : 'Precio por persona, por mes'}>
                <input className="input" inputMode="decimal" required value={agreement.amount} onChange={(e) => setDeal({ amount: e.target.value })} placeholder={agreement.pricingMode === 'FLAT' ? '400000' : '500'} />
              </Field>
              <Field label="Desde y durante" hint={`Rige ${periodLabel({ startCycle: agreement.startCycle, endCycle: addMonths(agreement.startCycle, agreement.months - 1) })}.`}>
                <div className="row" style={{ gap: 8 }}>
                  <input className="input" type="month" required aria-label="Desde" value={agreement.startCycle} onChange={(e) => e.target.value && setDeal({ startCycle: e.target.value })} />
                  <select className="select" aria-label="Durante" value={agreement.months} onChange={(e) => setDeal({ months: Number(e.target.value) })} style={{ minWidth: 120 }}>
                    {[1, 2, 3, 4, 6, 9, 12, 18, 24].map((n) => <option key={n} value={n}>{n} {n === 1 ? 'mes' : 'meses'}</option>)}
                  </select>
                </div>
              </Field>
            </div>
            {agreement.startCycle > thisCycle() && <div className="xs muted">Empieza en {cycleLabel(agreement.startCycle)}: hasta entonces el demo se ve con el precio de lista.</div>}
          </div>
        )}

        {noLevels && <div className="alert alert-warn small">Elegí al menos un nivel.</div>}
        {!noLevels && tooBig && <div className="alert alert-danger small">{tooBig.message}</div>}
        {missingAmount && <div className="alert alert-warn small">Poné el precio del acuerdo.</div>}
        {!noLevels && !tooBig && preview.data && <DemoTotalsCard totals={preview.data.totals} charge={preview.data.charge} />}

        {error && <div className="alert alert-danger small">{error}</div>}
        <button className="btn btn-accent btn-block" disabled={create.isPending || noLevels || !!tooBig || missingAmount}>{create.isPending ? 'Armando el colegio… (puede tardar hasta un minuto)' : 'Crear colegio demo'}</button>
      </form>
    </Sheet>
  );
};

/** Usuarios de un colegio demo: uno por rol, todos con la misma contraseña. Se muestra al crearlo o al pedir una clave nueva. */
export const DemoAccountsSheet = ({ data, onClose }: { data: DemoAccounts | null; onClose: () => void }) => {
  const toast = useToast();
  const [qr, setQr] = useState<{ role: string; login: string; img: string } | null>(null);
  useEffect(() => setQr(null), [data]);
  if (!data) return null;
  const copyAll = () =>
    navigator.clipboard
      .writeText([`${data.schoolName} (demo)`, data.loginUrl ? `Ingreso: ${data.loginUrl}` : '', `Contraseña de todos: ${data.password}`, '', ...data.accounts.map((a) => `${a.role}: ${a.login}`)].filter((l, i) => l || i === 3).join('\n'))
      .then(() => toast('Copiado'));
  type Account = DemoAccounts['accounts'][number];
  // Enlace al ingreso con usuario y contraseña ya cargados (van en el #fragmento, que no viaja al servidor).
  const linkOf = (a: Account) => `${window.location.origin}/login#${new URLSearchParams({ u: a.login, p: data.password, n: a.role }).toString()}`;
  const copyLink = (a: Account) => navigator.clipboard.writeText(linkOf(a)).then(() => toast(`Enlace de ${a.role} copiado`));
  const showQr = async (a: Account) => {
    const QRCode = await import('qrcode');
    setQr({ role: a.role, login: a.login, img: await QRCode.toDataURL(linkOf(a), { width: 240, margin: 1, color: { dark: '#000000', light: '#ffffff' } }) });
  };
  return (
    <Sheet open onClose={onClose} title={`Usuarios demo · ${data.schoolName}`} size="xl">
      <div className="stack">
        <div className="alert alert-warn small">
          <div>
            La contraseña se muestra <b>una sola vez</b>: copiala o guardala ahora. Si la perdés, en la tarjeta del colegio podés generar otra con "Nueva clave demo".
            <div style={{ marginTop: 4 }}>Para la demo, tocá <b>QR</b> y escanealo con la tablet o el celular: se abre el ingreso con el usuario y la contraseña ya cargados. <b>Enlace</b> copia ese mismo acceso para pegarlo donde quieras. Si lo abrís en este navegador, entra con esa cuenta y se cierra tu sesión de acá.</div>
          </div>
        </div>
        <div className="card card-pad row-between wrap">
          <div>
            <div className="xs muted">Contraseña de todos los usuarios demo</div>
            <div style={{ fontSize: 26, fontWeight: 900, letterSpacing: '0.02em', fontFamily: 'ui-monospace, monospace' }}>{data.password}</div>
            {data.loginUrl && <div className="xs muted">Ingreso: {data.loginUrl}</div>}
          </div>
          <button className="btn btn-ghost" onClick={copyAll}><Copy size={16} /> Copiar todo</button>
        </div>
        {data.totals && <DemoTotalsCard totals={data.totals} billing={data.billing} charge={data.contract ?? data.billing?.contract ?? null} />}
        {qr && (
          <div className="card card-pad row wrap" style={{ gap: 16, alignItems: 'center' }}>
            <img src={qr.img} alt={`QR para entrar como ${qr.role}`} width={200} height={200} style={{ borderRadius: 12, border: '1px solid var(--border)', background: '#fff' }} />
            <div className="stack grow" style={{ gap: 6, minWidth: 220 }}>
              <div className="h3">Entrar como {qr.role}</div>
              <div className="small" style={{ fontFamily: 'ui-monospace, monospace' }}>{qr.login}</div>
              <p className="small muted">Escanealo con la cámara del dispositivo donde querés abrir esta cuenta y tocá Ingresar. Si ahí había otra cuenta abierta, se cambia por esta.</p>
              <button className="btn btn-sm btn-ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setQr(null)}>Ocultar QR</button>
            </div>
          </div>
        )}
        <div className="table-wrap card">
          <table className="table">
            <thead><tr><th>Rol</th><th>Usuario</th><th>Qué ve</th><th /></tr></thead>
            <tbody>
              {data.accounts.map((a) => (
                <tr key={a.login}>
                  <td style={{ fontWeight: 700 }}>{a.role}</td>
                  <td className="small" style={{ fontFamily: 'ui-monospace, monospace' }}>{a.login}</td>
                  <td className="small muted">{a.description}</td>
                  <td>
                    <span className="row" style={{ gap: 6, justifyContent: 'flex-end', flexWrap: 'nowrap' }}>
                      <button className="btn btn-sm btn-ghost" onClick={() => showQr(a)}><QrCode size={14} /> QR</button>
                      <button className="btn btn-sm btn-ghost" onClick={() => copyLink(a)}><Link2 size={14} /> Enlace</button>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Sheet>
  );
};

/**
 * Acceso de la Representante Legal real: en un colegio demo, la cuenta de relleno pasa a ser la suya.
 * Le llega un mail con sus datos de ingreso y un botón para entrar directo.
 */
export const LegalRepAccessSheet = ({ school, onClose, onDone }: { school: { id: number; name: string; isDemo: boolean }; onClose: () => void; onDone: (c: Credential[]) => void }) => {
  const qc = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState({ firstName: '', lastName: '', email: '' });
  const [error, setError] = useState('');
  const grant = useMutation({
    mutationFn: () => apiSend<{ mode: 'new' | 'resent' | 'existing'; name: string; emailed: boolean; credentials: Credential[] }>('POST', `/platform/schools/${school.id}/legal-rep-access`, { firstName: f.firstName.trim(), lastName: f.lastName.trim(), email: f.email.trim().toLowerCase() }),
    onSuccess: (r) => {
      refresh(qc);
      toast(
        !r.emailed
          ? `Acceso listo para ${r.name}. No se le envió ningún mail (envíos pausados o sin configurar): entregale los datos en mano.`
          : r.mode === 'existing'
            ? `${r.name} ya tenía cuenta en Sentryx: le avisamos por mail que ahora tiene acceso a este colegio.`
            : r.mode === 'resent'
              ? `Le reenviamos el acceso a ${r.name} con una contraseña nueva.`
              : `Le enviamos el acceso a ${r.name} por mail.`,
        !r.emailed
      );
      onDone(r.credentials);
    },
    onError: (e: Error) => setError(e.message),
  });
  const submit = (e: FormEvent) => (e.preventDefault(), setError(''), grant.mutate());
  return (
    <Sheet open onClose={onClose} title={`Dar acceso · ${school.name}`}>
      <form className="stack" onSubmit={submit}>
        <p className="small muted">
          {school.isDemo
            ? 'La Representante Legal de relleno del colegio demo pasa a ser esta persona.'
            : 'Suma a esta persona como Representante Legal del colegio.'}{' '}
          Le llega un mail con su usuario, una contraseña temporal y un botón para entrar directo desde el celular o la computadora. Si ya la cargaste y nunca ingresó, volver a enviarlo le genera una contraseña nueva.
        </p>
        <div className="grid grid-2">
          <Field label="Nombre"><input className="input" required maxLength={80} value={f.firstName} onChange={(e) => setF({ ...f, firstName: e.target.value })} /></Field>
          <Field label="Apellido"><input className="input" required maxLength={80} value={f.lastName} onChange={(e) => setF({ ...f, lastName: e.target.value })} /></Field>
        </div>
        <Field label="Email" hint="El real de la persona: ahí le llegan sus datos de ingreso.">
          <input className="input" type="email" required autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={120} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} placeholder="nombre@colegio.edu.ar" />
        </Field>
        {error && <div className="alert alert-danger small">{error}</div>}
        <button className="btn btn-accent btn-block" disabled={grant.isPending}><Send size={16} /> {grant.isPending ? 'Enviando…' : 'Dar acceso y enviar el mail'}</button>
      </form>
    </Sheet>
  );
};
