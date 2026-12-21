/**
 * Años de un nivel: cada colegio tiene los que necesita. Primaria de 7 y Secundaria de 5 en Ciudad de Buenos Aires,
 * 6 y 6 en Provincia de Buenos Aires, un año más en las técnicas y agrarias (6 o 7), o menos si el colegio todavía
 * está abriendo cursos. Acá se agrega un año entero, con los mismos cursos, turnos y materias que el anterior.
 */
import { FormEvent, useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { apiSend } from '../lib/api';
import { Field, Sheet, useToast } from '../ui';
import { INITIAL_ROOMS, MAX_GRADE_YEAR, type Level, type Subject } from './types';
import { yearLabel } from './SubjectsEditor';

const SHIFTS = ['Mañana', 'Tarde', 'Vespertino', 'Jornada completa'];

/** Años que puede tener un nivel: salas de 2 a 5 en Inicial, 1º a 7º en el resto. */
export const yearOptions = (type: Level['type']): number[] => (type === 'INICIAL' ? [...INITIAL_ROOMS] : Array.from({ length: MAX_GRADE_YEAR }, (_, i) => i + 1));

/** Selector del año de un curso, con su nombre ("6º año", "Sala de 4"). Conserva un valor fuera de lista (cursos importados sin año). */
export const YearSelect = ({ type, value, onChange, label = 'Año', style }: { type: Level['type']; value: number; onChange: (year: number) => void; label?: string; style?: React.CSSProperties }) => {
  const options = yearOptions(type);
  return (
    <select className="select" style={style} aria-label={label} value={value} onChange={(e) => onChange(Number(e.target.value))}>
      {!options.includes(value) && <option value={value}>{value ? yearLabel(type, value) : 'Sin año'}</option>}
      {options.map((y) => <option key={y} value={y}>{yearLabel(type, y)}</option>)}
    </select>
  );
};

interface CourseLite { levelId: number; gradeYear?: number; name: string }
interface Result { label: string; divisions: Array<{ name: string }>; subjectsCopied: number }

const NOUN: Record<Level['type'], string> = { INICIAL: 'sala', PRIMARIO: 'grado', SECUNDARIO: 'año' };

export const AddYearButton = ({ level, divisions, subjects, academicYearId, cycle, onDone }: {
  level: Level;
  /** Cursos del ciclo donde se agrega el año. */
  divisions: CourseLite[];
  subjects: Subject[];
  /** Ciclo de destino (por defecto, el actual) y su año calendario, para los textos. */
  academicYearId?: number;
  cycle?: number;
  onDone?: () => void;
}) => {
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const label = (y: number) => yearLabel(level.type, y);
  const noun = NOUN[level.type];

  const mine = useMemo(() => divisions.filter((d) => d.levelId === level.id), [divisions, level.id]);
  const years = useMemo(() => [...new Set(mine.map((d) => d.gradeYear ?? 0))].filter((y) => y > 0).sort((a, b) => a - b), [mine]);
  const missing = yearOptions(level.type).filter((y) => !years.includes(y));
  const last = years[years.length - 1];
  // Lo más común: el año que sigue al último. En Inicial, la sala más grande que falte.
  const suggested = level.type === 'INICIAL' ? missing[missing.length - 1] : last && missing.includes(last + 1) ? last + 1 : missing[0];

  const [gradeYear, setGradeYear] = useState<number | null>(null);
  const [sections, setSections] = useState('');
  const [shift, setShift] = useState('');
  const [copySubjects, setCopySubjects] = useState(true);
  const year = gradeYear !== null && missing.includes(gradeYear) ? gradeYear : suggested;

  // El molde es el año anterior más cercano (si no hay, el siguiente): mismos cursos, turnos y materias.
  const templateYear = year === undefined ? undefined : [...years].reverse().find((y) => y < year) ?? years.find((y) => y > year);
  const templateCourses = templateYear === undefined ? [] : mine.filter((d) => d.gradeYear === templateYear);
  const templateSubjects = templateYear === undefined ? 0 : subjects.filter((s) => s.levelId === level.id && s.gradeYear === templateYear).length;
  const customSections = sections.split(',').map((x) => x.trim()).filter(Boolean);

  const add = useMutation({
    mutationFn: () =>
      apiSend<Result>('POST', `/school/levels/${level.id}/years`, {
        gradeYear: year,
        ...(academicYearId ? { academicYearId } : {}),
        ...(customSections.length ? { sections: customSections } : {}),
        ...(shift ? { shift } : {}),
        copySubjects,
      }),
    onSuccess: (r) => {
      toast(`Listo: ${r.label} con ${r.divisions.length === 1 ? 'el curso' : 'los cursos'} ${r.divisions.map((d) => d.name).join(', ')}${r.subjectsCopied ? ` y ${r.subjectsCopied} ${r.subjectsCopied === 1 ? 'materia' : 'materias'}` : ''}.`);
      qc.invalidateQueries({ queryKey: ['structure'] });
      qc.invalidateQueries({ queryKey: ['promotion-plan'] });
      setOpen(false);
      setGradeYear(null);
      setSections('');
      setShift('');
      onDone?.();
    },
    onError: (e: Error) => toast(e.message, true),
  });

  if (!missing.length) return <button type="button" className="btn btn-sm btn-ghost" disabled title={`${level.name} ya tiene todos los ${noun}s posibles.`}><Plus size={16} /> Agregar {noun}</button>;

  return (
    <>
      <button type="button" className="btn btn-sm" onClick={() => setOpen(true)}><Plus size={16} /> Agregar {noun}</button>
      <Sheet open={open} onClose={() => setOpen(false)} title={`Agregar ${noun} a ${level.name}${cycle ? ` · ciclo ${cycle}` : ''}`}>
        <form className="stack" onSubmit={(e: FormEvent) => (e.preventDefault(), add.mutate())}>
          {level.type !== 'INICIAL' && (
            <p className="small muted" style={{ margin: 0 }}>
              Cada jurisdicción organiza los niveles distinto: en Ciudad de Buenos Aires son 7 grados y 5 años; en Provincia de Buenos Aires, 6 y 6. La secundaria técnica o agraria suma un año (6º o 7º). Cargá los que tenga tu colegio.
            </p>
          )}
          <Field label={`Qué ${noun}`}>
            <select className="select" value={year} onChange={(e) => setGradeYear(Number(e.target.value))}>
              {missing.map((y) => <option key={y} value={y}>{label(y)}</option>)}
            </select>
          </Field>
          <div className="alert alert-info small">
            {customSections.length
              ? `Se ${customSections.length === 1 ? 'crea un curso' : `crean ${customSections.length} cursos`} de ${label(year)}.`
              : templateCourses.length
                ? `Se ${templateCourses.length === 1 ? 'crea el mismo curso' : `crean los mismos ${templateCourses.length} cursos`} que en ${label(templateYear!)} (${templateCourses.map((d) => d.name).join(', ')}), con sus turnos.`
                : `Se crea un curso de ${label(year)}. Después podés sumarle divisiones.`}
          </div>
          <Field label="Secciones (opcional)" hint='Solo si va a tener otros cursos que el año anterior. Separadas por coma, ej: "A, B".'>
            <input className="input" value={sections} onChange={(e) => setSections(e.target.value)} placeholder={templateCourses.length ? `Igual que ${label(templateYear!)}` : 'Una sola'} />
          </Field>
          <Field label="Turno">
            <select className="select" value={shift} onChange={(e) => setShift(e.target.value)}>
              <option value="">{templateCourses.length ? `Igual que ${label(templateYear!)}` : 'Mañana'}</option>
              {SHIFTS.map((x) => <option key={x}>{x}</option>)}
            </select>
          </Field>
          {templateSubjects > 0 && (
            <label className="row small">
              <input type="checkbox" checked={copySubjects} onChange={(e) => setCopySubjects(e.target.checked)} /> Copiar {templateSubjects === 1 ? 'la materia' : `las ${templateSubjects} materias`} de {label(templateYear!)} (después las cambiás en Materias)
            </label>
          )}
          <button className="btn btn-accent btn-block" disabled={add.isPending || year === undefined}>{add.isPending ? 'Agregando…' : `Agregar ${year === undefined ? noun : label(year)}`}</button>
        </form>
      </Sheet>
    </>
  );
};
