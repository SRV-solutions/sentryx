/**
 * Administración → Boletín: carga por archivo (CSV, se abre y se guarda desde Excel o Google Sheets).
 *  - Criterios por área: se baja la lista actual (o el modelo vacío), se completa y se vuelve a subir.
 *  - Notas y valoraciones de un curso en un período: una planilla con un renglón por alumno y una columna por
 *    área y por criterio. Se guarda con los mismos controles que la carga a mano (escala, período cerrado, permisos).
 */
import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Upload } from 'lucide-react';
import { apiGet, apiSend } from '../../../lib/api';
import { csvRow, downloadText, parseCSVRows, readCsvFile } from '../../../lib/csv';
import { Card, ErrorBox, Field, Sheet, useToast } from '../../../ui';
import type { Level, Period, ReportCard } from '../../../school/types';

export interface ImportIndicator { id: number; subjectId: number | null; parentId: number | null; gradeYear: number | null; text: string; order: number }
interface ImportSubject { id: number; name: string; gradeYear: number | null }

/** Para comparar textos escritos a mano: sin mayúsculas, acentos, espacios de más ni punto final. */
const norm = (s?: string | null) =>
  (s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim().replace(/[.;:]+$/, '');
const fileSlug = (s: string) => norm(s).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'curso';
const FilePick = ({ label, onFile, disabled }: { label: string; onFile: (f: File) => void; disabled?: boolean }) => (
  <label className={`btn btn-sm btn-ghost${disabled ? ' disabled' : ''}`} aria-disabled={disabled}>
    <Upload size={16} /> {label}
    <input type="file" accept=".csv,text/csv,text/plain" hidden disabled={disabled} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f); }} />
  </label>
);

// =====================================================================================================
// Criterios por área
// =====================================================================================================

const CRITERIA_HEADER = ['Año', 'Área', 'Tipo', 'Criterio'];
const MAX_ITEMS = 40;

interface CriteriaGroup {
  label: string;
  subjectId: number | null;
  /** Área actitudinal (por nombre): sus criterios se guardan después de crearla. */
  area: string | null;
  gradeYear: number | null;
  items: string[];
}
interface CriteriaPlan { groups: CriteriaGroup[]; errors: string[]; total: number }

const yearLabel = (level: Level, n: number | null) => (n === null ? 'todos los años' : level.type === 'INICIAL' ? `sala de ${n}` : `${n}º`);

/** La lista actual de criterios como archivo; sin criterios cargados, un modelo con las áreas del nivel para completar. */
const criteriaCsv = (subjects: ImportSubject[], indicators: ImportIndicator[]) => {
  const rows: Array<Array<string | number>> = [];
  const subjectOf = new Map(subjects.map((s) => [s.id, s]));
  for (const subject of subjects) {
    const mine = indicators.filter((i) => i.subjectId === subject.id);
    if (!mine.length) rows.push([subject.gradeYear ?? '', subject.name, 'Materia', '']);
    for (const i of mine) rows.push([i.gradeYear ?? subjectOf.get(subject.id)?.gradeYear ?? '', subject.name, 'Materia', i.text]);
  }
  for (const area of indicators.filter((i) => i.subjectId === null && i.parentId === null)) {
    const children = indicators.filter((i) => i.parentId === area.id);
    if (!children.length) rows.push([area.gradeYear ?? '', area.text, 'Actitudinal', '']);
    for (const c of children) rows.push([area.gradeYear ?? '', area.text, 'Actitudinal', c.text]);
  }
  return [csvRow(CRITERIA_HEADER), ...rows.map(csvRow)].join('\r\n') + '\r\n';
};

