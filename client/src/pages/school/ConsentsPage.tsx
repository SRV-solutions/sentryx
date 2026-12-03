import { FormEvent, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronRight, FileSignature, Paperclip, Plus, X } from 'lucide-react';
import { apiGet, apiSend, type UploadedFile } from '../../lib/api';
import { useSchool } from '../../school/SchoolContext';
import { Entity, Action } from '../../school/permissions';
import { Badge, Card, Chips, Empty, ErrorBox, Field, PageHeader, Sheet, Skeleton, Tabs, fmtDate, useToast } from '../../ui';
import type { Structure } from '../../school/types';
import { Attachments } from './AnnouncementComposePage';

export type ConsentMode = 'ACCEPT' | 'CHOICE';
export type ConsentStatus = 'PENDING' | 'ACCEPTED' | 'DECLINED';
interface Attachment { fileId?: number; name: string; url: string; size?: number; type?: string; deleted?: boolean }
interface ConsentSummary {
  id: number; title: string; mode: ConsentMode; dueDate: string | null; closedAt: string | null; createdAt: string; createdBy: string;
  audienceLabel: string; total: number; accepted: number; declined: number; pending: number;
}
interface MyConsent {
  id: number; title: string; body: string; mode: ConsentMode; dueDate: string | null; closedAt: string | null; createdAt: string; createdBy: string | null;
  attachments: Attachment[]; pending: boolean;
  children: Array<{ id: number; studentId: number; firstName: string; lastName: string; status: ConsentStatus; respondedAt: string | null; respondedBy: string | null; comment: string | null; byMe: boolean }>;
}

export const MODE_LABELS: Record<ConsentMode, string> = { ACCEPT: 'Leer y aceptar', CHOICE: 'Autorizar o no' };
export const consentBadge = (status: ConsentStatus, mode: ConsentMode) =>
  status === 'ACCEPTED' ? <Badge tone="ok">{mode === 'CHOICE' ? 'Autorizó' : 'Aceptó'}</Badge> : status === 'DECLINED' ? <Badge tone="danger">No autorizó</Badge> : <Badge tone="warn">Sin responder</Badge>;

export const AttachmentLinks = ({ list }: { list: Attachment[] }) =>
  list.length ? (
    <div className="row wrap" style={{ gap: 6 }}>
      {list.map((a, i) => (a.deleted || !a.url ? <span key={i} className="badge"><Paperclip size={12} /> {a.name} (no disponible)</span> : <a key={i} href={a.url} target="_blank" rel="noreferrer" className="btn btn-sm btn-ghost"><Paperclip size={14} /> {a.name}</a>))}
    </div>
  ) : null;

// ======================= Familias =======================

