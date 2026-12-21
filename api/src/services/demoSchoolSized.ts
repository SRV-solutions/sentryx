/**
 * Colegio de demostración A MEDIDA (consola → Colegios → Colegio demo): se elige cuántos años y cuántos cursos
 * tiene cada nivel, cuántos alumnos por curso y cuántos familiares por alumno. Arma solo las materias de cada
 * año y los docentes que hacen falta (maestra de grado y especiales en Inicial y Primario; uno o más por materia
 * en Secundario), para que la Facturación del demo muestre cuánto pagaría ese colegio por mes. Cada nivel sale
 * con su boletín de ejemplo ya cargado y con un diseño distinto (services/demoReportCards.ts).
 *
 * `planDemoSchool` es puro: calcula todo sin tocar la base (lo usa el formulario para mostrar los totales antes
 * de crear). `createSizedDemoSchool` lo ejecuta por lotes. Todos los datos son ficticios: emails
 * @d<id>.example.com y DNIs de 9 dígitos, que no existen.
 */
import bcrypt from 'bcrypt';
import { QueryTypes } from 'sequelize';
import * as M from '../models';
import { createSchool } from './schoolSetup';
import { addDemoReportCards, demoEarlierSchoolDays, demoGrade, demoPublishedPeriods, setupDemoGrading } from './demoReportCards';
import { evaluateAlerts } from './alerts';
import { LevelType, LEVEL_TYPES } from '../constants/school';
import { RoleCode, SchoolRole } from '../constants/roles';
import { reconcileAccess } from './billing';
import { planPrice, DEFAULT_PLAN } from '../constants/plans';
import { addDemoContent } from '../scripts/demoContent';
import { demoDomain } from '../lib/emails';
import { badRequest } from '../lib/http';

export interface DemoLevelConfig {
  /** Salas, grados o años del nivel. */
  years: number;
  /** Cursos por cada año (1 = una sola división; 2 = A y B…). */
  divisions: number;
}
export interface SizedDemoConfig {
  levels: Partial<Record<LevelType, DemoLevelConfig>>;
  studentsPerCourse: number;
  guardiansPerStudent: number;
}

export const DEMO_DEFAULTS: SizedDemoConfig = {
  levels: { INICIAL: { years: 3, divisions: 1 }, PRIMARIO: { years: 7, divisions: 1 }, SECUNDARIO: { years: 5, divisions: 1 } },
  studentsPerCourse: 30,
  guardiansPerStudent: 2,
};
// Secundario hasta 7: la técnica y la agraria de las jurisdicciones 6+6 (Provincia de Buenos Aires entre ellas).
export const DEMO_LIMITS = { years: { INICIAL: 3, PRIMARIO: 7, SECUNDARIO: 7 } as Record<LevelType, number>, divisions: 6, studentsPerCourse: 45, guardiansPerStudent: 2, students: 2500 };

/** Conducción y administración: siempre las mismas 7 cuentas. */
const STAFF: Array<[string, string, string, SchoolRole, LevelType | null, string, string]> = [
  ['Laura', 'Benítez', 'representante', 'REPRESENTANTE_LEGAL', null, 'Representante Legal', 'Todo el colegio, incluida la facturación'],
  ['Patricia', 'Suárez', 'directora', 'DIRECTOR', 'PRIMARIO', 'Dirección · Primario', 'Conducción de Primario'],
  ['Graciela', 'Molina', 'vicedirectora', 'VICEDIRECTOR', 'PRIMARIO', 'Vicedirección · Primario', 'Acompaña a la conducción de Primario'],
  ['Silvia', 'Castro', 'rectora', 'RECTOR', 'SECUNDARIO', 'Rectoría · Secundario', 'Conducción de Secundario'],
  ['Andrea', 'Ríos', 'secretaria', 'SECRETARIO', null, 'Secretaría', 'Altas, legajos y comunicados de toda la institución'],
  ['Carla', 'Ortiz', 'preceptora', 'PRECEPTOR', 'SECUNDARIO', 'Preceptoría · Secundario', 'Asistencia, alertas y canales de Secundario'],
  ['Diego', 'Navarro', 'administracion', 'ADMINISTRACION', null, 'Administración', 'Altas de familias, comunicados y cobro de cuotas (no ve notas)'],
];

/** Materias de cada nivel. `homeroom` = las da la docente del curso; el resto, docentes de la materia. */
const INICIAL_SUBJECTS = { homeroom: ['Sala'], special: ['Música', 'Educación Física'] };
const PRIMARIO_SUBJECTS = { homeroom: ['Prácticas del Lenguaje', 'Matemática', 'Ciencias Naturales', 'Ciencias Sociales'], special: ['Inglés', 'Educación Física', 'Música', 'Plástica', 'Informática'] };
const SECUNDARIO_BASIC = ['Lengua y Literatura', 'Matemática', 'Inglés', 'Historia', 'Geografía', 'Biología', 'Educación Tecnológica', 'Educación Artística', 'Formación Ética y Ciudadana', 'Educación Física'];
const SECUNDARIO_UPPER = ['Lengua y Literatura', 'Matemática', 'Inglés', 'Historia', 'Geografía', 'Física', 'Química', 'Economía', 'Filosofía', 'Informática', 'Educación Física'];
/** Módulos semanales de cada materia (la grilla de cada nivel tiene 20, 20 y 35 módulos por semana). */
const WEEKLY_HOURS: Record<'INICIAL' | 'PRIMARIO' | 'SECUNDARIO_BASIC' | 'SECUNDARIO_UPPER', Record<string, number>> = {
  INICIAL: { Sala: 16, Música: 2, 'Educación Física': 2 },
  PRIMARIO: { 'Prácticas del Lenguaje': 5, Matemática: 5, 'Ciencias Naturales': 2, 'Ciencias Sociales': 2, Inglés: 2, 'Educación Física': 1, Música: 1, Plástica: 1, Informática: 1 },
  // Secundario: 28 a 30 módulos de los 35 de la semana (algún día salen antes).
  SECUNDARIO_BASIC: { 'Lengua y Literatura': 4, Matemática: 4, Inglés: 3, Historia: 3, Geografía: 3, Biología: 3, 'Educación Tecnológica': 2, 'Educación Artística': 2, 'Formación Ética y Ciudadana': 2, 'Educación Física': 2 },
  SECUNDARIO_UPPER: { 'Lengua y Literatura': 4, Matemática: 4, Inglés: 3, Historia: 3, Geografía: 2, Física: 3, Química: 3, Economía: 2, Filosofía: 2, Informática: 2, 'Educación Física': 2 },
};
/** Módulos semanales que toma como máximo un docente de materia antes de sumar otro. */
const TEACHER_CAPACITY: Record<LevelType, number> = { INICIAL: 16, PRIMARIO: 16, SECUNDARIO: 24 };

