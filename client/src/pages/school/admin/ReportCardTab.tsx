/** Administración → Boletín: cada nivel arma su boletín (secciones, escala, criterios por área, firmas) y lo imprime. */
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Eye, Plus, Printer, Trash2 } from 'lucide-react';
import { apiGet, apiSend } from '../../../lib/api';
import { useSchool } from '../../../school/SchoolContext';
import { Entity, Action } from '../../../school/permissions';
import { ReportCardDocument } from '../../../school/reportCard';
import { CriteriaCsv, GradesCsvCard } from './ReportCardImport';
import { Card, Chips, ErrorBox, Field, Sheet, Skeleton, useToast } from '../../../ui';
import { ENTRY_EXIT_FIELDS } from '../../../school/types';
import type { Level, Period, ReportCard, ReportCardConfig, ReportField, Structure } from '../../../school/types';

interface Indicator { id: number; subjectId: number | null; parentId: number | null; gradeYear: number | null; text: string; order: number }
interface Preset { key: string; label: string; description: string; needs: string; config: ReportCardConfig }
interface TemplateData {
  level: Level;
  config: ReportCardConfig;
  isDefault: boolean;
  presets: Preset[];
  indicators: Indicator[];
  subjects: Array<{ id: number; name: string; gradeYear: number | null }>;
  divisions: Array<{ id: number; name: string; gradeYear: number }>;
  gradeYears: number[];
  /** Períodos del ciclo sin fecha de inicio o de fin: sus inasistencias no se pueden calcular. */
  undatedPeriods: number;
}

const slug = (label: string, taken: string[]) => {
  const base = label.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 22) || 'dato';
  let key = base;
  for (let n = 2; taken.includes(key); n++) key = `${base}_${n}`;
  return key;
};
const move = <T,>(list: T[], i: number, by: number) => {
  const next = [...list];
  const j = i + by;
  if (j < 0 || j >= next.length) return list;
  [next[i], next[j]] = [next[j], next[i]];
  return next;
};
const yearName = (level: Level, n: number) => (level.type === 'INICIAL' ? `Sala de ${n}` : `${n}º`);

/** Boletín de ejemplo para la vista previa: datos inventados con las áreas y los criterios reales del nivel. */
const sampleCard = (t: TemplateData, periods: Period[], config: ReportCardConfig, school: ReportCard['school'], gradeYear: number | null): ReportCard => {
  const s = t.level.settings;
  const gy = gradeYear ?? t.gradeYears[0] ?? 1;
  const applies = (i: Indicator) => i.gradeYear === null || i.gradeYear === gy;
  const value = (i: number, j: number, p: Period) =>
    p.kind === 'NUMERIC' ? { numericValue: Math.min(s.numericMax, 6 + ((i * 3 + j * 2) % 5)), conceptualValue: null } : { numericValue: null, conceptualValue: s.conceptualScale[(i + j) % Math.min(2, s.conceptualScale.length)] ?? null };
  // En la vista previa se muestran cargados los dos primeros períodos, como a mitad de año.
  const loaded = periods.filter((p) => !p.summaryOf && !p.isFinal).slice(0, 2);
  const cells = (i: number) => Object.fromEntries(loaded.map((p, j) => [p.id, value(i, j, p)]));
  const subjects = t.subjects.filter((x) => x.gradeYear === null || x.gradeYear === gy).slice(0, 6);
  const rows = (subjects.length ? subjects : [{ id: -1, name: 'Área de ejemplo', gradeYear: null }]).map((sub, i) => ({
    subjectId: sub.id,
    subject: sub.name,
    grades: Object.fromEntries(loaded.map((p, j) => [p.id, { ...value(i, j, p), narrative: p.kind === 'NARRATIVE' ? 'Acá va el informe escrito por la docente para este período.' : null, observation: null }])),
    final: null,
    finalApproved: null,
    ppi: false,
    indicators: config.indicators ? t.indicators.filter((x) => x.subjectId === sub.id && applies(x)).map((x, k) => ({ id: x.id, text: x.text, grades: cells(i + k + 1) })) : [],
  }));
  const areas = t.indicators.filter((x) => x.subjectId === null && x.parentId === null && applies(x));
  return {
    student: { id: 1234, firstName: 'Nombre', lastName: 'Apellido', dni: '00000000' },
    year: new Date().getFullYear(),
    school,
    division: { id: 0, name: t.divisions.find((d) => d.gradeYear === gy)?.name ?? `${yearName(t.level, gy)} A`, shift: 'Mañana', gradeYear: gy, teacher: 'Nombre del docente del curso' },
    level: { id: t.level.id, name: t.level.name, type: t.level.type, settings: s },
    periods,
    finalMode: periods.some((p) => p.isFinal) ? 'MANUAL' : 'AVERAGE',
    rows,
    attitudinal: config.attitudinal.enabled ? areas.map((a, i) => ({ id: a.id, text: a.text, grades: cells(i + 2), indicators: t.indicators.filter((x) => x.parentId === a.id).map((x, k) => ({ id: x.id, text: x.text, grades: cells(i + k) })) })) : [],
    general: Object.fromEntries([
      ...[...config.general.fields, ...(config.additional?.fields ?? [])].map((f) => [f.key, f.type === 'YESNO' ? 'No' : '']),
      ...ENTRY_EXIT_FIELDS.map((f) => [f.key, '']),
    ]),
    attendance: config.attendance ? { byPeriod: Object.fromEntries(loaded.map((p, j) => [p.id, { total: j ? 1.5 : 3, unjustified: 1 }])), total: 4.5 } : null,
    template: config,
  };
};