const planCriteria = (text: string, level: Level, subjects: ImportSubject[], indicators: ImportIndicator[], gradeYears: number[]): CriteriaPlan => {
  const [header, ...data] = parseCSVRows(text);
  const errors: string[] = [];
  if (!header) return { groups: [], errors: ['El archivo está vacío.'], total: 0 };
  const col = (name: string) => header.findIndex((h) => norm(h) === norm(name));
  const [cYear, cArea, cKind, cText] = [col('Año'), col('Área'), col('Tipo'), col('Criterio')];
  if (cArea < 0 || cText < 0) return { groups: [], errors: ['Faltan las columnas «Área» y «Criterio». Bajá el modelo y completalo sin cambiar los títulos.'], total: 0 };

  const groups = new Map<string, CriteriaGroup>();
  const add = (key: string, group: Omit<CriteriaGroup, 'items'>, item: string, line: number) => {
    const g = groups.get(key) ?? { ...group, items: [] };
    groups.set(key, g);
    if (!item) return;
    if (item.length < 2 || item.length > 400) return void errors.push(`Renglón ${line}: el criterio tiene que tener entre 2 y 400 letras.`);
    if (g.items.some((x) => norm(x) === norm(item))) return;
    if (g.items.length >= MAX_ITEMS) return void errors.push(`Renglón ${line}: «${g.label}» ya tiene ${MAX_ITEMS} criterios, que es el máximo.`);
    g.items.push(item);
  };

  data.forEach((r, n) => {
    const line = n + 2;
    const area = (r[cArea] ?? '').trim();
    const item = (r[cText] ?? '').trim();
    if (!area) return void (item && errors.push(`Renglón ${line}: falta el área.`));
    const rawYear = cYear < 0 ? '' : (r[cYear] ?? '').trim();
    const yearText = norm(rawYear).replace(/[^0-9]/g, '');
    const year = rawYear === '' || norm(rawYear).startsWith('todos') ? null : Number(yearText);
    if (year !== null && (yearText === '' || !gradeYears.includes(year))) return void errors.push(`Renglón ${line}: «${rawYear}» no es un año de ${level.name}. Dejalo vacío si el criterio vale para todos los años.`);
    const kind = cKind < 0 ? '' : norm(r[cKind]);
    const named = subjects.filter((s) => norm(s.name) === norm(area));
    if (kind.startsWith('act') || (!kind && !named.length)) {
      if (area.length > 400) return void errors.push(`Renglón ${line}: el nombre del área es demasiado largo.`);
      return add(`a:${norm(area)}:${year ?? ''}`, { label: `${area} (actitudinal, ${yearLabel(level, year)})`, subjectId: null, area, gradeYear: year }, item, line);
    }
    // La materia puede ser de un año solo ("Matemática" de 3º) o de todo el nivel.
    const matches = year === null ? named : named.filter((s) => s.gradeYear === year).length ? named.filter((s) => s.gradeYear === year) : named.filter((s) => s.gradeYear === null);
    if (!matches.length) return void errors.push(`Renglón ${line}: no hay un área «${area}»${year !== null ? ` en ${yearLabel(level, year)}` : ''} en ${level.name}. Tiene que llamarse igual que en Administración → Estructura.`);
    for (const subject of matches) {
      // En una materia de un año solo, los criterios quedan donde ya estaban (los propios del año o los generales).
      const ownYear = subject.gradeYear !== null && indicators.some((i) => i.subjectId === subject.id && i.gradeYear === subject.gradeYear);
      const gradeYear = subject.gradeYear !== null ? (ownYear ? subject.gradeYear : null) : year;
      add(`s:${subject.id}:${gradeYear ?? ''}`, { label: `${subject.name}${subject.gradeYear !== null ? ` de ${yearLabel(level, subject.gradeYear)}` : ` (${yearLabel(level, gradeYear)})`}`, subjectId: subject.id, area: null, gradeYear }, item, line);
    }
  });
  // Un área de materia sin criterios en el archivo no se toca (el modelo trae todas las áreas en blanco).
  const list = [...groups.values()].filter((g) => g.area !== null || g.items.length);
  return { groups: list, errors, total: list.reduce((sum, g) => sum + g.items.length, 0) };
};