const ChildResponse = ({ form, child }: { form: MyConsent; child: MyConsent['children'][number] }) => {
  const qc = useQueryClient();
  const toast = useToast();
  const [changing, setChanging] = useState(false);
  const [comment, setComment] = useState(child.comment ?? '');
  const respond = useMutation({
    mutationFn: (decision: 'ACCEPTED' | 'DECLINED') => apiSend('POST', `/school/consents/${form.id}/respond`, { studentId: child.studentId, decision, comment: comment.trim() || null }),
    onSuccess: (_r, decision) => {
      qc.invalidateQueries({ queryKey: ['consents-mine'] });
      qc.invalidateQueries({ queryKey: ['school-session'] });
      setChanging(false);
      toast(decision === 'ACCEPTED' ? (form.mode === 'CHOICE' ? 'Listo: quedó autorizado' : 'Listo: quedó aceptada') : 'Listo: quedó registrado que no autorizás');
    },
    onError: (e: Error) => toast(e.message, true),
  });
  const open = !form.closedAt;
  const answering = open && (child.status === 'PENDING' || changing);
  return (
    <div className="list-item" style={{ alignItems: 'flex-start', flexDirection: 'column', gap: 8 }}>
      <div className="row-between" style={{ width: '100%', gap: 8 }}>
        <b>{child.firstName} {child.lastName}</b>
        {consentBadge(child.status, form.mode)}
      </div>
      {child.status !== 'PENDING' && !changing && (
        <div className="xs muted">
          {child.byMe ? 'Respondiste vos' : `Respondió ${child.respondedBy ?? 'otro familiar'}`}{child.respondedAt && ` el ${fmtDate(child.respondedAt, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`}
          {child.comment && <> · “{child.comment}”</>}
          {open && form.mode === 'CHOICE' && <> · <button className="link-btn" style={{ background: 'none', border: 0, padding: 0, color: 'var(--primary)', cursor: 'pointer', font: 'inherit' }} onClick={() => setChanging(true)}>Cambiar respuesta</button></>}
        </div>
      )}
      {answering && (
        <div className="stack" style={{ gap: 8, width: '100%' }}>
          {form.mode === 'CHOICE' && <input className="input" maxLength={500} placeholder="Comentario para la escuela (opcional)" value={comment} onChange={(e) => setComment(e.target.value)} />}
          <div className="row wrap" style={{ gap: 8 }}>
            {form.mode === 'CHOICE' ? (
              <>
                <button className="btn btn-accent" disabled={respond.isPending} onClick={() => respond.mutate('ACCEPTED')}><Check size={16} /> Autorizo</button>
                <button className="btn btn-ghost" disabled={respond.isPending} onClick={() => respond.mutate('DECLINED')}><X size={16} /> No autorizo</button>
              </>
            ) : (
              <button className="btn btn-accent" disabled={respond.isPending} onClick={() => respond.mutate('ACCEPTED')}><Check size={16} /> Leí y acepto</button>
            )}
            {changing && <button className="btn btn-ghost" onClick={() => setChanging(false)}>Cancelar</button>}
          </div>
          <span className="xs muted">Queda registrado con tu nombre, la fecha y la hora.</span>
        </div>
      )}
      {!open && child.status === 'PENDING' && <span className="xs muted">La escuela ya cerró esta conformidad.</span>}
    </div>
  );
};

