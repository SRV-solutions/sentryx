import { FormEvent, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Copy, LogIn, Send } from 'lucide-react';
import { apiSend } from '../../lib/api';
import { Field, Sheet, useToast } from '../../ui';
import type { Credential } from '../../school/CredentialsSheet';

export interface DemoAccounts {
  schoolName: string;
  loginUrl?: string;
  /** Contraseña compartida de todas las cuentas de relleno del colegio demo. */
  password: string;
  accounts: Array<{ role: string; login: string; description: string }>;
}

const slugify = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
const refresh = (qc: ReturnType<typeof useQueryClient>) => ['platform-schools', 'platform-billing', 'schools'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));

/** Alta de un colegio de demostración: datos ficticios y un usuario por cada rol, con emails @example.com. */
export const NewDemoSchoolSheet = ({ onClose, onCreated }: { onClose: () => void; onCreated: (d: DemoAccounts) => void }) => {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [error, setError] = useState('');
  const create = useMutation({
    mutationFn: () => apiSend<{ school: { name: string }; loginUrl: string; password: string; accounts: DemoAccounts['accounts'] }>('POST', '/platform/demo-schools', { name: name.trim(), slug }),
    onSuccess: (r) => {
      refresh(qc);
      onCreated({ schoolName: r.school.name, loginUrl: r.loginUrl, password: r.password, accounts: r.accounts });
    },
    onError: (e: Error) => setError(e.message),
  });
  const submit = (e: FormEvent) => (e.preventDefault(), setError(''), create.mutate());
  return (
    <Sheet open onClose={onClose} title="Nuevo colegio demo">
      <form className="stack" onSubmit={submit}>
        <p className="small muted">
          Arma un colegio completo para mostrar: tres niveles, cursos, alumnos, familias, notas, asistencia, convivencia y comunicados, con un usuario por cada rol.
          Todos los datos son ficticios y las cuentas usan emails <b>@example.com</b>, que no existen ni reciben correo. No se factura.
        </p>
        <Field label="Nombre del colegio" hint="Poné el del colegio que vas a visitar: es el que va a ver en pantalla.">
          <input className="input" required minLength={3} maxLength={160} value={name} onChange={(e) => (setName(e.target.value), !slugTouched && setSlug(slugify(`demo ${e.target.value}`)))} placeholder="Ej: Instituto San Antonio de Padua" />
        </Field>
        <Field label="Identificador (link de ingreso)" hint={`${window.location.origin}/c/${slug || 'demo-mi-colegio'}`}>
          <input className="input" required minLength={3} value={slug} onChange={(e) => (setSlugTouched(true), setSlug(slugify(e.target.value)))} />
        </Field>
        {error && <div className="alert alert-danger small">{error}</div>}
        <button className="btn btn-accent btn-block" disabled={create.isPending}>{create.isPending ? 'Armando el colegio… (tarda unos segundos)' : 'Crear colegio demo'}</button>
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