/**
 * Horario institucional de cada nivel (el mismo formato que Administración → Horarios): entrada, duración del
 * módulo y recreos. Los bloques dobles arrancan en `pairStarts`, para que no queden partidos por un recreo largo.
 */
export const DEMO_GRIDS: Record<LevelType, { start: string; moduleMinutes: number; breaks: Array<{ from: string; minutes: number; label?: string }>; periods: number; pairStarts: number[]; shift: string }> = {
  INICIAL: { start: '08:30', moduleMinutes: 45, breaks: [{ from: '10:00', minutes: 30, label: 'Recreo y merienda' }], periods: 4, pairStarts: [0, 2], shift: 'Mañana' },
  PRIMARIO: { start: '08:00', moduleMinutes: 60, breaks: [{ from: '10:00', minutes: 20 }], periods: 4, pairStarts: [0, 2], shift: 'Mañana' },
  SECUNDARIO: { start: '07:30', moduleMinutes: 40, breaks: [{ from: '08:50', minutes: 10 }, { from: '10:20', minutes: 10 }, { from: '11:50', minutes: 10 }], periods: 7, pairStarts: [0, 2, 4], shift: 'Mañana' },
};
const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const toTime = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
/** Inicio y fin de cada módulo del día, salteando los recreos. */
export const periodTimes = (level: LevelType) => {
  const g = DEMO_GRIDS[level];
  const breaks = g.breaks.map((b) => ({ s: toMin(b.from), e: toMin(b.from) + b.minutes }));
  const out: Array<{ from: string; to: string }> = [];
  let cursor = toMin(g.start);
  for (let k = 0; k < g.periods; k++) {
    for (const b of breaks) if (cursor < b.e && cursor + g.moduleMinutes > b.s) cursor = b.e;
    out.push({ from: toTime(cursor), to: toTime(cursor + g.moduleMinutes) });
    cursor += g.moduleMinutes;
  }
  return out;
};
const DAYS = [1, 2, 3, 4, 5];

const SECTION_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

interface PlannedSubject { level: LevelType; name: string; gradeYear: number | null }
interface PlannedDivision { level: LevelType; name: string; gradeYear: number; section: string | null }
interface PlannedTeacher { level: LevelType; teaches: string }
interface PlannedAssignment { division: number; subject: number; teacher: number; hours: number }
/** Un bloque de la grilla semanal: `size` módulos seguidos desde `period` (0 = el primero del día). */
export interface PlannedClass { teacher: number; division: number; subject: number; day: number; period: number; size: number }

export interface DemoPlan {
  config: SizedDemoConfig;
  levels: LevelType[];
  divisions: PlannedDivision[];
  subjects: PlannedSubject[];
  teachers: PlannedTeacher[];
  assignments: PlannedAssignment[];
  /** Grilla semanal: cada bloque con su docente, curso y materia. */
  timetable: PlannedClass[];
  /** Módulos que no entraron en la grilla sin superponer docentes (debería ser 0). */
  unscheduled: number;
  totals: {
    byLevel: Array<{ level: LevelType; courses: number; students: number; teachers: number; subjects: number }>;
    courses: number;
    students: number;
    guardians: number;
    teachers: number;
    staff: number;
    /** Cuentas de estudiantes: solo Secundario. */
    studentAccounts: number;
    /** Personas con acceso: lo que se factura. */
    people: number;
    /** Precio de lista del plan Básico, por mes. */
    pricePerPerson: number;
    monthly: number;
  };
}

const clamp = (n: unknown, min: number, max: number, fallback: number) => {
  const v = Math.round(Number(n));
  return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
};

/** Normaliza lo que manda el formulario: niveles válidos y números dentro de los límites. */
export const normalizeDemoConfig = (input?: Partial<SizedDemoConfig> | null): SizedDemoConfig => {
  const levels: SizedDemoConfig['levels'] = {};
  const source = input?.levels ?? DEMO_DEFAULTS.levels;
  for (const type of LEVEL_TYPES) {
    const l = source[type];
    if (!l) continue;
    levels[type] = { years: clamp(l.years, 1, DEMO_LIMITS.years[type], DEMO_DEFAULTS.levels[type]!.years), divisions: clamp(l.divisions, 1, DEMO_LIMITS.divisions, 1) };
  }
  return {
    levels,
    studentsPerCourse: clamp(input?.studentsPerCourse, 1, DEMO_LIMITS.studentsPerCourse, DEMO_DEFAULTS.studentsPerCourse),
    guardiansPerStudent: clamp(input?.guardiansPerStudent, 1, DEMO_LIMITS.guardiansPerStudent, DEMO_DEFAULTS.guardiansPerStudent),
  };
};

const divisionName = (level: LevelType, year: number, section: number, divisions: number) => {
  if (level === 'INICIAL') return divisions > 1 ? `Sala de ${year} ${SECTION_LETTERS[section]}` : `Sala de ${year}`;
  if (level === 'PRIMARIO') return divisions > 1 ? `${year}º ${SECTION_LETTERS[section]}` : `${year}º grado`;
  return divisions > 1 ? `${year}º ${section + 1}ª` : `${year}º año`;
};

/**
 * Grilla semanal de un nivel: reparte las horas de cada materia en bloques de 2 módulos (y uno suelto si son
 * impares), en días distintos cuando se puede, sin que un curso ni un docente tengan dos clases a la vez.
 * Primero ubica a los docentes que comparten cursos (especiales y profesores), de más a menos carga; al final,
 * a la docente de cada sala o grado, que solo está en su curso y completa los huecos. `seed` cambia el orden
 * de días y módulos para reintentar si algo no entra.
 */