/** Botones de la tarjeta «Criterios por área»: bajar la lista como CSV y subirla completa. */
export const CriteriaCsv = ({ level, subjects, indicators, gradeYears }: { level: Level; subjects: ImportSubject[]; indicators: ImportIndicator[]; gradeYears: number[] }) => {
  const qc = useQueryClient();
  const toast = useToast();
  const [plan, setPlan] = useState<CriteriaPlan | null>(null);
  const [fileName, setFileName] = useState('');
  const [busy, setBusy] = useState(false);

  const apply = async () => {
    if (!plan) return;
    setBusy(true);
    let current = indicators;
    const put = async (body: { subjectId: number | null; parentId: number | null; gradeYear: number | null; items: Array<{ id?: number; text: string }> }) => {
      current = (await apiSend<{ indicators: ImportIndicator[] }>('PUT', `/school/grades/template/${level.id}/indicators`, body)).indicators;
    };
    /** Un criterio que ya existía conserva su identidad (y con ella, las valoraciones cargadas). */
    const withIds = (existing: ImportIndicator[], texts: string[]) => texts.map((text) => ({ id: existing.find((e) => norm(e.text) === norm(text))?.id, text }));
    try {
      for (const g of plan.groups.filter((x) => x.subjectId !== null)) {
        await put({ subjectId: g.subjectId, parentId: null, gradeYear: g.gradeYear, items: withIds(current.filter((i) => i.subjectId === g.subjectId && i.parentId === null && i.gradeYear === g.gradeYear), g.items) });
      }
      const attitudinal = plan.groups.filter((x) => x.area !== null);
      for (const year of [...new Set(attitudinal.map((g) => g.gradeYear))]) {
        // Las áreas nuevas se suman a las que ya había: importar nunca borra un área.
        const areas = current.filter((i) => i.subjectId === null && i.parentId === null && i.gradeYear === year);
        const missing = attitudinal.filter((g) => g.gradeYear === year && !areas.some((a) => norm(a.text) === norm(g.area)));
        if (missing.length) await put({ subjectId: null, parentId: null, gradeYear: year, items: [...areas.map((a) => ({ id: a.id, text: a.text })), ...missing.map((g) => ({ text: g.area! }))] });
      }
      for (const g of attitudinal.filter((x) => x.items.length)) {
        const area = current.find((i) => i.subjectId === null && i.parentId === null && i.gradeYear === g.gradeYear && norm(i.text) === norm(g.area));
        if (area) await put({ subjectId: null, parentId: area.id, gradeYear: g.gradeYear, items: withIds(current.filter((i) => i.parentId === area.id), g.items) });
      }
      toast(`Criterios cargados: ${plan.total} en ${plan.groups.length} ${plan.groups.length === 1 ? 'área' : 'áreas'}`);
      setPlan(null);
    } catch (e) {
      toast(`${(e as Error).message} Lo que ya se había guardado quedó guardado: corregí el archivo y volvé a subirlo.`, true);
    } finally {
      setBusy(false);
      qc.invalidateQueries({ queryKey: ['report-template', level.id] });
      qc.invalidateQueries({ queryKey: ['report-card'] });
      qc.invalidateQueries({ queryKey: ['report-cards-division'] });
    }
  };

  return (
    <>
      <div className="stack" style={{ gap: 6 }}>
        <div className="row wrap" style={{ gap: 8 }}>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => downloadText(`criterios-${fileSlug(level.name)}.csv`, criteriaCsv(subjects, indicators))}>
            <Download size={16} /> {indicators.length ? 'Bajar los criterios (CSV)' : 'Bajar el modelo (CSV)'}
          </button>
          <FilePick label="Subir criterios (CSV)" onFile={async (f) => { setFileName(f.name); setPlan(planCriteria(await readCsvFile(f), level, subjects, indicators, gradeYears)); }} />
        </div>
        <p className="xs muted" style={{ margin: 0 }}>
          Para cargar todos los criterios de una vez: bajá el archivo, abrilo con Excel o Google Sheets, escribí un criterio por renglón y subilo. «Año» vacío = vale para todos los años; «Tipo» es Materia o Actitudinal (para una valoración actitudinal, en «Área» va su nombre, por ejemplo Convivencia).
        </p>
      </div>
      <Sheet open={!!plan} onClose={() => !busy && setPlan(null)} title="Subir criterios">
        {plan && (
          <div className="stack">
            <p className="small muted" style={{ margin: 0 }}>{fileName}</p>
            {plan.errors.length > 0 && (
              <div className="alert alert-warn small">
                <div>
                  <b>{plan.errors.length === 1 ? 'Hay 1 renglón para revisar' : `Hay ${plan.errors.length} renglones para revisar`}</b> (no se cargan):
                  <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>{plan.errors.slice(0, 12).map((e, i) => <li key={i}>{e}</li>)}</ul>
                  {plan.errors.length > 12 && <div>…y {plan.errors.length - 12} más.</div>}
                </div>
              </div>
            )}
            {plan.groups.length > 0 ? (
              <>
                <p className="small" style={{ margin: 0 }}>Se van a cargar <b>{plan.total} criterios</b> en {plan.groups.length} {plan.groups.length === 1 ? 'área' : 'áreas'}. En cada una, la lista del archivo reemplaza a la que había; las áreas que no están en el archivo no se tocan.</p>
                <div className="stack" style={{ gap: 4, maxHeight: 260, overflow: 'auto' }}>
                  {plan.groups.map((g, i) => <div key={i} className="row-between small"><span>{g.label}</span><span className="muted">{g.items.length ? `${g.items.length} ${g.items.length === 1 ? 'criterio' : 'criterios'}` : 'solo el área'}</span></div>)}
                </div>
                <button className="btn btn-block" disabled={busy} onClick={apply}>{busy ? 'Cargando…' : 'Cargar estos criterios'}</button>
              </>
            ) : (
              <div className="alert alert-info small">No encontramos criterios para cargar en el archivo.</div>
            )}
          </div>
        )}
      </Sheet>
    </>
  );
};

