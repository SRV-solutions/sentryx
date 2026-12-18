/**
 * POE: Período de Orientación y Evaluación a estudiantes. Tipos y reglas que comparten la carga, la planilla
 * de la materia y la ficha volante. Espejo de api/src/constants/poe.ts.
 */
import type { LevelSettings } from './types';

export type PoeInstance = 'DICIEMBRE' | 'FEBRERO';
export const POE_INSTANCES: Array<{ value: PoeInstance; label: string }> = [
  { value: 'DICIEMBRE', label: 'Diciembre' },
  { value: 'FEBRERO', label: 'Febrero' },
];
export const instanceLabel = (i: PoeInstance) => POE_INSTANCES.find((x) => x.value === i)!.label;
export const POE_TITLE = 'Período de Orientación y Evaluación a estudiantes (POE)';

/** "En proceso": todavía no acreditó la materia. */
export const IN_PROGRESS = 'EP';

/** Un día de clase, con sus horas cátedra de 40 minutos. */
export interface PoeClass { id: string; date: string; hours: number }
/** P: presente · A: ausente todo el día · número: cuántas horas faltó. Sin marca: sin dato. */
export type PoeMark = 'P' | 'A' | number;
export type PoeGrade = typeof IN_PROGRESS | number | null;
export interface PoeBlock { attendance: Record<string, PoeMark>; grade: PoeGrade; gradedOn: string | null }
export type PoeClasses = Partial<Record<PoeInstance, PoeClass[]>>;
export type PoeBlocks = Partial<Record<PoeInstance, PoeBlock>>;
export interface PoeStudent { id: number; firstName: string; lastName: string; /** Orden en la lista del curso: el "Nº de parte". */ number: number }
export interface PoeEntry { studentId: number; notRegular: boolean; blocks: PoeBlocks }

export interface PoeSheetData {
  school: { name: string; logoUrl: string | null };
  year: number | null;
  division: { id: number; name: string };
  level: { id: number; name: string; settings: LevelSettings };
  subject: { id: number; name: string };
  teachers: string[];
  canEdit: boolean;
  canPrintCards: boolean;
  classes: PoeClasses;
  /** Alumno → nota con la que aprueba, solo para quienes repiten y ya habían aprobado la materia. */
  passingOverrides?: Record<number, number>;
  students: Array<PoeStudent & { lastGrade: { period: string; value: number | string; atRisk: boolean } | null }>;
  entries: PoeEntry[];
}

export interface PoeCardsData {
  school: { name: string; logoUrl: string | null };
  year: number | null;
  division: { id: number; name: string };
  passingGrade: number;
  subjects: Array<{ id: number; name: string; classes: PoeClasses }>;
  students: Array<PoeStudent & { subjects: Record<number, { notRegular: boolean; blocks: PoeBlocks; /** Repite y ya la había aprobado: aprueba con esta nota. */ passingGrade?: number }> }>;
}

export const EMPTY_BLOCK: PoeBlock = { attendance: {}, grade: null, gradedOn: null };

const absentHours = (mark: PoeMark, hours: number) => (mark === 'P' ? 0 : mark === 'A' ? hours : Math.min(mark, hours));

/**
 * Porcentaje de asistencia por hora cátedra: horas presentes sobre horas dictadas. Las clases sin dato no cuentan.
 * Sin ninguna marca devuelve null.
 */
export const attendancePercent = (classes: PoeClass[] = [], attendance: PoeBlock['attendance'] = {}): number | null => {
  const marked = classes.filter((c) => attendance[c.id] !== undefined);
  const held = marked.reduce((sum, c) => sum + c.hours, 0);
  if (!held) return null;
  const absent = marked.reduce((sum, c) => sum + absentHours(attendance[c.id], c.hours), 0);
  return Math.round(((held - absent) / held) * 100);
};

/** Cómo se escribe en la planilla: P, A o "2A" (faltó 2 horas). Faltar todas las horas del día es A. */
export const markLabel = (mark: PoeMark | undefined, hours: number) => (mark === undefined ? '' : typeof mark !== 'number' ? mark : mark >= hours ? 'A' : `${mark}A`);

/** Las opciones de asistencia de un día, según sus horas. El valor es el de markLabel. */
export const markOptions = (hours: number): Array<{ value: string; label: string }> => [
  { value: '', label: 'Sin dato' },
  { value: 'P', label: 'P · Presente' },
  { value: 'A', label: 'A · Ausente' },
  ...Array.from({ length: hours - 1 }, (_, i) => ({ value: `${i + 1}A`, label: `${i + 1}A · Faltó ${i + 1} h` })),
];
export const parseMark = (value: string): PoeMark | undefined => (value === '' ? undefined : value === 'P' || value === 'A' ? value : parseInt(value, 10));

const WORDS = ['cero', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez'];
/** La calificación de la ficha volante: "6 (seis)" o "EP". */
export const gradeInWords = (grade: PoeGrade | undefined) => (typeof grade !== 'number' ? (grade ?? '') : WORDS[grade] ? `${grade} (${WORDS[grade]})` : String(grade));

export const isPassed = (block: PoeBlock | undefined, passingGrade: number) => typeof block?.grade === 'number' && block.grade >= passingGrade;
export const isBlankBlock = (block: PoeBlock | undefined) => !block || (block.grade === null && !Object.keys(block.attendance).length);

/** A febrero van quienes no aprobaron en diciembre. */
export const goesTo = (instance: PoeInstance, blocks: PoeBlocks, passingGrade: number) => instance === 'DICIEMBRE' || !isPassed(blocks.DICIEMBRE, passingGrade);

/** "2026-12-01" → "1-dic", como en el encabezado de la planilla. */
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
export const shortDate = (iso: string) => `${Number(iso.slice(8, 10))}-${MONTHS[Number(iso.slice(5, 7)) - 1]}`;
/** "2026-12-14" → "14/12/26". */
export const slashDate = (iso: string | null | undefined) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(2, 4)}` : '');

/** Hoy en la hora de quien carga, como "2026-12-14". */
export const todayIso = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
};

/** La instancia en curso según el mes: de enero a marzo, febrero. */
export const currentInstance = (): PoeInstance => (new Date().getMonth() < 3 ? 'FEBRERO' : 'DICIEMBRE');
export const isInstance = (value: string | null): value is PoeInstance => POE_INSTANCES.some((i) => i.value === value);