const scheduleLevel = (level: LevelType, divisions: PlannedDivision[], assignments: PlannedAssignment[], seed: number) => {
  const g = DEMO_GRIDS[level];
  const timetable: PlannedClass[] = [];
  let unscheduled = 0;
  const busyDivision = new Map<number, Set<string>>();
  const busyTeacher = new Map<number, Set<string>>();
  const daysOf = new Map<string, Set<number>>();
  const mine = assignments.filter((a) => divisions[a.division].level === level);
  const load = new Map<number, number>();
  const coursesOf = new Map<number, Set<number>>();
  for (const a of mine) {
    load.set(a.teacher, (load.get(a.teacher) ?? 0) + a.hours);
    coursesOf.set(a.teacher, (coursesOf.get(a.teacher) ?? new Set()).add(a.division));
  }
  const shared = (t: number) => (coursesOf.get(t)?.size ?? 0) > 1;
  const chunks = mine.flatMap((a) => {
    const sizes: number[] = [];
    for (let h = a.hours; h > 0; h -= 2) sizes.push(Math.min(2, h));
    return sizes.map((size, n) => ({ ...a, size, n }));
  });
  chunks.sort((x, y) => Number(shared(y.teacher)) - Number(shared(x.teacher)) || (load.get(y.teacher) ?? 0) - (load.get(x.teacher) ?? 0) || x.teacher - y.teacher || y.size - x.size || x.division - y.division);
  const setOf = (map: Map<number, Set<string>>, k: number) => map.get(k) ?? (map.set(k, new Set()), map.get(k)!);
  const all = Array.from({ length: g.periods }, (_, i) => i);
  const place = (c: (typeof chunks)[number], size: number, sameDay: boolean, anyStart: boolean) => {
    const dk = `${c.division}:${c.subject}`;
    const used = daysOf.get(dk) ?? (daysOf.set(dk, new Set()), daysOf.get(dk)!);
    const rot = (c.division * 2 + c.subject + c.n + seed) % DAYS.length;
    const div0 = setOf(busyDivision, c.division);
    const dayLoad = (day: number) => g.periods - all.filter((p) => !div0.has(`${day}:${p}`)).length;
    // Primero los días en que el curso tiene menos clases: la semana queda pareja de lunes a viernes.
    const days = DAYS.map((_, i) => DAYS[(i + rot) % DAYS.length]).sort((x, y) => dayLoad(x) - dayLoad(y));
    const shift = (c.division + c.n + seed * 3) % all.length;
    const starts = size === 2 && !anyStart ? g.pairStarts : all.map((_, i) => all[(i + shift) % all.length]);
    const div = setOf(busyDivision, c.division);
    const tch = setOf(busyTeacher, c.teacher);
    for (const day of days) {
      if (!sameDay && used.has(day)) continue;
      for (const period of starts) {
        if (period + size > g.periods) continue;
        const keys = Array.from({ length: size }, (_, k) => `${day}:${period + k}`);
        if (keys.some((k) => div.has(k) || tch.has(k))) continue;
        keys.forEach((k) => (div.add(k), tch.add(k)));
        used.add(day);
        timetable.push({ teacher: c.teacher, division: c.division, subject: c.subject, day, period, size });
        return true;
      }
    }
    return false;
  };
  const fits = (c: (typeof chunks)[number], size: number) => place(c, size, false, false) || place(c, size, true, false) || (size === 2 && (place(c, 2, false, true) || place(c, 2, true, true)));
  for (const c of chunks) {
    if (fits(c, c.size)) continue;
    // Un bloque doble que no entra se parte en dos módulos sueltos.
    if (c.size === 2) for (let k = 0; k < 2; k++) fits(c, 1) || unscheduled++;
    else unscheduled++;
  }
  return { timetable, unscheduled };
};

/** Grilla de todos los niveles: por nivel, el mejor de varios intentos (se queda con el primero que ubica todo). */
const buildTimetable = (levels: LevelType[], divisions: PlannedDivision[], assignments: PlannedAssignment[]) => {
  const timetable: PlannedClass[] = [];
  let unscheduled = 0;
  for (const level of levels) {
    let best = scheduleLevel(level, divisions, assignments, 0);
    for (let seed = 1; seed < 12 && best.unscheduled > 0; seed++) {
      const next = scheduleLevel(level, divisions, assignments, seed);
      if (next.unscheduled < best.unscheduled) best = next;
    }
    timetable.push(...best.timetable);
    unscheduled += best.unscheduled;
  }
  return { timetable, unscheduled };
};