// =====================================================================================================
// Notas y valoraciones de un curso
// =====================================================================================================

type Column =
  | { kind: 'area'; header: string; subjectId: number }
  | { kind: 'criterion'; header: string; subjectId: number | null; indicatorId: number };
interface CourseData { division: { id: number; name: string }; items: ReportCard[] }
interface Change { studentId: number; column: Column; numericValue: number | null; conceptualValue: string | null; narrative: string | null }
interface GradesPlan { changes: Change[]; errors: string[]; same: number; students: number }
type Outcome = { label: string; saved: number; error?: string };

const SEP = ' > ';
const studentName = (c: ReportCard) => `${c.student.lastName}, ${c.student.firstName}`;
const isClosing = (p: Period) => !!p.summaryOf || !!p.isFinal;
const numberText = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n).replace('.', ','));

/** Columnas de la planilla de un período: cada área y, en los períodos comunes, sus criterios y las valoraciones actitudinales. */
const columnsFor = (items: ReportCard[], period: Period): Column[] => {
  const first = items[0];
  if (!first) return [];
  // Solo los criterios que tienen todos los alumnos (uno dado de baja figura únicamente en quien ya lo tenía valorado).
  const everywhere = (id: number, pick: (c: ReportCard) => number[]) => items.every((c) => pick(c).includes(id));
  const subjectIds = (c: ReportCard) => c.rows.flatMap((r) => (r.indicators ?? []).map((i) => i.id));
  const attitudinalIds = (c: ReportCard) => (c.attitudinal ?? []).flatMap((a) => [a.id, ...a.indicators.map((i) => i.id)]);
  const columns: Column[] = [];
  for (const row of first.rows.filter((r) => items.every((c) => c.rows.some((x) => x.subjectId === r.subjectId)))) {
    columns.push({ kind: 'area', header: row.subject, subjectId: row.subjectId });
    if (isClosing(period)) continue;
    for (const i of row.indicators ?? []) if (everywhere(i.id, subjectIds)) columns.push({ kind: 'criterion', header: `${row.subject}${SEP}${i.text}`, subjectId: row.subjectId, indicatorId: i.id });
  }
  if (isClosing(period)) return columns;
  for (const area of first.attitudinal ?? []) {
    if (!everywhere(area.id, attitudinalIds)) continue;
    columns.push({ kind: 'criterion', header: area.text, subjectId: null, indicatorId: area.id });
    for (const i of area.indicators) if (everywhere(i.id, attitudinalIds)) columns.push({ kind: 'criterion', header: `${area.text}${SEP}${i.text}`, subjectId: null, indicatorId: i.id });
  }
  return columns;
};

