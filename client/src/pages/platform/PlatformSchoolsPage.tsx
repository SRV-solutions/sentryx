import { FormEvent, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Building2, Copy, ExternalLink, Users, GraduationCap, Trash2, AlertTriangle, Handshake, FlaskConical, KeyRound, Send, MailX, MailCheck, FileUp } from 'lucide-react';
import { apiGet, apiSend, setSchoolId } from '../../lib/api';
import { useSchool } from '../../school/SchoolContext';
import { Badge, Empty, ErrorBox, Field, PageHeader, Sheet, Skeleton, useToast, fmtDate } from '../../ui';
import { CredentialsSheet, type Credential } from '../../school/CredentialsSheet';
import type { LevelType } from '../../school/types';
import { SchoolContractsSheet } from './SchoolContracts';
import { DemoAccountsSheet, LegalRepAccessSheet, NewDemoSchoolSheet, type DemoAccounts } from './DemoSchools';
import { ReportImportSheet } from './ReportImportSheet';
import { periodLabel, termsLabel, type ContractCharge } from '../../school/contracts';

interface SchoolRow {
  id: number;
  name: string;
  slug: string;
  cue: string | null;
  active: boolean;
  /** Colegio de demostración: datos ficticios, cuentas @example.com, no se factura. */
  isDemo: boolean;
  /** Envíos pausados: no sale ningún mail ni push hacia la gente del colegio. */
  outboundPaused: boolean;
  createdAt: string;
  levels: string[] | null;
  activeUsers: number;
  students: number;
  estimatedMonthly: number;
  /** Acuerdo comercial vigente este mes, calculado con las personas y los alumnos de hoy. */
  contract: ContractCharge | null;
  legalReps: Array<{ id: number; name: string; email: string | null; lastLogin: string | null }>;
}

const ars = (n: number) => n.toLocaleString('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 });
const slugify = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
const LEVELS: Array<[LevelType, string]> = [['INICIAL', 'Inicial'], ['PRIMARIO', 'Primario'], ['SECUNDARIO', 'Secundario']];

const NewSchoolSheet = ({ onClose, onCreated }: { onClose: () => void; onCreated: (c: Credential[], url: string) => void }) => {
  const qc = useQueryClient();
  const [f, setF] = useState({ name: '', slug: '', cue: '', levels: ['INICIAL', 'PRIMARIO', 'SECUNDARIO'] as LevelType[], year: new Date().getFullYear(), first: '', last: '', email: '', dni: '' });
  const [slugTouched, setSlugTouched] = useState(false);
  const [error, setError] = useState('');
  const create = useMutation({
    mutationFn: () =>
      apiSend<{ loginUrl: string; legalRep: { name: string; login: string; tempPassword: string | null; email: string | null } }>('POST', '/platform/schools', {
        name: f.name, slug: f.slug, cue: f.cue || null, levels: f.levels, year: f.year,
        admin: { firstName: f.first, lastName: f.last, email: f.email, dni: f.dni || null },
      }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['platform-schools'] });
      qc.invalidateQueries({ queryKey: ['schools'] });
      onCreated(r.legalRep.tempPassword ? [{ name: r.legalRep.name, login: r.legalRep.login, tempPassword: r.legalRep.tempPassword, email: r.legalRep.email }] : [], r.loginUrl);
    },
    onError: (e: Error) => setError(e.message),
  });
  const submit = (e: FormEvent) => (e.preventDefault(), setError(''), create.mutate());
  return (
    <Sheet open onClose={onClose} title="Nuevo colegio">
      <form className="stack" onSubmit={submit}>
        <Field label="Nombre del colegio"><input className="input" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value, slug: slugTouched ? f.slug : slugify(e.target.value) })} placeholder="Ej: Colegio Divina Providencia" /></Field>
        <div className="grid grid-2">
          <Field label="Identificador (link de ingreso)" hint={`app…/c/${f.slug || 'mi-colegio'}`}>
            <input className="input" required value={f.slug} onChange={(e) => (setSlugTouched(true), setF({ ...f, slug: slugify(e.target.value) }))} />
          </Field>
          <Field label="CUE (opcional)"><input className="input" value={f.cue} onChange={(e) => setF({ ...f, cue: e.target.value })} /></Field>
        </div>
        <Field label="Niveles">
          <div className="chips">
            {LEVELS.map(([v, l]) => (
              <button type="button" key={v} className={`chip ${f.levels.includes(v) ? 'active' : ''}`} onClick={() => setF({ ...f, levels: f.levels.includes(v) ? f.levels.filter((x) => x !== v) : [...f.levels, v] })}>{l}</button>
            ))}
          </div>
        </Field>
        <Field label="Ciclo lectivo"><input className="input" type="number" min={2020} max={2100} value={f.year} onChange={(e) => setF({ ...f, year: Number(e.target.value) })} /></Field>
        <h3 className="h3">Representante Legal</h3>
        <p className="xs muted">Es la máxima autoridad del colegio en Sentryx: desde su cuenta carga al resto del personal y a las familias.</p>
        <div className="grid grid-2">
          <Field label="Nombre"><input className="input" required value={f.first} onChange={(e) => setF({ ...f, first: e.target.value })} /></Field>
          <Field label="Apellido"><input className="input" required value={f.last} onChange={(e) => setF({ ...f, last: e.target.value })} /></Field>
          <Field label="Email"><input className="input" type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          <Field label="DNI (opcional)"><input className="input" inputMode="numeric" value={f.dni} onChange={(e) => setF({ ...f, dni: e.target.value })} /></Field>
        </div>
        <div className="alert alert-warn small"><MailX size={18} /><div>El colegio se crea con los <b>envíos pausados</b>: nadie recibe mails ni notificaciones hasta que los actives desde esta pantalla.</div></div>
        {error && <div className="alert alert-danger small">{error}</div>}
        <button className="btn btn-accent btn-block" disabled={create.isPending || !f.levels.length}>{create.isPending ? 'Creando…' : 'Crear colegio'}</button>
      </form>
    </Sheet>
  );
};