/** Qué cursos, materias y docentes tendría el colegio, y cuántas personas con acceso suma. */
export const planDemoSchool = (input?: Partial<SizedDemoConfig> | null): DemoPlan => {
  const config = normalizeDemoConfig(input);
  const levels = LEVEL_TYPES.filter((t) => config.levels[t]);
  if (!levels.length) throw badRequest('Elegí al menos un nivel.');
  const divisions: PlannedDivision[] = [];
  const subjects: PlannedSubject[] = [];
  const teachers: PlannedTeacher[] = [];
  const assignments: PlannedAssignment[] = [];
  const byLevel: DemoPlan['totals']['byLevel'] = [];

  for (const level of levels) {
    const { years, divisions: perYear } = config.levels[level]!;
    // Inicial: las últimas salas (una sola = Sala de 5).
    const yearList = level === 'INICIAL' ? [3, 4, 5].slice(3 - years) : Array.from({ length: years }, (_, i) => i + 1);
    const firstDivision = divisions.length;
    const firstSubject = subjects.length;
    const firstTeacher = teachers.length;
    for (const year of yearList) for (let s = 0; s < perYear; s++) divisions.push({ level, name: divisionName(level, year, s, perYear), gradeYear: year, section: perYear > 1 ? (level === 'SECUNDARIO' ? `${s + 1}ª` : SECTION_LETTERS[s]) : null });
    const levelDivisions = divisions.slice(firstDivision).map((d, i) => ({ ...d, index: firstDivision + i }));

    // Materias del nivel: en Secundario cambian según el año (ciclo básico y ciclo orientado).
    const basicUntil = years >= 6 ? 3 : 2;
    const namesFor = (year: number) => (level === 'SECUNDARIO' ? (year <= basicUntil ? SECUNDARIO_BASIC : SECUNDARIO_UPPER) : level === 'PRIMARIO' ? [...PRIMARIO_SUBJECTS.homeroom, ...PRIMARIO_SUBJECTS.special] : [...INICIAL_SUBJECTS.homeroom, ...INICIAL_SUBJECTS.special]);
    const subjectIndex = new Map<string, number>();
    const subjectOf = (name: string, year: number) => {
      const gradeYear = level === 'SECUNDARIO' ? year : null;
      const key = `${name}|${gradeYear}`;
      if (!subjectIndex.has(key)) (subjectIndex.set(key, subjects.length), subjects.push({ level, name, gradeYear }));
      return subjectIndex.get(key)!;
    };
    const homeroom = level === 'PRIMARIO' ? PRIMARIO_SUBJECTS.homeroom : level === 'INICIAL' ? INICIAL_SUBJECTS.homeroom : [];
    const hoursOf = (name: string, year: number) =>
      (level === 'SECUNDARIO' ? WEEKLY_HOURS[year <= basicUntil ? 'SECUNDARIO_BASIC' : 'SECUNDARIO_UPPER'] : WEEKLY_HOURS[level])[name] ?? 2;

    // Docente del curso (Inicial y Primario): una por sala o grado.
    for (const d of levelDivisions) {
      if (!homeroom.length) break;
      const teacher = teachers.length;
      teachers.push({ level, teaches: level === 'INICIAL' ? 'Maestra de sala' : 'Maestra de grado' });
      for (const name of homeroom) assignments.push({ division: d.index, subject: subjectOf(name, d.gradeYear), teacher, hours: hoursOf(name, d.gradeYear) });
    }
    // Docentes de materia: los que hagan falta para cubrir las horas de todos los cursos que la tienen.
    const specialNames = [...new Set(levelDivisions.flatMap((d) => namesFor(d.gradeYear)))].filter((n) => !homeroom.includes(n));
    for (const name of specialNames) {
      const having = levelDivisions.filter((d) => namesFor(d.gradeYear).includes(name));
      const total = having.reduce((sum, d) => sum + hoursOf(name, d.gradeYear), 0);
      const pool = Math.max(1, Math.ceil(total / TEACHER_CAPACITY[level]));
      const first = teachers.length;
      for (let i = 0; i < pool; i++) teachers.push({ level, teaches: name });
      // Cursos seguidos para cada docente (1º a 3º uno, 4º a 6º otro), como en un colegio real.
      having.forEach((d, i) => assignments.push({ division: d.index, subject: subjectOf(name, d.gradeYear), teacher: first + Math.floor((i * pool) / having.length), hours: hoursOf(name, d.gradeYear) }));
    }
    byLevel.push({ level, courses: levelDivisions.length, students: levelDivisions.length * config.studentsPerCourse, teachers: teachers.length - firstTeacher, subjects: new Set(subjects.slice(firstSubject).map((s) => s.name)).size });
  }

  const students = divisions.length * config.studentsPerCourse;
  if (students > DEMO_LIMITS.students) throw badRequest(`Son ${students} alumnos: el demo admite hasta ${DEMO_LIMITS.students}. Bajá los cursos por año o los alumnos por curso.`);
  const guardians = students * config.guardiansPerStudent;
  const studentAccounts = byLevel.find((l) => l.level === 'SECUNDARIO')?.students ?? 0;
  const people = STAFF.length + teachers.length + guardians + studentAccounts;
  const pricePerPerson = planPrice(DEFAULT_PLAN);
  const { timetable, unscheduled } = buildTimetable(levels, divisions, assignments);
  return {
    config,
    levels,
    divisions,
    subjects,
    teachers,
    assignments,
    timetable,
    unscheduled,
    totals: { byLevel, courses: divisions.length, students, guardians, teachers: teachers.length, staff: STAFF.length, studentAccounts, people, pricePerPerson, monthly: people * pricePerPerson },
  };
};

// ---------------- Armado ----------------

const YEAR = new Date().getFullYear();
const FIRST = ['Sofía', 'Mateo', 'Valentina', 'Santiago', 'Martina', 'Benjamín', 'Catalina', 'Joaquín', 'Emma', 'Thiago', 'Isabella', 'Lautaro', 'Mía', 'Felipe', 'Olivia', 'Bautista', 'Julieta', 'Tomás', 'Camila', 'Lucas', 'Renata', 'Franco', 'Delfina', 'Ignacio'];
const LAST = ['González', 'Rodríguez', 'Fernández', 'López', 'Martínez', 'García', 'Pérez', 'Sánchez', 'Romero', 'Díaz', 'Álvarez', 'Torres', 'Ruiz', 'Ramírez', 'Flores', 'Acosta', 'Benítez', 'Medina', 'Herrera', 'Aguirre', 'Giménez', 'Molina', 'Silva', 'Castro'];
const ADULT_F = ['Mariana', 'Lorena', 'Verónica', 'Carolina', 'Natalia', 'Paula', 'Gabriela', 'Romina', 'Florencia', 'Cecilia'];
const ADULT_M = ['Pablo', 'Javier', 'Gustavo', 'Martín', 'Sebastián', 'Hernán', 'Fernando', 'Leandro', 'Ariel', 'Marcelo'];
const pick = <T,>(arr: T[], i: number) => arr[i % arr.length];
const CHUNK = 2000;
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
/** Cuota mensual de ejemplo por nivel (solo para que "Cobrar a estudiantes" tenga números creíbles). */
const DEMO_FEES: Record<LevelType, number> = { INICIAL: 145000, PRIMARIO: 168000, SECUNDARIO: 189000 };