/** Valor que hoy tiene un alumno en una columna. */
const currentCell = (card: ReportCard, column: Column, periodId: number) => {
  if (column.kind === 'area') return card.rows.find((r) => r.subjectId === column.subjectId)?.grades[periodId];
  const all = [...card.rows.flatMap((r) => r.indicators ?? []), ...(card.attitudinal ?? []).flatMap((a) => [a, ...a.indicators])];
  return all.find((i) => i.id === column.indicatorId)?.grades[periodId];
};
const cellText = (card: ReportCard, column: Column, period: Period) => {
  const g = currentCell(card, column, period.id);
  if (!g) return '';
  if (column.kind === 'area' && period.kind === 'NARRATIVE') return (g as { narrative?: string | null }).narrative ?? '';
  return g.numericValue !== null && g.numericValue !== undefined ? numberText(g.numericValue) : g.conceptualValue ?? '';
};

const gradesCsv = (items: ReportCard[], period: Period) => {
  const columns = columnsFor(items, period);
  const lines = [csvRow(['ID', 'DNI', 'Alumno', ...columns.map((c) => c.header)])];
  for (const card of items) lines.push(csvRow([card.student.id, card.student.dni ?? '', studentName(card), ...columns.map((c) => cellText(card, c, period))]));
  return lines.join('\r\n') + '\r\n';
};

