import { FormEvent, useEffect, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, LogIn, Send } from 'lucide-react';
import { apiSend } from '../../lib/api';
import { Field, Sheet, useToast } from '../../ui';
import { ars } from '../../school/plans';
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
  billing?: { people: number; total: number };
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
  { type: 'SECUNDARIO', label: 'Secundario', yearsLabel: 'Años', maxYears: 6, defaults: { years: 5, divisions: 1 } },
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

/** Totales del colegio que se va a armar: personas con acceso y lo que pagaría por mes a precio de lista. */
export const DemoTotalsCard = ({ totals, billing }: { totals: DemoTotals; billing?: { people: number; total: number } }) => (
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
    <div className="row-between">
      <span className="small">Por mes, a precio de lista ({ars(totals.pricePerPerson)} por persona)</span>
      <span style={{ fontSize: 22, fontWeight: 900 }}>{ars(billing?.total ?? totals.monthly)}</span>
    </div>
    <div className="xs muted">Son unos {ars(Math.round((billing?.total ?? totals.monthly) / Math.max(1, totals.students)))} por alumno por mes.</div>
  </div>
);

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
  const [error, setError] = useState('');
  const debounced = useDebounced(config);
  const preview = useQuery({
    queryKey: ['demo-preview', debounced],
    queryFn: () => apiSend<{ totals: DemoTotals }>('POST', '/platform/demo-schools/preview', { config: debounced }),
    enabled: Object.keys(debounced.levels).length > 0,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const create = useMutation({
    mutationFn: () => apiSend<{ school: { name: string }; loginUrl: string; password: string; accounts: DemoAccounts['accounts']; totals: DemoTotals; billing: { people: number; total: number } }>('POST', '/platform/demo-schools', { name: name.trim(), slug, config }),
    onSuccess: (r) => {
      refresh(qc);
      onCreated({ schoolName: r.school.name, loginUrl: r.loginUrl, password: r.password, accounts: r.accounts, totals: r.totals, billing: r.billing });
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

        {noLevels && <div className="alert alert-warn small">Elegí al menos un nivel.</div>}
        {!noLevels && tooBig && <div className="alert alert-danger small">{tooBig.message}</div>}
        {!noLevels && !tooBig && preview.data && <DemoTotalsCard totals={preview.data.totals} />}

        {error && <div className="alert alert-danger small">{error}</div>}
        <button className="btn btn-accent btn-block" disabled={create.isPending || noLevels || !!tooBig}>{create.isPending ? 'Armando el colegio… (puede tardar hasta un minuto)' : 'Crear colegio demo'}</button>
      </form>
    </Sheet>
  );
};

/** Usuarios de un colegio demo: uno por rol, todos con la misma contraseña. Se muestra al crearlo o al pedir una clave nueva. */
export const DemoAccountsSheet = ({ data, onClose }: { data: DemoAccounts | null; onClose: () => void }) => {
  const toast = useToast();
  if (!data) return null;
  const copyAll = () =>
    navigator.clipboard
      .writeText([`${data.schoolName} (demo)`, data.loginUrl ? `Ingreso: ${data.loginUrl}` : '', `Contraseña de todos: ${data.password}`, '', ...data.accounts.map((a) => `${a.role}: ${a.login}`)].filter((l, i) => l || i === 3).join('\n'))
      .then(() => toast('Copiado'));
  // Abre el login con usuario y contraseña ya cargados (van en el #fragmento, que no viaja al servidor).
  const openAs = (a: DemoAccounts['accounts'][number]) =>
    window.open(`${window.location.origin}/login#${new URLSearchParams({ u: a.login, p: data.password, n: a.role }).toString()}`, '_blank', 'noopener');
  return (
    <Sheet open onClose={onClose} title={`Usuarios demo · ${data.schoolName}`} size="xl">
      <div className="stack">
        <div className="alert alert-warn small">
          <div>
            La contraseña se muestra <b>una sola vez</b>: copiala o guardala ahora. Si la perdés, en la tarjeta del colegio podés generar otra con "Nueva clave demo".
            <div style={{ marginTop: 4 }}><b>Entrar</b> abre el login con los datos cargados: al ingresar con esa cuenta se cierra tu sesión en este navegador. Para la demo, usalo en la tablet y en el celular.</div>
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
        {data.totals && <DemoTotalsCard totals={data.totals} billing={data.billing} />}
        <div className="table-wrap card">
          <table className="table">
            <thead><tr><th>Rol</th><th>Usuario</th><th>Qué ve</th><th /></tr></thead>
            <tbody>
              {data.accounts.map((a) => (
                <tr key={a.login}>
                  <td style={{ fontWeight: 700 }}>{a.role}</td>
                  <td className="small" style={{ fontFamily: 'ui-monospace, monospace' }}>{a.login}</td>
                  <td className="small muted">{a.description}</td>
                  <td><button className="btn btn-sm btn-ghost" onClick={() => openAs(a)}><LogIn size={14} /> Entrar</button></td>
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
          ? `Acceso listo para ${r.name}. El envío de mails no está configurado: entregale los datos en mano.`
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