/** Inserta por tandas y devuelve las filas creadas, en el mismo orden. */
const bulk = async <T,>(model: { bulkCreate: (rows: never[], opts?: object) => Promise<T[]> }, rows: object[]): Promise<T[]> => {
  const out: T[] = [];
  for (let i = 0; i < rows.length; i += CHUNK) out.push(...(await model.bulkCreate(rows.slice(i, i + CHUNK) as never[])));
  return out;
};
/** Lo mismo para las tablas grandes cuyas filas no se vuelven a usar (notas, asistencia): no trae de vuelta lo insertado. */
const bulkQuiet = async (model: { bulkCreate: (rows: never[], opts?: object) => Promise<unknown> }, rows: object[]) => {
  for (let i = 0; i < rows.length; i += CHUNK) await model.bulkCreate(rows.slice(i, i + CHUNK) as never[], { returning: false, hooks: false });
};

export const createSizedDemoSchool = async (o: { name: string; slug: string; password: string; config?: Partial<SizedDemoConfig> | null }) => {
  const plan = planDemoSchool(o.config);
  const { config } = plan;
  const hash = await bcrypt.hash(o.password, 10);
  const school = await createSchool({ name: o.name, slug: o.slug, cue: null, levels: plan.levels, year: YEAR });
  await school.update({ isDemo: true });
  const domain = demoDomain(school.id);
  const tag = `d${school.id}`;
  // DNI de 9 dígitos: no existe en la Argentina, así que nunca coincide con una persona real.
  const dniStart = 900_000_000 + school.id * 10_000;
  const year = (await M.AcademicYear.findOne({ where: { schoolId: school.id } }))!;
  const lv = Object.fromEntries((await M.Level.findAll({ where: { schoolId: school.id } })).map((l) => [l.type, l])) as Partial<Record<LevelType, M.Level>>;
  const account = (firstName: string, lastName: string, local: string, extra: { email?: string; dni?: string | null } = {}) => ({
    firstName, lastName, email: extra.email ?? `${local}@${domain}`, dni: extra.dni ?? null, username: `${local}-${tag}`.slice(0, 40), password: hash,
    phone: null, biography: null, avatar: null, lastLogin: null,
  });
  const role = (userId: number, code: SchoolRole, levelId: number | null = null) => ({ userId, schoolId: school.id, role: code, levelId, title: null });

  // --- Conducción y docentes ---
  const staffUsers = await bulk<M.User>(M.User as never, STAFF.map(([f, l, alias]) => account(f, l, alias)));
  const byAlias = Object.fromEntries(STAFF.map(([, , alias], i) => [alias, staffUsers[i]])) as Record<string, M.User>;
  const teacherUsers = await bulk<M.User>(M.User as never, plan.teachers.map((_, i) => account(pick([...ADULT_F, ...ADULT_M], i * 3), pick(LAST, i * 5 + 3), `docente${i + 1}`)));
  await bulk(M.UserRole as never, [
    ...STAFF.map(([, , , code, level], i) => role(staffUsers[i].id, code, level ? lv[level]?.id ?? null : null)),
    ...teacherUsers.map((u) => role(u.id, RoleCode.DOCENTE)),
  ]);

  // --- Materias, cursos y quién da qué ---
  const subjects = await bulk<M.Subject>(M.Subject as never, plan.subjects.map((s) => ({ schoolId: school.id, levelId: lv[s.level]!.id, name: s.name, code: null, gradeYear: s.gradeYear })));
  const divisions = await bulk<M.Division>(M.Division as never, plan.divisions.map((d) => ({ schoolId: school.id, levelId: lv[d.level]!.id, academicYearId: year.id, name: d.name, gradeYear: d.gradeYear, section: d.section, shift: 'Mañana' })));
  await bulk(M.TeachingAssignment as never, plan.assignments.map((a) => ({ schoolId: school.id, divisionId: divisions[a.division].id, subjectId: subjects[a.subject].id, teacherId: teacherUsers[a.teacher].id })));
  // --- Horarios: el de cada nivel (entrada, módulo y recreos) y el legajo de cada persona con su semana ---
  for (const level of plan.levels) {
    const g = DEMO_GRIDS[level];
    await lv[level]!.update({ settings: { ...lv[level]!.settings, timetable: { start: g.start, moduleMinutes: g.moduleMinutes, breaks: g.breaks } } });
  }
  const startDate = `${YEAR}-03-01`;
  const position = (userId: number, p: { title: string; kind: 'CARGO' | 'HORAS_CATEDRA'; level: LevelType | null; schedule: object[]; weeklyHours: number; moduleMinutes?: number }) => ({
    schoolId: school.id, userId, title: p.title, kind: p.kind, situation: 'TITULAR', weeklyHours: p.weeklyHours, shift: 'Mañana', levelId: p.level ? lv[p.level]?.id ?? null : null,
    startDate, endDate: null, schedule: p.schedule, notes: null, moduleMinutes: p.moduleMinutes ?? 40, payMode: 'NONE', rate: 0, active: true,
  });
  const hoursBetween = (from: string, to: string) => (toMin(to) - toMin(from)) / 60;
  const STAFF_HOURS: Record<string, { title: string; days: number[]; from: string; to: string }> = {
    representante: { title: 'Representante Legal', days: [1, 3, 5], from: '09:00', to: '12:00' },
    directora: { title: 'Directora de Primario', days: DAYS, from: '07:45', to: '12:45' },
    vicedirectora: { title: 'Vicedirectora de Primario', days: DAYS, from: '08:00', to: '13:00' },
    rectora: { title: 'Rectora de Secundario', days: DAYS, from: '07:15', to: '13:00' },
    secretaria: { title: 'Secretaria', days: DAYS, from: '08:00', to: '14:00' },
    preceptora: { title: 'Preceptora de Secundario', days: DAYS, from: '07:15', to: '12:45' },
    administracion: { title: 'Administración', days: DAYS, from: '09:00', to: '15:00' },
  };
  const positions: object[] = STAFF.map(([, , alias, , level], i) => {
    const h = STAFF_HOURS[alias];
    return position(staffUsers[i].id, { title: h.title, kind: 'CARGO', level: level && lv[level] ? level : null, weeklyHours: h.days.length * hoursBetween(h.from, h.to), schedule: h.days.map((day) => ({ day, from: h.from, to: h.to })) });
  });
  const times = new Map(plan.levels.map((level) => [level, periodTimes(level)]));
  plan.teachers.forEach((t, i) => {
    const classes = plan.timetable.filter((c) => c.teacher === i).sort((a, b) => a.day - b.day || a.period - b.period);
    const g = DEMO_GRIDS[t.level];
    const homeroom = t.teaches.startsWith('Maestra');
    const slots = classes.map((c) => {
      const tt = times.get(t.level)!;
      return {
        day: c.day, from: tt[c.period].from, to: tt[c.period + c.size - 1].to,
        ...(homeroom ? {} : { modules: c.size }),
        subjectId: subjects[c.subject].id, divisionId: divisions[c.division].id,
        label: `${plan.subjects[c.subject].name} · ${plan.divisions[c.division].name}`,
      };
    });
    const modules = classes.reduce((sum, c) => sum + c.size, 0);
    const course = homeroom ? plan.divisions[plan.assignments.find((a) => a.teacher === i)!.division].name : null;
    positions.push(position(teacherUsers[i].id, {
      title: homeroom ? `${t.teaches} · ${course}` : `Docente de ${t.teaches}`,
      kind: homeroom ? 'CARGO' : 'HORAS_CATEDRA',
      level: t.level,
      schedule: slots,
      weeklyHours: homeroom ? Math.round((modules * g.moduleMinutes) / 30) / 2 : modules,
      moduleMinutes: g.moduleMinutes,
    }));
  });
  await bulk(M.StaffPosition as never, positions);

  /** Materias de cada curso con su docente, en el orden del plan (la primera es la de la docente del curso). */
  const taught = plan.divisions.map((_, d) => plan.assignments.filter((a) => a.division === d).map((a) => ({ subject: subjects[a.subject], teacher: teacherUsers[a.teacher] })));
  // Períodos de cada nivel con sus fechas (con ellas el boletín cuenta las inasistencias), más la nota de cada
  // cuatrimestre en Secundario y la nota final a cargo de la docente en Primario.
  const periods = await setupDemoGrading(school.id, year, lv);

  // --- Alumnos (los de Secundario, con cuenta propia que ingresa con su DNI) ---
  const seats = plan.divisions.flatMap((d, division) => Array.from({ length: config.studentsPerCourse }, (_, k) => ({ division, level: d.level, gradeYear: d.gradeYear, k })));
  const people = seats.map((seat, s) => {
    const age = seat.level === 'INICIAL' ? seat.gradeYear : seat.level === 'PRIMARIO' ? 5 + seat.gradeYear : 12 + seat.gradeYear;
    return { ...seat, s, firstName: pick(FIRST, s * 7 + seat.k), lastName: pick(LAST, s * 5 + seat.division), dni: String(dniStart + s), birthDate: `${YEAR - age}-${String((s % 12) + 1).padStart(2, '0')}-${String((s % 27) + 1).padStart(2, '0')}` };
  });
  const withAccount = people.filter((p) => p.level === 'SECUNDARIO');
  const studentAccounts = await bulk<M.User>(
    M.User as never,
    // 1 de cada 4 sin email (ingresa con DNI y no puede recuperar la contraseña): alimenta Alertas → Emails de estudiantes.
    withAccount.map((p, i) => account(p.firstName, p.lastName, `estudiante${i + 1}`, { dni: p.dni, ...(i % 4 === 2 ? { email: `${p.dni}@sin-email.local` } : {}) }))
  );
  const accountOf = new Map(withAccount.map((p, i) => [p.s, studentAccounts[i].id]));
  const students = await bulk<M.Student>(M.Student as never, people.map((p) => ({ schoolId: school.id, firstName: p.firstName, lastName: p.lastName, dni: p.dni, birthDate: p.birthDate, notes: null, photoUrl: null, userId: accountOf.get(p.s) ?? null })));
  await bulk(M.Enrollment as never, people.map((p) => ({ studentId: students[p.s].id, divisionId: divisions[p.division].id, academicYearId: year.id })));

  // --- Familias ---
  const guardianSeats = people.flatMap((p) => Array.from({ length: config.guardiansPerStudent }, (_, g) => ({ p, g })));
  const guardianUsers = await bulk<M.User>(M.User as never, guardianSeats.map(({ p, g }, i) => account(pick(g ? ADULT_M : ADULT_F, p.s + g * 3), p.lastName, `familia${i + 1}`)));
  await bulk(M.StudentGuardian as never, guardianSeats.map(({ p, g }, i) => ({ studentId: students[p.s].id, userId: guardianUsers[i].id, relationship: g ? 'Padre' : 'Madre', isPrimary: g === 0 })));
  await bulk(M.UserRole as never, [...guardianUsers.map((u) => role(u.id, RoleCode.TUTOR)), ...studentAccounts.map((u) => role(u.id, RoleCode.ESTUDIANTE))]);

  // --- Notas de todo el año (el boletín sale completo) y asistencia: los últimos 15 días hábiles, más algunos
  // días salteados de los meses anteriores para que cada período tenga sus inasistencias ---
  const grades: object[] = [];
  const attendance: object[] = [];
  const days: string[] = [];
  for (const d = new Date(); days.length < 15; d.setDate(d.getDate() - 1)) if (d.getDay() !== 0 && d.getDay() !== 6) days.push(d.toISOString().slice(0, 10));
  const earlierDays = demoEarlierSchoolDays(year, days[days.length - 1]);
  for (const p of people) {
    const level = lv[p.level]!;
    const settings = level.settings;
    const levelPeriods = periods.get(p.level) ?? [];
    for (const period of levelPeriods) {
      for (const { subject, teacher } of taught[p.division]) {
        grades.push({
          schoolId: school.id, studentId: students[p.s].id, subjectId: subject.id, divisionId: divisions[p.division].id, periodId: period.id,
          ...demoGrade({ periods: levelPeriods, period, studentId: students[p.s].id, subjectId: subject.id, subjectName: subject.name, firstName: p.firstName, scale: settings.conceptualScale }),
          updatedById: teacher.id,
        });
      }
    }
    days.forEach((date, n) => {
      // Un alumno por curso con varias faltas seguidas (dispara una alerta) y el resto con alguna falta o tarde suelta:
      // con cientos de alumnos, más que eso llenaría la pantalla de Alertas y no se vería como un colegio real.
      const absent = (p.k === 2 && n < 4) || (p.s * 3 + n) % 29 === 0;
      const late = !absent && (p.s * 5 + n) % 37 === 0;
      const status = absent ? 'AUSENTE' : late ? 'TARDE' : 'PRESENTE';
      attendance.push({
        schoolId: school.id, studentId: students[p.s].id, divisionId: divisions[p.division].id, date, status,
        value: status === 'PRESENTE' ? 0 : settings.attendanceWeights[status], justified: false, note: null, recordedById: taught[p.division][0].teacher.id,
      });
    });
    earlierDays.forEach((date, n) => {
      // Nunca dos faltas seguidas: no suman alertas nuevas. Una de cada tres queda justificada.
      const absent = (p.s * 3 + n * 5) % 13 === 0;
      const late = !absent && (p.s * 5 + n * 3) % 17 === 0;
      const status = absent ? 'AUSENTE' : late ? 'TARDE' : 'PRESENTE';
      attendance.push({
        schoolId: school.id, studentId: students[p.s].id, divisionId: divisions[p.division].id, date, status,
        value: status === 'PRESENTE' ? 0 : settings.attendanceWeights[status], justified: absent && (p.s + n) % 3 === 0, note: null, recordedById: taught[p.division][0].teacher.id,
      });
    });
  }
  await bulkQuiet(M.Grade as never, grades);
  await bulkQuiet(M.Attendance as never, attendance);

  // --- Aulas: material, tarea, TP y evaluación; boletín publicado hasta el último período que ya terminó ---
  const posts: object[] = [];
  plan.divisions.forEach((d, i) => {
    const t = taught[i];
    const post = (slot: number, kind: string, title: string, body: string, dueDate: string | null, pinned = false, links: object[] = []) =>
      posts.push({ schoolId: school.id, divisionId: divisions[i].id, subjectId: t[slot % t.length].subject.id, authorId: t[slot % t.length].teacher.id, kind, title, body, links, fileIds: [], dueDate, pinned });
    post(0, 'MATERIAL', `Bienvenidos a ${d.name}`, 'Acá vamos a compartir materiales, videos y tareas de la materia.', null, true, [{ url: 'https://www.educ.ar', title: 'Recursos de educ.ar' }]);
    post(t.length - 1, 'TAREA', 'Trabajo práctico Nº 1', 'Leer el capítulo 1 y responder las preguntas de la página 12.', inDays(7));
    if (d.level !== 'INICIAL') {
      post(1, 'TP', `TP integrador de ${t[1 % t.length].subject.name}`, 'Trabajo en grupos de hasta 4. Entregar impreso o subido al aula.', inDays(12));
      post(2, 'EVALUACION', `Evaluación de ${t[2 % t.length].subject.name}`, 'Entran los temas de la unidad 2. Repasen las actividades del aula.', inDays(19));
    }
  });
  await bulk(M.ClassroomPost as never, posts);
  await bulk(
    M.ReportCardPublication as never,
    plan.divisions.flatMap((d, i) => demoPublishedPeriods(periods.get(d.level) ?? []).map((period) => ({ schoolId: school.id, divisionId: divisions[i].id, periodId: period.id, publishedById: taught[i][0].teacher.id })))
  );
  // --- Boletín de cada nivel: diseño, criterios y valoraciones (un modelo distinto por nivel) ---
  const fullName = (alias: string) => `${byAlias[alias].firstName} ${byAlias[alias].lastName}`;
  await addDemoReportCards({
    schoolId: school.id, year, levels: lv, periods, subjects,
    students: people.map((p) => ({ id: students[p.s].id, divisionId: divisions[p.division].id, level: p.level, seat: p.k })),
    homeroomOf: new Map(plan.divisions.map((_, i) => [divisions[i].id, taught[i][0].teacher.id])),
    authorId: byAlias.secretaria.id,
    names: { director: fullName('directora'), rector: fullName('rectora'), preceptor: fullName('preceptora'), school: school.name },
    bulk: bulkQuiet as never,
  });

  // --- Convivencia de ejemplo (Secundario) ---
  if (withAccount.length) {
    const conduct = (i: number, data: { kind: M.ConductRecord['kind']; daysAgo: number; description: string; by: M.User; quantity?: number; measures?: string; visibleToFamily?: boolean; refId?: number; subject?: boolean }) => {
      const p = withAccount[i % withAccount.length];
      const visibleToFamily = data.visibleToFamily ?? true;
      return M.ConductRecord.create({
        schoolId: school.id, studentId: students[p.s].id, academicYearId: year.id, divisionId: divisions[p.division].id, occurredOn: inDays(-data.daysAgo), kind: data.kind,
        quantity: data.quantity ?? null, subjectId: data.subject ? taught[p.division][0].subject.id : null, description: data.description, measures: data.measures ?? null,
        visibleToFamily, refId: data.refId ?? null, notifiedAt: visibleToFamily ? new Date() : null, createdById: data.by.id,
      });
    };
    const { preceptora, rectora } = byAlias;
    const teacher = taught[withAccount[0].division][0].teacher;
    await conduct(0, { kind: 'OBSERVACION', daysAgo: 20, by: teacher, subject: true, description: 'Usó el celular durante la clase después de que se le pidiera guardarlo.', measures: 'Se conversó con el estudiante.' });
    await conduct(0, { kind: 'RECONOCIMIENTO', daysAgo: 6, by: rectora, description: 'Coordinó con sus compañeros la colecta solidaria del curso. ¡Felicitaciones!' });
    await conduct(0, { kind: 'LLAMADO_ATENCION', daysAgo: 3, by: preceptora, visibleToFamily: false, description: 'Registro interno: llegó tarde al aula tres veces esta semana sin justificativo.' });
    const amonestacion = await conduct(1, { kind: 'AMONESTACION', daysAgo: 14, by: preceptora, quantity: 3, description: 'Falta de respeto a un compañero durante el recreo.', measures: 'Reunión con la familia y acta de compromiso.' });
    await conduct(1, { kind: 'RECTIFICACION', daysAgo: 13, by: rectora, refId: amonestacion.id, quantity: 2, description: 'Se corrige la cantidad: corresponden 2 amonestaciones, no 3.' });
    await conduct(2, { kind: 'ACTA', daysAgo: 9, by: preceptora, description: 'Acuerdo de convivencia firmado con el estudiante y su familia.', measures: 'Seguimiento semanal de preceptoría.' });
  }

  // --- Cobros: cuenta ficticia y las dos últimas cuotas de cada nivel (ya vencidas, casi todas pagadas). La próxima
  // queda sin emitir a propósito: es la que sugiere "Emitir cuotas", para mostrarla en vivo.
  const admin = byAlias.administracion;
  await M.PaymentAccount.create({
    schoolId: school.id, holder: o.name.slice(0, 160), cuit: '30000000007', bank: 'Banco de demostración', cbu: '0000000000000000000000', alias: 'COLEGIO.DEMO.SENTRYX',
    instructions: 'Cuenta de demostración: no transfieras a estos datos.', updatedById: admin.id,
  });
  const now = new Date();
  const nextOffset = now.getDate() > 10 ? 1 : 0;
  const dueOf = (offset: number) => {
    const d = new Date(now.getFullYear(), now.getMonth() + offset, 10);
    return { date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-10`, concept: `Cuota de ${MONTHS[d.getMonth()]} ${d.getFullYear()}` };
  };
  const charges: object[] = [];
  for (const level of plan.levels) {
    const ids = people.filter((p) => p.level === level).map((p) => students[p.s].id);
    if (!ids.length) continue;
    for (const [older, due] of [[true, dueOf(nextOffset - 2)], [false, dueOf(nextOffset - 1)]] as const) {
      const batch = await M.FeeBatch.create({
        schoolId: school.id, concept: due.concept, kind: 'CUOTA', amount: DEMO_FEES[level], dueDate: due.date, audience: { type: 'LEVEL', ids: [lv[level]!.id] },
        charges: ids.length, cancelledAt: null, createdById: admin.id,
      });
      const dueTime = new Date(`${due.date}T12:00:00`).getTime();
      ids.forEach((studentId, i) => {
        const paid = older ? i % 23 !== 7 : i % 6 !== 3;
        charges.push({
          schoolId: school.id, studentId, batchId: batch.id, concept: due.concept, kind: 'CUOTA', amount: DEMO_FEES[level], dueDate: due.date,
          status: 'PENDING', paidAt: null, paidVia: null, proofId: null, note: null, createdById: admin.id,
          ...(paid ? { status: 'PAID', paidAt: new Date(Math.min(Date.now(), dueTime + ((i % 12) - 8) * 86_400_000)), paidVia: i % 9 === 4 ? 'CASH' : 'TRANSFER' } : {}),
        });
      });
    }
  }
  await bulkQuiet(M.FeeCharge as never, charges);

  await evaluateAlerts(school.id);
  await reconcileAccess(school.id);
  await addDemoContent(school.id, domain);
  return { school, plan };
};

/**
 * Un usuario de muestra por cada rol del colegio demo, para la planilla que se entrega al crearlo o al cambiar
 * la clave: conducción, un docente, una familia por nivel y un estudiante. Sale de la base, así sirve para
 * cualquier demo (también los armados con la versión anterior).
 */
export const demoRoleAccounts = async (schoolId: number) => {
  const like = `%@${demoDomain(schoolId)}`;
  const rows = (query: string) => M.sequelize.query(query, { replacements: { sid: schoolId, like }, type: QueryTypes.SELECT }) as Promise<Array<{ email: string; label?: string }>>;
  const staff = await rows(`SELECT u.email FROM "User" u JOIN "UserRole" m ON m."userId" = u.id AND m."schoolId" = :sid AND m.active WHERE u.email LIKE :like AND m.role NOT IN ('DOCENTE', 'TUTOR', 'ESTUDIANTE')`);
  const staffEmails = new Set(staff.map((r) => r.email));
  const out: Array<{ role: string; login: string; description: string }> = STAFF.filter(([, , alias]) => staffEmails.has(`${alias}@${demoDomain(schoolId)}`)).map(([, , alias, , , label, description]) => ({ role: label, login: `${alias}@${demoDomain(schoolId)}`, description }));

  const [teacher] = await rows(
    `SELECT u.email, d.name || ' · ' || s.name AS label FROM "TeachingAssignment" t JOIN "User" u ON u.id = t."teacherId" AND u.email LIKE :like
       JOIN "Division" d ON d.id = t."divisionId" JOIN "Level" l ON l.id = d."levelId" JOIN "Subject" s ON s.id = t."subjectId"
      WHERE t."schoolId" = :sid ORDER BY (l.type = 'PRIMARIO') DESC, (l.type = 'SECUNDARIO') DESC, d."gradeYear" DESC, u.id LIMIT 1`
  );
  if (teacher) out.push({ role: 'Docente', login: teacher.email, description: `Sus cursos: notas, aulas y mensajes (${teacher.label})` });
  const families = await rows(
    `SELECT DISTINCT ON (l.type) u.email, l.name || ' · ' || d.name AS label FROM "StudentGuardian" g JOIN "User" u ON u.id = g."userId" AND u.email LIKE :like
       JOIN "Student" st ON st.id = g."studentId" AND st."schoolId" = :sid AND st.active JOIN "Enrollment" e ON e."studentId" = st.id AND e.status = 'ACTIVE'
       JOIN "Division" d ON d.id = e."divisionId" JOIN "Level" l ON l.id = d."levelId"
      WHERE g.active ORDER BY l.type, d."gradeYear" DESC, u.id`
  );
  for (const f of families) out.push({ role: `Familia (${f.label!.split(' · ')[0]})`, login: f.email, description: `Con un hijo/a en ${f.label!.split(' · ')[1]}` });
  const [student] = await rows(
    `SELECT u.email, d.name AS label FROM "Student" st JOIN "User" u ON u.id = st."userId" AND u.email LIKE :like
       JOIN "Enrollment" e ON e."studentId" = st.id AND e.status = 'ACTIVE' JOIN "Division" d ON d.id = e."divisionId"
      WHERE st."schoolId" = :sid AND st.active ORDER BY d."gradeYear", u.id LIMIT 1`
  );
  if (student) out.push({ role: 'Estudiante (Secundario)', login: student.email, description: `Su curso (${student.label}): canales, aulas y mensajes con docentes` });
  return out;
};