const FamilyConsents = () => {
  const q = useQuery({ queryKey: ['consents-mine'], queryFn: () => apiGet<MyConsent[]>('/school/consents/mine') });
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  if (q.error) return <ErrorBox error={q.error} retry={() => q.refetch()} />;
  if (!q.data) return <Skeleton count={2} h={140} />;
  if (!q.data.length) return <Empty icon={<FileSignature size={36} strokeWidth={1.5} />} title="No hay conformidades" text="Cuando la escuela te pida que aceptes un reglamento o autorices una salida, aparece acá." />;
  return (
    <div className="stack">
      {q.data.map((f) => {
        const long = f.body.length > 420;
        const show = !long || expanded[f.id] || f.pending;
        return (
          <Card key={f.id}>
            <div className="stack" style={{ gap: 10 }}>
              <div className="row-between wrap" style={{ gap: 8 }}>
                <h2 className="h3" style={{ margin: 0 }}>{f.title}</h2>
                <div className="row" style={{ gap: 6 }}>
                  {f.pending && <Badge tone="warn">Falta tu respuesta</Badge>}
                  {f.closedAt && <Badge>Cerrada</Badge>}
                </div>
              </div>
              <div className="xs muted">{f.createdBy ? `${f.createdBy} · ` : ''}{fmtDate(f.createdAt, { day: 'numeric', month: 'short' })}{f.dueDate && ` · responder hasta el ${fmtDate(f.dueDate, { day: 'numeric', month: 'long' })}`}</div>
              <div className="small" style={{ whiteSpace: 'pre-wrap', ...(show ? {} : { maxHeight: 120, overflow: 'hidden', maskImage: 'linear-gradient(#000 60%, transparent)' }) }}>{f.body}</div>
              {long && !f.pending && <button className="btn btn-sm btn-ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setExpanded((x) => ({ ...x, [f.id]: !x[f.id] }))}>{expanded[f.id] ? 'Ver menos' : 'Leer todo'}</button>}
              <AttachmentLinks list={f.attachments} />
              <div className="card list" style={{ overflow: 'hidden' }}>
                {f.children.map((c) => <ChildResponse key={c.id} form={f} child={c} />)}
              </div>
            </div>
          </Card>
        );
      })}
    </div>
  );
};

// ======================= Quien las pide =======================

const TEMPLATES: Array<{ label: string; title: string; mode: ConsentMode; body: string }> = [
  {
    label: 'Reglamento de convivencia', mode: 'ACCEPT', title: `Reglamento de convivencia ${new Date().getFullYear() + (new Date().getMonth() >= 9 ? 1 : 0)}`,
    body: 'Les compartimos el reglamento de convivencia de la institución (adjunto). Les pedimos que lo lean junto con su hijo/a y confirmen que lo conocen y aceptan.',
  },
  {
    label: 'Uso de imagen', mode: 'CHOICE', title: 'Autorización de uso de imagen',
    body: 'Durante el año tomamos fotos y videos de actividades escolares (actos, proyectos, salidas) para comunicarlas en nuestros canales institucionales (sitio web y redes sociales). Les pedimos que nos indiquen si autorizan que aparezca la imagen de su hijo/a. Pueden cambiar la respuesta cuando quieran mientras esté abierta.',
  },
  {
    label: 'Salida educativa', mode: 'CHOICE', title: 'Autorización para la salida educativa',
    body: 'Destino: \nFecha y horario: \nTraslado: \nCosto: \nQué tienen que llevar: \n\nLes pedimos que autoricen (o no) la participación de su hijo/a.',
  },
  {
    label: 'Contrato educativo', mode: 'ACCEPT', title: 'Contrato educativo y reglamento de pagos',
    body: 'Adjuntamos el contrato educativo y el reglamento de aranceles del próximo ciclo lectivo. Al aceptar, confirman que lo leyeron y están de acuerdo con sus condiciones.',
  },
];

const NewConsentSheet = ({ onClose }: { onClose: () => void }) => {
  const { session } = useSchool();
  const qc = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState({ title: '', body: '', mode: 'ACCEPT' as ConsentMode, dueDate: '', type: 'SCHOOL' as 'SCHOOL' | 'LEVEL' | 'DIVISION', ids: [] as number[], notify: true });
  const [files, setFiles] = useState<UploadedFile[]>([]);
  const [error, setError] = useState('');
  const structure = useQuery({ queryKey: ['structure'], queryFn: () => apiGet<Structure>('/school/structure') });
  const [audience, setAudience] = useState({ type: f.type, ids: f.ids });
  useEffect(() => {
    const t = setTimeout(() => setAudience({ type: f.type, ids: f.ids }), 300);
    return () => clearTimeout(t);
  }, [f.type, f.ids]);
  const preview = useQuery({
    queryKey: ['consent-preview', audience],
    queryFn: () => apiSend<{ students: number; divisions: number; families: number; label: string }>('POST', '/school/consents/preview', { audience }),
    enabled: audience.type === 'SCHOOL' || audience.ids.length > 0,
    retry: false,
  });
  const create = useMutation({
    mutationFn: () => apiSend<{ id: number; students: number }>('POST', '/school/consents', {
      title: f.title.trim(), body: f.body.trim(), mode: f.mode, dueDate: f.dueDate || null, audience: { type: f.type, ids: f.ids }, attachments: files.map((x) => ({ fileId: x.fileId })), notifyFamilies: f.notify,
    }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['consents'] });
      toast(`Conformidad enviada por ${r.students} alumno${r.students === 1 ? '' : 's'}${f.notify ? '. Les avisamos a las familias.' : ''}`);
      onClose();
    },
    onError: (e: Error) => setError(e.message),
  });
  const levels = structure.data?.levels ?? [];
  const divisions = structure.data?.divisions ?? [];
  const toggle = (id: number) => setF((x) => ({ ...x, ids: x.ids.includes(id) ? x.ids.filter((i) => i !== id) : [...x.ids, id] }));
  const submit = (e: FormEvent) => (e.preventDefault(), setError(''), create.mutate());
  return (
    <Sheet open onClose={onClose} title="Pedir una conformidad" size="lg">
      <form className="stack" onSubmit={submit}>
        <div className="stack" style={{ gap: 6 }}>
          <span className="xs muted">Empezar de un modelo</span>
          <div className="chips" style={{ flexWrap: 'wrap' }}>
            {TEMPLATES.map((t) => <button type="button" key={t.label} className="chip" onClick={() => setF((x) => ({ ...x, title: t.title, body: t.body, mode: t.mode }))}>{t.label}</button>)}
          </div>
        </div>
        <Field label="Título"><input className="input" required minLength={3} maxLength={160} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="Ej: Autorización para la salida al Planetario" /></Field>
        <Field label="Texto" hint="Lo que la familia lee antes de responder. Si hay un reglamento o contrato, adjuntalo abajo.">
          <textarea className="input" required minLength={10} rows={7} maxLength={20000} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} />
        </Field>
        <Field label="Qué tienen que responder">
          <Chips value={f.mode} onChange={(mode) => setF({ ...f, mode })} items={[{ value: 'ACCEPT', label: 'Leí y acepto' }, { value: 'CHOICE', label: 'Autorizo / No autorizo' }]} />
        </Field>
        <div className="grid grid-2">
          <Field label="Responder hasta (opcional)"><input className="input" type="date" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></Field>
        </div>
        <Field label="Para quién">
          <Chips value={f.type} onChange={(type) => setF({ ...f, type, ids: [] })} items={[{ value: 'SCHOOL', label: 'Todo el colegio' }, { value: 'LEVEL', label: 'Niveles' }, { value: 'DIVISION', label: 'Cursos' }]} />
        </Field>
        {f.type === 'LEVEL' && <div className="chips" style={{ flexWrap: 'wrap' }}>{levels.map((l) => <button type="button" key={l.id} className={`chip ${f.ids.includes(l.id) ? 'active' : ''}`} onClick={() => toggle(l.id)}>{l.name}</button>)}</div>}
        {f.type === 'DIVISION' && (
          <div className="stack" style={{ gap: 6 }}>
            {levels.map((l) => {
              const own = divisions.filter((d) => d.levelId === l.id);
              return own.length ? (
                <div key={l.id}>
                  <div className="xs muted" style={{ marginBottom: 4 }}>{l.name}</div>
                  <div className="chips" style={{ flexWrap: 'wrap' }}>{own.map((d) => <button type="button" key={d.id} className={`chip ${f.ids.includes(d.id) ? 'active' : ''}`} onClick={() => toggle(d.id)}>{d.name}</button>)}</div>
                </div>
              ) : null;
            })}
          </div>
        )}
        {session?.features?.fileUploads !== false && <Field label="Adjuntos (opcional)"><Attachments files={files} setFiles={setFiles} max={5} purpose="ANNOUNCEMENT" library /></Field>}
        <label className="check"><input type="checkbox" checked={f.notify} onChange={(e) => setF({ ...f, notify: e.target.checked })} /> <span>Avisar a las familias (plataforma, celular y mail)</span></label>
        {preview.data && (
          <div className="alert alert-info small"><div>Se pide por <b>{preview.data.students} alumno{preview.data.students === 1 ? '' : 's'}</b> de {preview.data.divisions} curso{preview.data.divisions === 1 ? '' : 's'} ({preview.data.label}). Responde un familiar por alumno; le llega a {preview.data.families} familiar{preview.data.families === 1 ? '' : 'es'}.</div></div>
        )}
        {error && <div className="alert alert-danger small">{error}</div>}
        <button className="btn btn-accent btn-block" disabled={create.isPending || !preview.data?.students}>{create.isPending ? 'Enviando…' : 'Enviar a las familias'}</button>
      </form>
    </Sheet>
  );
};

