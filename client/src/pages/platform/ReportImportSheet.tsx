import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, FileUp, Info } from 'lucide-react';
import { apiSend } from '../../lib/api';
import { Sheet, useToast } from '../../ui';

interface ImportCourse { year: number; level: string; division: { name: string }; students: unknown[] }
interface ImportFile { format: string; version: number; templates: Array<{ year: number; level: string }>; courses: ImportCourse[] }
interface CourseResult { students: number; created: number; grades: number; valuations: number }

const LEVEL_LABEL: Record<string, string> = { INICIAL: 'Inicial', PRIMARIO: 'Primario', SECUNDARIO: 'Secundario' };
const count = (n: number, one: string, many: string) => `${n.toLocaleString('es-AR')} ${n === 1 ? one : many}`;

/**
 * Historial de boletines de un colegio: lee el archivo preparado por el equipo y lo carga curso por curso.
 * Se puede repetir sin duplicar. No crea cuentas, no publica boletines y no avisa a nadie.
 */
export const ReportImportSheet = ({ school, onClose }: { school: { id: number; name: string }; onClose: () => void }) => {
  const qc = useQueryClient();
  const toast = useToast();
  const [file, setFile] = useState<ImportFile | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Record<number, CourseResult>>({});
  const finished = !!file && Object.keys(done).length === file.courses.length;
  const totals = Object.values(done).reduce((t, r) => ({ created: t.created + r.created, grades: t.grades + r.grades + r.valuations }), { created: 0, grades: 0 });

  const pick = async (f: File) => {
    setError('');
    setDone({});
    setFile(null);
    try {
      const data = JSON.parse(await f.text()) as ImportFile;
      if (data.format !== 'sentryx-boletines' || data.version !== 1 || !data.courses?.length) throw new Error();
      setFile(data);
    } catch {
      setError('Ese archivo no es una carga de boletines de Sentryx.');
    }
  };

  const run = async () => {
    if (!file) return;
    setBusy(true);
    setError('');
    let where = 'el diseño del boletín';
    try {
      for (const t of file.templates) await apiSend('PUT', `/platform/schools/${school.id}/report-import/template`, t);
      for (const [i, course] of file.courses.entries()) {
        if (done[i]) continue;
        where = `${course.division.name} de ${course.year}`;
        const result = await apiSend<CourseResult>('POST', `/platform/schools/${school.id}/report-import/course`, course);
        setDone((d) => ({ ...d, [i]: result }));
      }
      toast('Boletines importados');
    } catch (e) {
      setError(`Se frenó en ${where}: ${(e as Error).message} Lo anterior quedó cargado; podés volver a intentar.`);
    } finally {
      setBusy(false);
      qc.invalidateQueries({ queryKey: ['platform-schools'] });
    }
  };

  return (
    <Sheet open onClose={() => !busy && onClose()} title="Importar boletines">
      <div className="stack">
        <p className="small muted" style={{ margin: 0 }}>{school.name}</p>
        <div className="alert alert-info small"><Info size={18} /><div>Se cargan las notas de cada alumno y Sentryx arma el boletín. No se crean cuentas, no se publica nada y nadie recibe avisos: los ve solo el personal.</div></div>
        <label className={`btn btn-ghost btn-block${busy ? ' disabled' : ''}`} aria-disabled={busy}>
          <FileUp size={16} /> {file ? 'Elegir otro archivo' : 'Elegir archivo (.json)'}
          <input type="file" accept=".json,application/json" hidden disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void pick(f); }} />
        </label>
        {file && (
          <div className="list">
            {file.courses.map((c, i) => (
              <div key={i} className="list-item">
                <div className="grow">
                  <b>{c.division.name}</b> <span className="muted">· {LEVEL_LABEL[c.level] ?? c.level} {c.year}</span>
                  <div className="xs muted">{count(c.students.length, 'alumno', 'alumnos')}{done[i] ? ` · ${count(done[i].grades + done[i].valuations, 'nota', 'notas')}` : ''}</div>
                </div>
                {done[i] && <CheckCircle2 size={18} style={{ color: 'var(--ok)' }} aria-label="Cargado" />}
              </div>
            ))}
          </div>
        )}
        {error && <div className="alert alert-danger small"><AlertTriangle size={18} /><div>{error}</div></div>}
        {finished && <div className="alert alert-ok small" role="status"><CheckCircle2 size={18} /><div>{count(file.courses.length, 'curso cargado', 'cursos cargados')}: {count(totals.created, 'alumno nuevo', 'alumnos nuevos')} y {count(totals.grades, 'nota', 'notas')}.</div></div>}
        {file && !finished && (
          <button className="btn btn-accent btn-block" disabled={busy} onClick={() => void run()}>
            {busy ? `Cargando ${Object.keys(done).length + 1} de ${file.courses.length}…` : `Importar ${count(file.courses.length, 'curso', 'cursos')}`}
          </button>
        )}
      </div>
    </Sheet>
  );
};