interface DeletionSummary {
  school: { id: number; name: string; slug: string; active: boolean };
  students: number;
  people: number;
  accountsDeleted: number;
  accountsKept: number;
  files: number;
  bytes: number;
  announcements: number;
  messages: number;
  closedStatements: number;
  billedTotal: number;
}

const size = (bytes: number) => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`);

/** Eliminación definitiva: muestra todo lo que se borra y pide escribir el identificador del colegio. */
const DeleteSchoolSheet = ({ school, onClose }: { school: SchoolRow; onClose: () => void }) => {
  const qc = useQueryClient();
  const toast = useToast();
  const [confirm, setConfirm] = useState('');
  const summary = useQuery({ queryKey: ['school-deletion', school.id], queryFn: () => apiGet<DeletionSummary>(`/platform/schools/${school.id}/deletion`) });
  const remove = useMutation({
    mutationFn: () => apiSend<{ storageError: string | null }>('DELETE', `/platform/schools/${school.id}`, { confirm }),
    onSuccess: (r) => {
      toast(r.storageError ? `Colegio eliminado. No se pudieron borrar todos los archivos del almacenamiento: ${r.storageError}` : `"${school.name}" se eliminó definitivamente`, !!r.storageError);
      qc.invalidateQueries({ queryKey: ['platform-schools'] });
      qc.invalidateQueries({ queryKey: ['platform-billing'] });
      qc.invalidateQueries({ queryKey: ['schools'] });
      onClose();
    },
    onError: (e: Error) => toast(e.message, true),
  });
  const s = summary.data;
  return (
    <Sheet open onClose={onClose} title="Eliminar colegio definitivamente">
      <div className="stack">
        <div className="alert alert-danger small">
          <AlertTriangle size={18} />
          <div><b>No se puede deshacer.</b> Se borra "{school.name}" con todos sus datos, sus archivos y las cuentas que no pertenecen a otro colegio.</div>
        </div>
        {summary.error && <ErrorBox error={summary.error} />}
        {!s && !summary.error && <Skeleton count={1} h={120} />}
        {s && (
          <ul className="small" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.8 }}>
            <li><b>{s.students}</b> alumnos con sus notas, asistencia y boletines</li>
            <li><b>{s.accountsDeleted}</b> cuentas se borran{s.accountsKept ? ` · ${s.accountsKept} se conservan porque están en otro colegio` : ''}</li>
            <li><b>{s.announcements}</b> comunicados y <b>{s.messages}</b> mensajes</li>
            <li><b>{s.files}</b> archivos ({size(s.bytes)}), también del almacenamiento</li>
            <li><b>{s.closedStatements}</b> liquidaciones cerradas ({ars(s.billedTotal)} facturados): exportá la facturación antes si la necesitás</li>
          </ul>
        )}
        <Field label={`Para confirmar, escribí el identificador: ${school.slug}`}>
          <input className="input" autoComplete="off" spellCheck={false} value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder={school.slug} />
        </Field>
        <button className="btn btn-danger btn-block" disabled={!s || confirm.trim().toLowerCase() !== school.slug || remove.isPending} onClick={() => remove.mutate()}>
          <Trash2 size={16} /> {remove.isPending ? 'Eliminando…' : 'Eliminar definitivamente'}
        </button>
      </div>
    </Sheet>
  );
};

/** Consola del equipo Sentryx: todos los colegios de la plataforma. */
export default function PlatformSchoolsPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const { switchSchool } = useSchool();
  const navigate = useNavigate();
  const link = (slug: string) => `${window.location.origin}/c/${slug}`;
  const [creating, setCreating] = useState(false);
  const [creds, setCreds] = useState<Credential[]>([]);
  const [deleting, setDeleting] = useState<SchoolRow | null>(null);
  const [contractsOf, setContractsOf] = useState<SchoolRow | null>(null);
  const [creatingDemo, setCreatingDemo] = useState(false);
  const [demoAccounts, setDemoAccounts] = useState<DemoAccounts | null>(null);
  const [accessOf, setAccessOf] = useState<SchoolRow | null>(null);
  const [importingTo, setImportingTo] = useState<SchoolRow | null>(null);
  const demoPassword = useMutation({
    mutationFn: (s: SchoolRow) => apiSend<{ password: string; accounts: DemoAccounts['accounts'] }>('POST', `/platform/schools/${s.id}/demo-password`),
    onSuccess: (r, s) => setDemoAccounts({ schoolName: s.name, loginUrl: link(s.slug), password: r.password, accounts: r.accounts }),
    onError: (e: Error) => toast(e.message, true),
  });
  const q = useQuery({ queryKey: ['platform-schools'], queryFn: () => apiGet<SchoolRow[]>('/platform/schools') });
  const toggle = useMutation({
    mutationFn: (s: SchoolRow) => apiSend('PATCH', `/platform/schools/${s.id}`, { active: !s.active }),
    onSuccess: (_r, s) => (qc.invalidateQueries({ queryKey: ['platform-schools'] }), toast(s.active ? 'Colegio suspendido' : 'Colegio reactivado')),
    onError: (e: Error) => toast(e.message, true),
  });
  const outbound = useMutation({
    mutationFn: (s: SchoolRow) => apiSend('PATCH', `/platform/schools/${s.id}`, { outboundPaused: !s.outboundPaused }),
    onSuccess: (_r, s) => {
      qc.invalidateQueries({ queryKey: ['platform-schools'] });
      qc.invalidateQueries({ queryKey: ['school-session'] });
      toast(s.outboundPaused ? 'Envíos activados: desde ahora salen mails y notificaciones' : 'Envíos pausados: no sale ningún mail ni notificación');
    },
    onError: (e: Error) => toast(e.message, true),
  });
  const toggleOutbound = (s: SchoolRow) => {
    const question = `¿Activar los envíos de "${s.name}"? Desde ahora el personal y las familias van a recibir mails y notificaciones. Lo que se frenó mientras estaba pausado no se envía.`;
    if (!s.outboundPaused || window.confirm(question)) outbound.mutate(s);
  };
  const enter = (s: SchoolRow) => {
    setSchoolId(s.id);
    switchSchool(s.id);
    navigate('/inicio');
  };

  return (
    <div className="stack-lg">
      <PageHeader
        title="Colegios"
        subtitle="Plataforma Sentryx · cada colegio es un espacio propio con sus niveles, personas y datos."
        actions={
          <div className="row wrap">
            <button className="btn btn-ghost" onClick={() => setCreatingDemo(true)}><FlaskConical size={18} /> Colegio demo</button>
            <button className="btn" onClick={() => setCreating(true)}><Plus size={18} /> Nuevo colegio</button>
          </div>
        }
      />
      {q.error && <ErrorBox error={q.error} retry={() => q.refetch()} />}
      {q.isLoading && <Skeleton count={3} h={120} />}
      {q.data && !q.data.length && <Empty icon={<Building2 size={36} strokeWidth={1.5} />} title="Todavía no hay colegios" action={<button className="btn" onClick={() => setCreating(true)}>Dar de alta el primero</button>} />}
      <div className="grid grid-auto">
        {q.data?.map((s) => (
          <div key={s.id} className="card card-pad stack" style={{ opacity: s.active ? 1 : 0.6 }}>
            <div className="row-between">
              <div className="h3">{s.name}</div>
              <span className="row" style={{ gap: 6 }}>{s.isDemo && <Badge tone="warn"><FlaskConical size={12} /> Demo</Badge>}{!s.active && <Badge tone="danger">Suspendido</Badge>}{s.outboundPaused && <Badge tone="warn"><MailX size={12} /> Envíos pausados</Badge>}</span>
            </div>
            <div className="xs muted">{(s.levels ?? []).join(' · ') || 'Sin niveles'}{s.cue ? ` · CUE ${s.cue}` : ''} · alta {fmtDate(s.createdAt)}</div>
            <div className="row wrap" style={{ gap: 6 }}>
              <Badge tone="info"><Users size={12} /> {s.activeUsers} usuarios activos</Badge>
              <Badge><GraduationCap size={12} /> {s.students} alumnos</Badge>
              <Badge tone={s.isDemo ? undefined : 'accent'}>{ars(s.estimatedMonthly)}/mes{s.isDemo ? ' · no se factura' : ''}</Badge>
            </div>
            {s.contract && (
              <div className="small">
                <Badge tone="ok"><Handshake size={12} /> {s.contract.name}</Badge> <span className="muted">{termsLabel(s.contract)} · {periodLabel(s.contract)}</span>
                {(s.contract.extraPeople > 0 || s.contract.extraStudents > 0) && (
                  <div className="xs" style={{ color: 'var(--danger)', fontWeight: 700, marginTop: 4 }}>
                    Pasó el tope: {[s.contract.extraPeople > 0 && `${s.contract.extraPeople} personas de más`, s.contract.extraStudents > 0 && `${s.contract.extraStudents} alumnos de más`].filter(Boolean).join(' y ')}
                  </div>
                )}
              </div>
            )}
            <div className="small">
              <span className="muted">Representante Legal: </span>
              {s.legalReps.length ? s.legalReps.map((r) => `${r.name}${r.lastLogin ? '' : ' (nunca ingresó)'}`).join(', ') : <b style={{ color: 'var(--danger)' }}>sin asignar</b>}
            </div>
            <div className="row">
              <input className="input grow" readOnly value={link(s.slug)} onFocus={(e) => e.target.select()} aria-label="Link de ingreso" style={{ fontSize: 13 }} />
              <button className="icon-btn" aria-label="Copiar link" onClick={() => navigator.clipboard.writeText(link(s.slug)).then(() => toast('Link copiado'))}><Copy size={16} /></button>
            </div>
            <div className="row wrap">
              <button className="btn btn-sm" onClick={() => enter(s)} disabled={!s.active}><ExternalLink size={14} /> Entrar al colegio</button>
              <button className="btn btn-sm btn-ghost" onClick={() => setAccessOf(s)} disabled={!s.active}><Send size={14} /> Dar acceso</button>
              {s.isDemo && <button className="btn btn-sm btn-ghost" disabled={demoPassword.isPending} onClick={() => window.confirm('Se genera una contraseña nueva para todos los usuarios demo de este colegio y la anterior deja de servir. ¿Seguimos?') && demoPassword.mutate(s)}><KeyRound size={14} /> Nueva clave demo</button>}
              <button className="btn btn-sm btn-ghost" onClick={() => setContractsOf(s)}><Handshake size={14} /> Acuerdo y topes</button>
              <button className="btn btn-sm btn-ghost" onClick={() => setImportingTo(s)} disabled={!s.active}><FileUp size={14} /> Importar boletines</button>
              <button className="btn btn-sm btn-ghost" disabled={outbound.isPending} onClick={() => toggleOutbound(s)}>{s.outboundPaused ? <><MailCheck size={14} /> Activar envíos</> : <><MailX size={14} /> Pausar envíos</>}</button>
              <button className="btn btn-sm btn-ghost" onClick={() => toggle.mutate(s)}>{s.active ? 'Suspender' : 'Reactivar'}</button>
              {!s.active && <button className="btn btn-sm btn-ghost" style={{ color: 'var(--danger)' }} onClick={() => setDeleting(s)}><Trash2 size={14} /> Eliminar</button>}
            </div>
            {s.active && <span className="xs muted">Para eliminarlo definitivamente, primero suspendelo.</span>}
          </div>
        ))}
      </div>
      {creating && (
        <NewSchoolSheet
          onClose={() => setCreating(false)}
          onCreated={(c, url) => {
            setCreating(false);
            toast(`Colegio creado · link: ${url}`);
            setCreds(c);
          }}
        />
      )}
      {deleting && <DeleteSchoolSheet school={deleting} onClose={() => setDeleting(null)} />}
      {contractsOf && <SchoolContractsSheet school={contractsOf} onClose={() => setContractsOf(null)} />}
      {importingTo && <ReportImportSheet school={importingTo} onClose={() => setImportingTo(null)} />}
      {creatingDemo && <NewDemoSchoolSheet onClose={() => setCreatingDemo(false)} onCreated={(d) => (setCreatingDemo(false), toast(`Colegio demo "${d.schoolName}" creado`), setDemoAccounts(d))} />}
      <DemoAccountsSheet data={demoAccounts} onClose={() => setDemoAccounts(null)} />
      {accessOf && <LegalRepAccessSheet school={accessOf} onClose={() => setAccessOf(null)} onDone={(c) => (setAccessOf(null), setCreds(c))} />}
      <CredentialsSheet items={creds} onClose={() => setCreds([])} title="Acceso de la Representante Legal" />
    </div>
  );
}