const StaffConsents = () => {
  const { can } = useSchool();
  const [creating, setCreating] = useState(false);
  const q = useQuery({ queryKey: ['consents'], queryFn: () => apiGet<ConsentSummary[]>('/school/consents') });
  const canCreate = can(Entity.CONSENTS, Action.CREATE);
  return (
    <div className="stack">
      {canCreate && <button className="btn btn-accent" style={{ alignSelf: 'flex-start' }} onClick={() => setCreating(true)}><Plus size={16} /> Pedir una conformidad</button>}
      {q.error && <ErrorBox error={q.error} retry={() => q.refetch()} />}
      {!q.data && !q.error && <Skeleton count={3} h={90} />}
      {q.data && !q.data.length && <Empty icon={<FileSignature size={36} strokeWidth={1.5} />} title="Todavía no hay conformidades" text="Reglamentos, autorizaciones de salida, uso de imagen: las familias responden desde la app y ves quién falta, curso por curso." />}
      {q.data?.map((c) => {
        const done = c.accepted + c.declined;
        return (
          <Link key={c.id} to={`/conformidades/${c.id}`} className="card card-pad card-link stack" style={{ gap: 6, color: 'inherit' }}>
            <div className="row-between wrap" style={{ gap: 8 }}>
              <div className="row wrap" style={{ gap: 8 }}><b>{c.title}</b><Badge>{MODE_LABELS[c.mode]}</Badge>{c.closedAt && <Badge>Cerrada</Badge>}</div>
              <ChevronRight size={18} className="muted" />
            </div>
            <div className="xs muted">{c.audienceLabel} · {c.createdBy} · {fmtDate(c.createdAt, { day: 'numeric', month: 'short' })}{c.dueDate && ` · hasta el ${fmtDate(c.dueDate, { day: 'numeric', month: 'short' })}`}</div>
            <div className="progress" style={{ display: 'flex' }}>
              <span style={{ width: `${c.total ? (c.accepted / c.total) * 100 : 0}%`, background: 'var(--ok)' }} />
              <span style={{ width: `${c.total ? (c.declined / c.total) * 100 : 0}%`, background: 'var(--danger)' }} />
            </div>
            <div className="small">{done} de {c.total} respondieron · {c.accepted} {c.mode === 'CHOICE' ? 'autorizaron' : 'aceptaron'}{c.declined ? ` · ${c.declined} no autorizaron` : ''}{c.pending ? ` · faltan ${c.pending}` : ''}</div>
          </Link>
        );
      })}
      {creating && <NewConsentSheet onClose={() => setCreating(false)} />}
    </div>
  );
};

/** Conformidades: las familias responden por sus hijos; la conducción, secretaría o administración las pide y sigue. */
export default function ConsentsPage() {
  const { session, can } = useSchool();
  const staff = !!session?.isStaff && can(Entity.CONSENTS, Action.READ);
  const family = !!session?.isGuardian;
  const [tab, setTab] = useState<'familia' | 'colegio'>(family && session?.consents?.pending ? 'familia' : staff ? 'colegio' : 'familia');
  return (
    <div className="stack-lg">
      <PageHeader title="Conformidades" subtitle={staff ? 'Reglamentos y autorizaciones que firman las familias' : 'Reglamentos y autorizaciones de la escuela'} />
      {staff && family && <Tabs value={tab} onChange={setTab} items={[{ value: 'colegio', label: 'Pedidas por el colegio' }, { value: 'familia', label: 'Mis hijos' }]} />}
      {staff && (!family || tab === 'colegio') ? <StaffConsents /> : <FamilyConsents />}
    </div>
  );
}
