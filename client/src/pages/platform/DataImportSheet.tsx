import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, FileUp, Info } from 'lucide-react';
import { apiSend } from '../../lib/api';
import { Sheet, useToast } from '../../ui';

interface ReportFile { format: 'sentryx-boletines'; version: number; templates: unknown[]; courses: Array<{ year: number; level: string; division: { name: string }; students: unknown[] }> }
interface PeopleFile { format: 'sentryx-personas'; version: number; batches: Array<{ title: string; students?: unknown[]; staff?: unknown[]; guardians?: unknown[] }> }

/** Un pedido al servidor. Los que tienen título se muestran en la lista. */
interface Step { title: string | null; detail: string; method: 'PUT' | 'POST'; path: string; body: unknown; summary: (result: never) => string }
interface Done { summary: string; errors: Array<{ name: string; message: string }> }

const LEVEL_LABEL: Record<string, string> = { INICIAL: 'Inicial', PRIMARIO: 'Primario', SECUNDARIO: 'Secundario' };
const count = (n: number, one: string, many: string) => `${n.toLocaleString('es-AR')} ${n === 1 ? one : many}`;

const stepsOf = (data: ReportFile | PeopleFile): Step[] => {
  if (data.version !== 1) throw new Error();
  if (data.format === 'sentryx-boletines') {
    return [
      ...data.templates.map((body): Step => ({ title: null, detail: '', method: 'PUT', path: 'report-import/template', body, summary: () => '' })),
      ...data.courses.map((body): Step => ({
        title: body.division.name, detail: `${LEVEL_LABEL[body.level] ?? body.level} ${body.year} · ${count(body.students.length, 'alumno', 'alumnos')}`, method: 'POST', path: 'report-import/course', body,
        summary: (r: { grades: number; valuations: number }) => count(r.grades + r.valuations, 'nota', 'notas'),
      })),
    ];
  }
  if (data.format === 'sentryx-personas') {
    return data.batches.map(({ title, ...body }): Step => ({
      title, detail: count((body.students?.length ?? 0) + (body.staff?.length ?? 0) + (body.guardians?.length ?? 0), 'persona', 'personas'), method: 'POST', path: 'people-import', body,
      summary: (r: { created: number; existing: number }) => [r.created && count(r.created, 'nueva', 'nuevas'), r.existing && count(r.existing, 'ya estaba', 'ya estaban')].filter(Boolean).join(', '),
    }));
  }
  throw new Error();
};

/**
 * Datos que un colegio trae de otra plataforma: lee el archivo preparado por el equipo (boletines o personas) y lo
 * carga por partes. Se puede repetir sin duplicar. No publica boletines, no manda mails y no avisa a nadie.
 */
export const DataImportSheet = ({ school, onClose }: { school: { id: number; name: string }; onClose: () => void }) => {
  const qc = useQueryClient();
  const toast = useToast();
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Record<number, Done>>({});
  const finished = !!steps && Object.keys(done).length === steps.length;
  const errors = Object.values(done).flatMap((d) => d.errors);

  const pick = async (f: File) => {
    setError('');
    setDone({});
    setSteps(null);
    try {
      const found = stepsOf(JSON.parse(await f.text()));
      if (!found.length) throw new Error();
      setSteps(found);
    } catch {
      setError('Ese archivo no es una carga de boletines o personas de Sentryx.');
    }
  };

  const run = async () => {
    if (!steps) return;
    setBusy(true);
    setError('');
    let where = '';
    try {
      for (const [i, step] of steps.entries()) {
        if (done[i]) continue;
        where = step.title ?? 'el diseño del boletín';
        const result = await apiSend<{ errors?: Done['errors'] }>(step.method, `/platform/schools/${school.id}/${step.path}`, step.body);
        setDone((d) => ({ ...d, [i]: { summary: step.summary(result as never), errors: result.errors ?? [] } }));
      }
      toast('Importación terminada');
    } catch (e) {
      setError(`Se frenó en ${where}: ${(e as Error).message} Lo anterior quedó cargado; podés volver a intentar.`);
    } finally {
      setBusy(false);
      qc.invalidateQueries({ queryKey: ['platform-schools'] });
    }
  };

  return (
    <Sheet open onClose={() => !busy && onClose()} title="Importar datos">
      <div className="stack">
        <p className="small muted" style={{ margin: 0 }}>{school.name}</p>
        <div className="alert alert-info small"><Info size={18} /><div>Sirve para boletines y para personas (alumnos, personal y familias). No se manda ningún mail ni aviso, y los boletines los ve solo el personal hasta que se publiquen.</div></div>
        <label className={`btn btn-ghost btn-block${busy ? ' disabled' : ''}`} aria-disabled={busy}>
          <FileUp size={16} /> {steps ? 'Elegir otro archivo' : 'Elegir archivo (.json)'}
          <input type="file" accept=".json,application/json" hidden disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void pick(f); }} />
        </label>
        {steps && (
          <div className="list">
            {steps.map((step, i) => step.title && (
              <div key={i} className="list-item">
                <div className="grow">
                  <b>{step.title}</b>
                  <div className="xs muted">{step.detail}{done[i]?.summary ? ` · ${done[i].summary}` : ''}</div>
                </div>
                {done[i] && (done[i].errors.length ? <AlertTriangle size={18} style={{ color: 'var(--warn)' }} aria-label="Cargado con avisos" /> : <CheckCircle2 size={18} style={{ color: 'var(--ok)' }} aria-label="Cargado" />)}
              </div>
            ))}
          </div>
        )}
        {error && <div className="alert alert-danger small"><AlertTriangle size={18} /><div>{error}</div></div>}
        {errors.length > 0 && (
          <div className="alert alert-warn small"><AlertTriangle size={18} /><div><b>{count(errors.length, 'persona no se cargó', 'personas no se cargaron')}</b>{errors.map((e, i) => <div key={i}>{e.name}: {e.message}</div>)}</div></div>
        )}
        {finished && <div className="alert alert-ok small" role="status"><CheckCircle2 size={18} /><div>Importación terminada.</div></div>}
        {steps && !finished && (
          <button className="btn btn-accent btn-block" disabled={busy} onClick={() => void run()}>
            {busy ? `Cargando ${Object.keys(done).length + 1} de ${steps.length}…` : 'Importar'}
          </button>
        )}
      </div>
    </Sheet>
  );
};