const Toggle = ({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) => (
  <label className="row small" style={{ gap: 8, alignItems: 'flex-start' }}>
    <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} style={{ marginTop: 3 }} />
    <span><b>{label}</b>{hint && <span className="muted"> · {hint}</span>}</span>
  </label>
);

/** Lista de datos por alumno de una sección (aspectos generales o datos adicionales). */
const FieldsEditor = ({ fields, taken, onChange }: { fields: ReportField[]; taken: string[]; onChange: (fields: ReportField[]) => void }) => (
  <>
    {fields.map((f, i) => (
      <div key={f.key} className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
        <input className="input grow" maxLength={120} value={f.label} placeholder="Pregunta o dato" onChange={(e) => onChange(fields.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
        <select className="select" style={{ width: 130 }} value={f.type} onChange={(e) => onChange(fields.map((x, j) => (j === i ? { ...x, type: e.target.value as ReportField['type'] } : x)))} aria-label="Tipo de respuesta">
          <option value="YESNO">Sí / No</option>
          <option value="TEXT">Texto</option>
        </select>
        <button type="button" className="icon-btn" onClick={() => onChange(fields.filter((_, j) => j !== i))} aria-label="Quitar"><Trash2 size={16} /></button>
      </div>
    ))}
    <div><button type="button" className="btn btn-sm btn-ghost" disabled={fields.length >= 12} onClick={() => onChange([...fields, { key: slug(`dato ${taken.length + 1}`, taken), label: '', type: 'TEXT' }])}><Plus size={16} /> Agregar dato</button></div>
  </>
);

/** Lista de criterios de un grupo (una materia en un año, las áreas actitudinales o los criterios de una de ellas). */
const IndicatorsEditor = ({ data }: { data: TemplateData }) => {
  const qc = useQueryClient();
  const toast = useToast();
  const { level } = data;
  const [year, setYear] = useState<number | null>(null);
  const [target, setTarget] = useState<string>('');
  const [items, setItems] = useState<Array<{ id?: number; text: string }>>([]);
  const [paste, setPaste] = useState<string | null>(null);

  const subjects = data.subjects.filter((s) => year === null || s.gradeYear === null || s.gradeYear === year);
  const areas = data.indicators.filter((i) => i.subjectId === null && i.parentId === null && i.gradeYear === year);
  const options = [
    ...subjects.map((s) => ({ value: `s:${s.id}`, label: `${s.name}${s.gradeYear ? ` (${yearName(level, s.gradeYear)})` : ''}` })),
    { value: 'areas', label: '— Valoraciones actitudinales: áreas (Convivencia, Trabajo en el aula…) —' },
    ...areas.map((a) => ({ value: `a:${a.id}`, label: `Valoraciones actitudinales › ${a.text}` })),
  ];
  const current = options.some((o) => o.value === target) ? target : options[0]?.value ?? 'areas';
  const group = useMemo(() => {
    const [kind, id] = current.split(':');
    return { subjectId: kind === 's' ? Number(id) : null, parentId: kind === 'a' ? Number(id) : null };
  }, [current]);
  const saved = useMemo(
    () => data.indicators.filter((i) => i.subjectId === group.subjectId && i.parentId === group.parentId && (group.parentId ? true : i.gradeYear === year)).map((i) => ({ id: i.id, text: i.text })),
    [data.indicators, group, year]
  );
  useEffect(() => setItems(saved), [saved]);
  const dirty = JSON.stringify(items) !== JSON.stringify(saved);
  const isAreas = current === 'areas';

  const save = useMutation({
    mutationFn: () => apiSend('PUT', `/school/grades/template/${level.id}/indicators`, { ...group, gradeYear: group.parentId ? data.indicators.find((i) => i.id === group.parentId)?.gradeYear ?? null : year, items: items.map((i) => ({ ...i, text: i.text.trim() })).filter((i) => i.text) }),
    onSuccess: () => (toast('Criterios guardados'), qc.invalidateQueries({ queryKey: ['report-template', level.id] }), qc.invalidateQueries({ queryKey: ['report-cards-division'] })),
    onError: (e: Error) => toast(e.message, true),
  });
  const guard = (fn: () => void) => () => (!dirty || confirm('Tenés criterios sin guardar. ¿Descartarlos?')) && fn();

  return (
    <Card>
      <div className="stack">
        <div>
          <h2 className="h2">Criterios por área</h2>
          <p className="small muted">Son los renglones que van debajo de cada área en el boletín (por ejemplo, en Lengua: «Lee textos en voz alta con autonomía»). Cada docente los valora por período, además de la nota del área. Escribí los que define tu institución.</p>
        </div>
        <div className="row wrap" style={{ gap: 12 }}>
          <Field label="Año o grado">
            <select className="select" style={{ minWidth: 170 }} value={year ?? ''} onChange={(e) => guard(() => setYear(e.target.value === '' ? null : Number(e.target.value)))()}>
              <option value="">Todos los años</option>
              {data.gradeYears.map((n) => <option key={n} value={n}>{yearName(level, n)}</option>)}
            </select>
          </Field>
          <Field label="Área">
            <select className="select" style={{ minWidth: 240, maxWidth: '100%' }} value={current} onChange={(e) => guard(() => setTarget(e.target.value))()}>
              {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </Field>
        </div>
        <p className="xs muted" style={{ margin: 0 }}>
          {isAreas ? 'Cada área actitudinal lleva su propia valoración. Después elegila en la lista para cargarle sus criterios.' : year === null ? 'Con «Todos los años», estos criterios valen para todos los cursos del nivel. Elegí un año para cargar los propios de ese grado (se suman a los generales).' : `Criterios solo para ${yearName(level, year)}.`}
        </p>

        <div className="stack" style={{ gap: 6 }}>
          {items.map((item, i) => (
            <div key={i} className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
              <span className="xs muted" style={{ width: 18, textAlign: 'right' }}>{i + 1}</span>
              <input className="input grow" maxLength={400} value={item.text} placeholder={isAreas ? 'Nombre del área, ej: Convivencia' : 'Texto del criterio'} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} />
              <button type="button" className="icon-btn" disabled={i === 0} onClick={() => setItems(move(items, i, -1))} aria-label="Subir"><ArrowUp size={16} /></button>
              <button type="button" className="icon-btn" disabled={i === items.length - 1} onClick={() => setItems(move(items, i, 1))} aria-label="Bajar"><ArrowDown size={16} /></button>
              <button type="button" className="icon-btn" onClick={() => setItems(items.filter((_, j) => j !== i))} aria-label="Quitar"><Trash2 size={16} /></button>
            </div>
          ))}
          {!items.length && <div className="small muted">{isAreas ? 'Sin áreas actitudinales todavía.' : 'Esta área no tiene criterios: en el boletín sale solo su nota.'}</div>}
        </div>
        <div className="row wrap" style={{ gap: 8 }}>
          <button type="button" className="btn btn-sm btn-ghost" disabled={items.length >= 40} onClick={() => setItems([...items, { text: '' }])}><Plus size={16} /> Agregar</button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setPaste('')}>Pegar una lista</button>
          <button type="button" className="btn btn-sm" disabled={!dirty || save.isPending || items.some((i) => i.text.trim().length === 1)} onClick={() => save.mutate()}>{save.isPending ? 'Guardando…' : 'Guardar criterios'}</button>
        </div>
        <p className="xs muted" style={{ margin: 0 }}>Si quitás un criterio que ya tiene valoraciones cargadas, deja de pedirse pero se conserva en los boletines donde ya figuraba.</p>
        <div style={{ borderTop: '1px solid var(--border)' }} />
        <CriteriaCsv level={level} subjects={data.subjects} indicators={data.indicators} gradeYears={data.gradeYears} />
      </div>
      <Sheet open={paste !== null} onClose={() => setPaste(null)} title="Pegar una lista">
        <div className="stack">
          <Field label="Un criterio por renglón" hint="Podés copiarlos desde un Word, un PDF o una planilla. Se agregan al final de la lista.">
            <textarea className="textarea" style={{ minHeight: 200 }} value={paste ?? ''} onChange={(e) => setPaste(e.target.value)} />
          </Field>
          <button
            className="btn btn-block"
            onClick={() => {
              const lines = (paste ?? '').split('\n').map((l) => l.replace(/^\s*(?:[-•*·]|\d+[.)])\s*/, '').trim()).filter((l) => l.length > 1);
              setItems([...items, ...lines.map((text) => ({ text: text.slice(0, 400) }))].slice(0, 40));
              setPaste(null);
            }}
          >
            Agregar a la lista
          </button>
        </div>
      </Sheet>
    </Card>
  );
};