const planGrades = (text: string, items: ReportCard[], period: Period): GradesPlan => {
  const [header, ...data] = parseCSVRows(text);
  const errors: string[] = [];
  if (!header) return { changes: [], errors: ['El archivo está vacío.'], same: 0, students: 0 };
  const settings = items[0].level.settings;
  const columns = columnsFor(items, period);
  const at = (name: string) => header.findIndex((h) => norm(h) === norm(name));
  const [cId, cDni, cName] = [at('ID'), at('DNI'), at('Alumno')];
  if (cId < 0 && cDni < 0 && cName < 0) return { changes: [], errors: ['No encontramos las columnas «ID», «DNI» o «Alumno». Bajá la planilla de este curso y completala sin cambiar los títulos.'], same: 0, students: 0 };
  const mapped = header.map((h, i) => (i === cId || i === cDni || i === cName ? null : columns.find((c) => norm(c.header) === norm(h)) ?? null));
  header.forEach((h, i) => {
    if (i !== cId && i !== cDni && i !== cName && !mapped[i] && h.trim()) errors.push(`La columna «${h.trim()}» no corresponde a un área o criterio de este curso en ${period.name}: se ignora.`);
  });
  if (!mapped.some(Boolean)) return { changes: [], errors: [...errors, 'Ninguna columna del archivo corresponde a este curso.'], same: 0, students: 0 };

  const changes: Change[] = [];
  const seen = new Set<number>();
  let same = 0;
  data.forEach((r, n) => {
    const line = n + 2;
    const id = cId >= 0 ? Number((r[cId] ?? '').trim()) : NaN;
    const dni = cDni >= 0 ? (r[cDni] ?? '').replace(/\D/g, '') : '';
    const name = cName >= 0 ? norm(r[cName]) : '';
    const card = items.find((c) => c.student.id === id) ?? (dni ? items.find((c) => (c.student.dni ?? '').replace(/\D/g, '') === dni) : undefined) ?? (name ? items.find((c) => norm(studentName(c)) === name) : undefined);
    if (!card) return void errors.push(`Renglón ${line}: no encontramos a ${(cName >= 0 && r[cName]?.trim()) || 'ese alumno'} en este curso.`);
    if (seen.has(card.student.id)) return void errors.push(`Renglón ${line}: ${studentName(card)} está repetido; se toma el primero.`);
    seen.add(card.student.id);
    mapped.forEach((column, i) => {
      const raw = (r[i] ?? '').trim();
      // Vacío o guion: no se evaluó, no cambia nada.
      if (!column || !raw || raw === '-' || raw === '—') return;
      const where = `Renglón ${line} (${studentName(card)}), «${column.header}»`;
      const kind = column.kind === 'area' ? period.kind : period.kind === 'NUMERIC' ? 'NUMERIC' : 'CONCEPTUAL';
      const change: Change = { studentId: card.student.id, column, numericValue: null, conceptualValue: null, narrative: null };
      if (kind === 'NUMERIC') {
        // Acepta "8", "8,5" y también "8 - Avanzado".
        const m = raw.match(/^(\d{1,3}(?:[.,]\d{1,2})?)(?:\s*[-–].*)?$/);
        const value = m ? Number(m[1].replace(',', '.')) : NaN;
        if (Number.isNaN(value) || value < settings.numericMin || value > settings.numericMax) return void errors.push(`${where}: «${raw}» no es una nota de ${settings.numericMin} a ${settings.numericMax}.`);
        change.numericValue = Math.round(value * 100) / 100;
      } else if (kind === 'CONCEPTUAL') {
        const value = settings.conceptualScale.find((v) => norm(v) === norm(raw));
        if (!value) return void errors.push(`${where}: «${raw}» no está en la escala (${settings.conceptualScale.join(', ')}).`);
        change.conceptualValue = value;
      } else {
        change.narrative = raw.slice(0, 5000);
      }
      const now = currentCell(card, column, period.id);
      const unchanged = now && (now.numericValue ?? null) === change.numericValue && (now.conceptualValue ?? null) === change.conceptualValue && (kind !== 'NARRATIVE' || ((now as { narrative?: string | null }).narrative ?? null) === change.narrative);
      if (unchanged) same++;
      else changes.push(change);
    });
  });
  return { changes, errors, same, students: seen.size };
};