const additionalOf = (c: ReportCardConfig) => c.additional ?? { enabled: false, title: 'Datos adicionales', fields: [] };

export const ReportCardTab = () => {
  const qc = useQueryClient();
  const toast = useToast();
  const { session, can } = useSchool();
  const s = useQuery({ queryKey: ['structure'], queryFn: () => apiGet<Structure>('/school/structure') });
  const scopeIds = new Set(session?.levels.map((l) => l.id) ?? []);
  const levels = s.data?.levels.filter((l) => scopeIds.has(l.id)) ?? [];
  const [levelId, setLevelId] = useState<number | null>(null);
  const activeId = levelId ?? levels[0]?.id ?? null;
  const q = useQuery({ queryKey: ['report-template', activeId], queryFn: () => apiGet<TemplateData>(`/school/grades/template/${activeId}`), enabled: !!activeId });
  const [form, setForm] = useState<ReportCardConfig | null>(null);
  const [preview, setPreview] = useState(false);
  const [previewYear, setPreviewYear] = useState<number | null>(null);
  const [printDivision, setPrintDivision] = useState<number | ''>('');
  useEffect(() => setForm(q.data ? q.data.config : null), [q.data?.config, q.data?.level.id]);

  const save = useMutation({
    mutationFn: () => apiSend('PUT', `/school/grades/template/${activeId}`, { config: { ...form!, headerLines: form!.headerLines.map((l) => l.trim()).filter(Boolean), blocks: form!.blocks.filter((b) => b.text.trim()), signatures: form!.signatures.filter((x) => x.label.trim()), general: { ...form!.general, fields: form!.general.fields.filter((f) => f.label.trim()) }, additional: { ...additionalOf(form!), fields: additionalOf(form!).fields.filter((f) => f.label.trim()) }, bands: form!.bands.filter((b) => b.label.trim()) } }),
    onSuccess: () => (toast('Boletín guardado: ya se imprime con este diseño'), qc.invalidateQueries({ queryKey: ['report-template', activeId] }), qc.invalidateQueries({ queryKey: ['report-card'] })),
    onError: (e: Error) => toast(e.message, true),
  });

  if (s.error || q.error) return <ErrorBox error={s.error ?? q.error} />;
  if (!s.data || !q.data || !form) return <Skeleton count={4} h={110} />;
  const data = q.data;
  const level = data.level;
  const dirty = JSON.stringify(form) !== JSON.stringify(data.config);
  const patch = (p: Partial<ReportCardConfig>) => setForm({ ...form, ...p });
  const periods = s.data.periods.filter((p) => p.levelId === level.id);
  const numericLevel = periods.some((p) => p.kind === 'NUMERIC');
  /** El nivel cierra el año con una nota final que carga la docente (Calificaciones). */
  const manualFinal = periods.some((p) => p.isFinal);
  const num = (v: string) => (v === '' ? 0 : Number(v));
  const additional = additionalOf(form);
  const fieldKeys = [...form.general.fields, ...additional.fields].map((f) => f.key);
  const school = session ? { name: session.school.name, cue: null, address: null, logoUrl: session.school.logoUrl } : undefined;

  return (
    <div className="stack-lg" style={{ paddingBottom: dirty ? 80 : 0 }}>
      <p className="small muted">Armá el boletín de cada nivel con lo que usa tu institución: carátula con el escudo, textos propios, escala, criterios por área, valoraciones actitudinales y firmas. Sale con este diseño cuando lo imprime el colegio y cuando lo descarga la familia.</p>
      {levels.length > 1 && <Chips value={level.id} onChange={(v) => (!dirty || confirm('Tenés cambios sin guardar. ¿Cambiar de nivel igual?')) && setLevelId(v)} items={levels.map((l) => ({ value: l.id, label: l.name }))} />}

      <Card>
        <div className="stack">
          <div>
            <h2 className="h2">Modelo de partida · {level.name}</h2>
            <p className="small muted">Elegí uno para empezar y después cambiá lo que quieras. No se guarda hasta que toques «Guardar».{data.isDefault && ' Hoy el nivel usa el boletín simple.'}</p>
          </div>
          <div className="stack" style={{ gap: 8 }}>
            {data.presets.map((p) => (
              <div key={p.key} className="row-between wrap" style={{ gap: 10 }}>
                <div className="grow" style={{ minWidth: 220 }}>
                  <div className="h3">{p.label}</div>
                  <div className="xs muted">{p.description}{p.needs && <> <b>En Calificaciones:</b> {p.needs}</>}</div>
                </div>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setForm({ ...p.config, institutional: { ...p.config.institutional, text: form.institutional.text || p.config.institutional.text } })}>Usar este modelo</button>
              </div>
            ))}
          </div>
        </div>
      </Card>

      <Card>
        <div className="stack">
          <h2 className="h2">Encabezado y carátula</h2>
          <Field label="Título del documento"><input className="input" maxLength={120} value={form.title} onChange={(e) => patch({ title: e.target.value })} /></Field>
          <Field label="Líneas del encabezado (una por renglón, hasta 4)" hint="Van arriba del nombre del colegio: ministerio, jurisdicción, número de la escuela…">
            <textarea className="textarea" style={{ minHeight: 70 }} value={form.headerLines.join('\n')} onChange={(e) => patch({ headerLines: e.target.value.split('\n').slice(0, 4) })} />
          </Field>
          <Toggle label="Carátula en hoja aparte" hint="con el escudo, el nombre del alumno, su DNI y el curso" checked={form.cover} onChange={(cover) => patch({ cover })} />
          <p className="xs muted" style={{ margin: 0 }}>El escudo, el nombre y la dirección son los de la institución{can(Entity.SCHOOL, Action.UPDATE) ? <> (<Link to="/admin?tab=school">Administración → Institución</Link>)</> : ' (los carga la conducción general en Institución)'}.</p>
        </div>
      </Card>

      <Card>
        <div className="stack">
          <h2 className="h2">Secciones</h2>
          <Toggle label="Criterios debajo de cada área" hint="los que cargues más abajo" checked={form.indicators} onChange={(indicators) => patch({ indicators })} />
          <Toggle label="PPI por área" hint="marca Sí / No de Proyecto Pedagógico Individual; se indica en la ficha de cada alumno" checked={form.ppi} onChange={(ppi) => patch({ ppi })} />
          <Toggle label="Valoraciones actitudinales" hint="convivencia, trabajo en el aula: las cargan los docentes del curso" checked={form.attitudinal.enabled} onChange={(enabled) => patch({ attitudinal: { ...form.attitudinal, enabled } })} />
          {form.attitudinal.enabled && <Field label="Título de esa sección"><input className="input" maxLength={80} value={form.attitudinal.title} onChange={(e) => patch({ attitudinal: { ...form.attitudinal, title: e.target.value } })} /></Field>}
          <Toggle label="Inasistencias de cada período" hint="salen solas de la asistencia tomada en Sentryx, según las fechas de cada período" checked={form.attendance} onChange={(attendance) => patch({ attendance })} />
          {form.attendance && data.undatedPeriods > 0 && (
            <div className="alert alert-warn small">
              {data.undatedPeriods === 1 ? 'Hay 1 período sin fechas' : `Hay ${data.undatedPeriods} períodos sin fechas`} de inicio y fin: en esos la fila de inasistencias sale en blanco, para completar a mano. Las fechas se cargan en Administración → Calificaciones (lo hace la conducción).
            </div>
          )}
          {manualFinal ? (
            <div className="alert alert-info small"><b>Nota final:</b> en este nivel la carga la docente como valoración integral. Sale siempre como última columna del boletín, sin promedio calculado.</div>
          ) : (
            <>
              <Toggle label="Columna de nota final calculada" hint="promedio de las notas numéricas (o de las notas de cuatrimestre)" checked={form.finalColumn} onChange={(finalColumn) => patch({ finalColumn })} />
              <p className="xs muted" style={{ margin: 0 }}>Si en tu jurisdicción la nota final es una valoración integral del docente y no un promedio, activá «Nota final a cargo de la docente» en Administración → Calificaciones (lo hace la conducción): se carga en la planilla y sale como última columna.</p>
            </>
          )}
          <Toggle label="Observaciones de los docentes" checked={form.observations} onChange={(observations) => patch({ observations })} />
          <Toggle label="Cuadros de ingreso, egreso y cambios de escuela" hint="ingreso y egreso se cargan en la ficha de cada alumno (o quedan en blanco para completar a mano); cambios de escuela va en blanco porque lleva firma" checked={form.entryExit} onChange={(entryExit) => patch({ entryExit })} />
        </div>
      </Card>

      <Card>
        <div className="stack">
          <div>
            <h2 className="h2">Escala con nombres</h2>
            <p className="small muted">Para que cada nota numérica salga con su nombre, como «8 - Avanzado». Sin rangos, sale solo el número.{!numericLevel && ' Este nivel hoy no tiene períodos con nota numérica: la escala de palabras se define en Calificaciones.'}</p>
          </div>
          {form.bands.map((b, i) => (
            <div key={i} className="row wrap" style={{ gap: 8, alignItems: 'flex-end' }}>
              <Field label="Nombre"><input className="input" style={{ width: 190 }} maxLength={40} value={b.label} onChange={(e) => patch({ bands: form.bands.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} /></Field>
              <Field label="Desde"><input className="input" type="number" step="0.01" style={{ width: 84 }} value={b.min} onChange={(e) => patch({ bands: form.bands.map((x, j) => (j === i ? { ...x, min: num(e.target.value) } : x)) })} /></Field>
              <Field label="Hasta"><input className="input" type="number" step="0.01" style={{ width: 84 }} value={b.max} onChange={(e) => patch({ bands: form.bands.map((x, j) => (j === i ? { ...x, max: num(e.target.value) } : x)) })} /></Field>
              <div className="grow" style={{ minWidth: 220 }}><Field label="Qué significa (para la tabla de la escala)"><input className="input" maxLength={400} value={b.description ?? ''} onChange={(e) => patch({ bands: form.bands.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)) })} /></Field></div>
              <Field label="Grupo (opcional)"><input className="input" style={{ width: 140 }} maxLength={40} placeholder="Aprobado" value={b.group ?? ''} onChange={(e) => patch({ bands: form.bands.map((x, j) => (j === i ? { ...x, group: e.target.value } : x)) })} /></Field>
              <button type="button" className="icon-btn" onClick={() => patch({ bands: form.bands.filter((_, j) => j !== i) })} aria-label="Quitar rango"><Trash2 size={16} /></button>
            </div>
          ))}
          <div><button type="button" className="btn btn-sm btn-ghost" disabled={form.bands.length >= 10} onClick={() => patch({ bands: [...form.bands, { label: '', min: 1, max: 10, description: '' }] })}><Plus size={16} /> Agregar rango</button></div>
          {form.bands.length > 0 && (
            <>
              <p className="xs muted" style={{ margin: 0 }}>Si se cargan notas con decimales, poné el «hasta» con decimales (ej: 8 a 9,99) para que no queden huecos entre rangos. El grupo arma la tercera columna de la tabla de la escala: los rangos seguidos con el mismo grupo («Aprobado», «Desaprobado») comparten una celda.</p>
              <Toggle label="Imprimir la tabla que explica la escala" checked={form.showScale} onChange={(showScale) => patch({ showScale })} />
              {data.gradeYears.length > 0 && (
                <Field label="Años donde sale solo el nombre, sin el número" hint="Por ejemplo, el primer ciclo de Primaria, que se califica solo de forma conceptual.">
                  <div className="chips" style={{ flexWrap: 'wrap' }}>
                    {data.gradeYears.map((n) => (
                      <button type="button" key={n} className={`chip ${form.labelOnlyYears.includes(n) ? 'active' : ''}`} onClick={() => patch({ labelOnlyYears: form.labelOnlyYears.includes(n) ? form.labelOnlyYears.filter((x) => x !== n) : [...form.labelOnlyYears, n].sort() })}>{yearName(level, n)}</button>
                    ))}
                  </div>
                </Field>
              )}
            </>
          )}
        </div>
      </Card>

      <Card>
        <div className="stack">
          <h2 className="h2">Hoja institucional</h2>
          <Toggle label="Incluir una hoja con un texto de la institución" hint="ideario, lema, mensaje a las familias; ahí va también la tabla de la escala" checked={form.institutional.enabled} onChange={(enabled) => patch({ institutional: { ...form.institutional, enabled } })} />
          {form.institutional.enabled && (
            <>
              <Field label="Título"><input className="input" maxLength={120} value={form.institutional.title} onChange={(e) => patch({ institutional: { ...form.institutional, title: e.target.value } })} /></Field>
              <Field label="Texto"><textarea className="textarea" style={{ minHeight: 130 }} maxLength={6000} value={form.institutional.text} onChange={(e) => patch({ institutional: { ...form.institutional, text: e.target.value } })} /></Field>
            </>
          )}
        </div>
      </Card>

      <Card>
        <div className="stack">
          <div>
            <h2 className="h2">Aspectos generales del alumno</h2>
            <p className="small muted">Datos que el colegio completa para cada alumno, como «¿Promocionó con acompañamiento?». Se cargan en la ficha del alumno, pestaña Boletín.</p>
          </div>
          <Toggle label="Incluir esta sección" checked={form.general.enabled} onChange={(enabled) => patch({ general: { ...form.general, enabled } })} />
          {form.general.enabled && (
            <>
              <Field label="Título de la sección"><input className="input" maxLength={80} value={form.general.title} onChange={(e) => patch({ general: { ...form.general, title: e.target.value } })} /></Field>
              <FieldsEditor fields={form.general.fields} taken={fieldKeys} onChange={(fields) => patch({ general: { ...form.general, fields } })} />
            </>
          )}
        </div>
      </Card>

      <Card>
        <div className="stack">
          <div>
            <h2 className="h2">Datos adicionales del alumno</h2>
            <p className="small muted">Otros datos que van al final del documento, antes de las firmas: domicilio, teléfono, cambio de domicilio. También se cargan en la ficha del alumno, pestaña Boletín.</p>
          </div>
          <Toggle label="Incluir esta sección" checked={additional.enabled} onChange={(enabled) => patch({ additional: { ...additional, enabled } })} />
          {additional.enabled && (
            <>
              <Field label="Título de la sección"><input className="input" maxLength={80} value={additional.title} onChange={(e) => patch({ additional: { ...additional, title: e.target.value } })} /></Field>
              <FieldsEditor fields={additional.fields} taken={fieldKeys} onChange={(fields) => patch({ additional: { ...additional, fields } })} />
            </>
          )}
        </div>
      </Card>

      <Card>
        <div className="stack">
          <div>
            <h2 className="h2">Textos propios</h2>
            <p className="small muted">Bloques que van al final del boletín: régimen de promoción, aclaraciones, mensaje de cierre.</p>
          </div>
          {form.blocks.map((b, i) => (
            <div key={i} className="stack" style={{ gap: 6 }}>
              <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
                <input className="input grow" maxLength={120} placeholder="Título" value={b.title} onChange={(e) => patch({ blocks: form.blocks.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)) })} />
                <button type="button" className="icon-btn" onClick={() => patch({ blocks: form.blocks.filter((_, j) => j !== i) })} aria-label="Quitar bloque"><Trash2 size={16} /></button>
              </div>
              <textarea className="textarea" maxLength={4000} placeholder="Texto" value={b.text} onChange={(e) => patch({ blocks: form.blocks.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)) })} />
            </div>
          ))}
          <div><button type="button" className="btn btn-sm btn-ghost" disabled={form.blocks.length >= 6} onClick={() => patch({ blocks: [...form.blocks, { title: '', text: '' }] })}><Plus size={16} /> Agregar bloque</button></div>
        </div>
      </Card>

      <Card>
        <div className="stack">
          <div>
            <h2 className="h2">Firmas y pie</h2>
            <p className="small muted">Sale una línea para firmar y sellar a mano por cada firma, con el cargo y, si querés, el nombre aclarado. Con «Docente del curso», el nombre sale solo en cada boletín: el de quien dicta más áreas en ese curso (la maestra de grado).</p>
          </div>
          {form.signatures.map((x, i) => (
            <div key={i} className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
              <input className="input grow" maxLength={60} placeholder="Cargo o rol, ej: Directora" value={x.label} onChange={(e) => patch({ signatures: form.signatures.map((y, j) => (j === i ? { ...y, label: e.target.value } : y)) })} />
              <input className="input grow" maxLength={80} placeholder={x.courseTeacher ? 'Sale el nombre del docente del curso' : 'Nombre (opcional)'} disabled={!!x.courseTeacher} value={x.courseTeacher ? '' : x.name} onChange={(e) => patch({ signatures: form.signatures.map((y, j) => (j === i ? { ...y, name: e.target.value } : y)) })} />
              <label className="row xs" style={{ gap: 4, whiteSpace: 'nowrap' }}><input type="checkbox" checked={!!x.courseTeacher} onChange={(e) => patch({ signatures: form.signatures.map((y, j) => (j === i ? { ...y, courseTeacher: e.target.checked, name: e.target.checked ? '' : y.name } : y)) })} /> Docente del curso</label>
              <button type="button" className="icon-btn" onClick={() => patch({ signatures: form.signatures.filter((_, j) => j !== i) })} aria-label="Quitar firma"><Trash2 size={16} /></button>
            </div>
          ))}
          <div><button type="button" className="btn btn-sm btn-ghost" disabled={form.signatures.length >= 6} onClick={() => patch({ signatures: [...form.signatures, { label: '', name: '' }] })}><Plus size={16} /> Agregar firma</button></div>
          <Field label="Pie de página (opcional)"><input className="input" maxLength={300} value={form.footer} onChange={(e) => patch({ footer: e.target.value })} /></Field>
        </div>
      </Card>

      <div className="row wrap" style={{ gap: 8 }}>
        <button className="btn" disabled={!dirty || save.isPending || form.title.trim().length < 2} onClick={() => save.mutate()}>{save.isPending ? 'Guardando…' : 'Guardar el diseño'}</button>
        <button className="btn btn-ghost" onClick={() => setPreview(true)}><Eye size={16} /> Vista previa</button>
        {dirty && <span className="xs muted">Hay cambios sin guardar.</span>}
      </div>

      <IndicatorsEditor data={data} />

      {can(Entity.GRADES, Action.READ) && <GradesCsvCard key={level.id} divisions={data.divisions} />}

      {can(Entity.GRADES, Action.READ) && (
        <Card>
          <div className="stack">
            <div>
              <h2 className="h2">Imprimir los boletines de un curso</h2>
              <p className="small muted">Todos los alumnos del curso de una vez, cada uno en hoja aparte, para imprimir o guardar como PDF. El de un solo alumno se imprime desde su ficha, pestaña Boletín.</p>
            </div>
            <div className="row wrap" style={{ gap: 8 }}>
              <select className="select" style={{ minWidth: 200 }} value={printDivision} onChange={(e) => setPrintDivision(e.target.value === '' ? '' : Number(e.target.value))} aria-label="Curso">
                <option value="">Elegí el curso…</option>
                {data.divisions.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
              {printDivision !== '' ? <Link to={`/boletines/curso/${printDivision}`} className="btn btn-ghost"><Printer size={16} /> Ver e imprimir</Link> : <button className="btn btn-ghost" disabled><Printer size={16} /> Ver e imprimir</button>}
            </div>
          </div>
        </Card>
      )}

      <Sheet open={preview} onClose={() => setPreview(false)} title="Vista previa del boletín" size="xl">
        <div className="stack">
          <div className="row wrap" style={{ gap: 8 }}>
            <span className="small muted">Con datos de ejemplo.{dirty && ' Incluye los cambios que todavía no guardaste.'}</span>
            {data.gradeYears.length > 1 && (
              <select className="select" style={{ width: 150 }} value={previewYear ?? data.gradeYears[0]} onChange={(e) => setPreviewYear(Number(e.target.value))} aria-label="Año de ejemplo">
                {data.gradeYears.map((n) => <option key={n} value={n}>{yearName(level, n)}</option>)}
              </select>
            )}
          </div>
          <ReportCardDocument data={sampleCard(data, periods, form, school, previewYear)} />
        </div>
      </Sheet>
    </div>
  );
};