/** Tarjeta «Cargar notas desde un archivo»: planilla del curso para completar en Excel y volver a subir. */
export const GradesCsvCard = ({ divisions }: { divisions: Array<{ id: number; name: string }> }) => {
  const qc = useQueryClient();
  const toast = useToast();
  const [divisionId, setDivisionId] = useState<number | ''>('');
  const [periodId, setPeriodId] = useState<number | ''>('');
  const [plan, setPlan] = useState<GradesPlan | null>(null);
  const [fileName, setFileName] = useState('');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome[] | null>(null);
  const q = useQuery({ queryKey: ['report-cards-division', divisionId], queryFn: () => apiGet<CourseData>(`/school/grades/report-cards/division/${divisionId}`), enabled: divisionId !== '' });
  const items = q.data?.items ?? [];
  const periods = items[0]?.periods ?? [];
  const period = periods.find((p) => p.id === periodId) ?? null;
  const columns = useMemo(() => (period ? columnsFor(items, period) : []), [items, period]);
  const courseName = q.data?.division.name ?? '';

  const save = async () => {
    if (!plan || !period || divisionId === '') return;
    setBusy(true);
    const results: Outcome[] = [];
    const attempt = async (label: string, count: number, run: () => Promise<unknown>) => {
      try {
        await run();
        results.push({ label, saved: count });
      } catch (e) {
        results.push({ label, saved: 0, error: (e as Error).message });
      }
    };
    const labelOf = (subjectId: number | null) => (subjectId === null ? 'Valoraciones actitudinales' : items[0].rows.find((r) => r.subjectId === subjectId)?.subject ?? 'Área');
    // Nota de cada área: una planilla por materia, igual que cuando la carga la docente.
    const areaChanges = plan.changes.filter((c) => c.column.kind === 'area');
    for (const subjectId of [...new Set(areaChanges.map((c) => c.column.subjectId as number))]) {
      const entries = areaChanges
        .filter((c) => c.column.subjectId === subjectId)
        .map((c) => {
          // La observación que ya tenía se conserva (la planilla no la trae).
          const now = items.find((x) => x.student.id === c.studentId)?.rows.find((r) => r.subjectId === subjectId)?.grades[period.id];
          return { studentId: c.studentId, numericValue: c.numericValue, conceptualValue: c.conceptualValue, narrative: c.narrative, observation: now?.observation ?? null };
        });
      await attempt(labelOf(subjectId), entries.length, async () => {
        for (let i = 0; i < entries.length; i += 80) await apiSend('PUT', '/school/grades/sheet', { divisionId, subjectId, periodId: period.id, entries: entries.slice(i, i + 80) });
      });
    }
    const criteria = plan.changes.filter((c) => c.column.kind === 'criterion');
    for (const subjectId of [...new Set(criteria.map((c) => c.column.subjectId))]) {
      const entries = criteria.filter((c) => c.column.subjectId === subjectId).map((c) => ({ studentId: c.studentId, indicatorId: (c.column as Extract<Column, { kind: 'criterion' }>).indicatorId, numericValue: c.numericValue, conceptualValue: c.conceptualValue }));
      await attempt(`${labelOf(subjectId)}${subjectId === null ? '' : ' · criterios'}`, entries.length, async () => {
        for (let i = 0; i < entries.length; i += 2000) await apiSend('PUT', '/school/grades/indicators/sheet', { divisionId, subjectId, periodId: period.id, entries: entries.slice(i, i + 2000) });
      });
    }
    setBusy(false);
    setPlan(null);
    setOutcome(results);
    const saved = results.reduce((sum, r) => sum + r.saved, 0);
    const failed = results.filter((r) => r.error).length;
    toast(failed ? `Se guardaron ${saved} valores; ${failed} ${failed === 1 ? 'área no se pudo guardar' : 'áreas no se pudieron guardar'}` : `Planilla cargada: ${saved} valores guardados`, !!failed);
    qc.invalidateQueries({ queryKey: ['report-cards-division', divisionId] });
    qc.invalidateQueries({ queryKey: ['report-card'] });
    qc.invalidateQueries({ queryKey: ['grade-sheet'] });
    qc.invalidateQueries({ queryKey: ['indicator-sheet'] });
  };

  return (
    <Card>
      <div className="stack">
        <div>
          <h2 className="h2">Cargar notas desde un archivo</h2>
          <p className="small muted">Para pasar de una vez las notas y las valoraciones de un curso (por ejemplo, las que tenías en otro sistema o en una planilla). Bajás la planilla del curso, la completás en Excel o Google Sheets y la subís. Se guarda con los mismos controles que la carga a mano y queda en la auditoría.</p>
        </div>
        <div className="row wrap" style={{ gap: 12 }}>
          <Field label="Curso">
            <select className="select" style={{ minWidth: 200 }} value={divisionId} onChange={(e) => (setDivisionId(e.target.value === '' ? '' : Number(e.target.value)), setPeriodId(''), setOutcome(null))}>
              <option value="">Elegí el curso…</option>
              {divisions.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </Field>
          <Field label="Período">
            <select className="select" style={{ minWidth: 200 }} value={periodId} disabled={!periods.length} onChange={(e) => (setPeriodId(e.target.value === '' ? '' : Number(e.target.value)), setOutcome(null))}>
              <option value="">{divisionId === '' ? 'Primero elegí el curso' : q.isLoading ? 'Cargando…' : 'Elegí el período…'}</option>
              {periods.map((p) => <option key={p.id} value={p.id}>{p.name}{p.closed ? ' (cerrado)' : ''}</option>)}
            </select>
          </Field>
        </div>
        {q.error && <ErrorBox error={q.error} />}
        {divisionId !== '' && q.data && !items.length && <div className="alert alert-info small">Ese curso no tiene alumnos.</div>}
        {period && (
          <>
            <p className="xs muted" style={{ margin: 0 }}>
              La planilla de {courseName} trae {items.length} {items.length === 1 ? 'alumno' : 'alumnos'} y {columns.length} {columns.length === 1 ? 'columna' : 'columnas'}
              {isClosing(period) ? ' (una por área: este período no lleva criterios)' : ' (cada área, sus criterios y las valoraciones actitudinales)'}, con lo que ya está cargado.{' '}
              {period.kind === 'NUMERIC' ? 'Las notas van en números (8 o 8,5).' : period.kind === 'CONCEPTUAL' ? `Las valoraciones van con las palabras de la escala: ${items[0].level.settings.conceptualScale.join(', ')}.` : `En cada área va el informe escrito; en los criterios, las palabras de la escala: ${items[0].level.settings.conceptualScale.join(', ')}.`}{' '}
              Una celda vacía o con un guion no cambia nada. No borres las columnas ID ni Alumno.
            </p>
            <div className="row wrap" style={{ gap: 8 }}>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => downloadText(`notas-${fileSlug(courseName)}-${fileSlug(period.name)}.csv`, gradesCsv(items, period))}><Download size={16} /> Bajar la planilla (CSV)</button>
              <FilePick label="Subir la planilla completa" onFile={async (f) => { setFileName(f.name); setOutcome(null); setPlan(planGrades(await readCsvFile(f), items, period)); }} />
            </div>
          </>
        )}
        {outcome && (
          <div className={`alert small ${outcome.some((o) => o.error) ? 'alert-warn' : 'alert-info'}`}>
            <div>
              <b>Resultado de la carga</b>
              <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                {outcome.map((o, i) => <li key={i}>{o.label}: {o.error ? `no se guardó. ${o.error}` : `${o.saved} ${o.saved === 1 ? 'valor guardado' : 'valores guardados'}`}</li>)}
                {!outcome.length && <li>No había nada para guardar.</li>}
              </ul>
            </div>
          </div>
        )}
      </div>
      <Sheet open={!!plan} onClose={() => !busy && setPlan(null)} title="Subir la planilla">
        {plan && period && (
          <div className="stack">
            <p className="small muted" style={{ margin: 0 }}>{fileName} · {courseName} · {period.name}</p>
            {plan.errors.length > 0 && (
              <div className="alert alert-warn small">
                <div>
                  <b>{plan.errors.length === 1 ? 'Hay 1 dato para revisar' : `Hay ${plan.errors.length} datos para revisar`}</b> (esos no se cargan; el resto sí):
                  <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>{plan.errors.slice(0, 12).map((e, i) => <li key={i}>{e}</li>)}</ul>
                  {plan.errors.length > 12 && <div>…y {plan.errors.length - 12} más.</div>}
                </div>
              </div>
            )}
            {plan.changes.length > 0 ? (
              <>
                <p className="small" style={{ margin: 0 }}>
                  Se van a guardar <b>{plan.changes.length} {plan.changes.length === 1 ? 'valor' : 'valores'}</b> de {new Set(plan.changes.map((c) => c.studentId)).size} {new Set(plan.changes.map((c) => c.studentId)).size === 1 ? 'alumno' : 'alumnos'}
                  {plan.same > 0 && <> ({plan.same} ya estaban cargados igual)</>}.{period.closed && ' El período está cerrado: solo lo puede modificar la conducción.'}
                </p>
                <button className="btn btn-block" disabled={busy} onClick={save}>{busy ? 'Guardando…' : 'Guardar en el boletín'}</button>
              </>
            ) : (
              <div className="alert alert-info small">{plan.same > 0 ? 'Todo lo que trae el archivo ya estaba cargado igual: no hay nada para guardar.' : 'No encontramos notas para cargar en el archivo.'}</div>
            )}
          </div>
        )}
      </Sheet>
    </Card>
  );
};
