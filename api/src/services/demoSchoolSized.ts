/**
 * Colegio de demostración A MEDIDA (consola → Colegios → Colegio demo): se elige cuántos años y cuántos cursos
 * tiene cada nivel, cuántos alumnos por curso y cuántos familiares por alumno. Arma solo las materias de cada
 * año y los docentes que hacen falta (maestra de grado y especiales en Inicial y Primario; uno o más por materia
 * en Secundario), para que la Facturación del demo muestre cuánto pagaría ese colegio por mes.
 *
 * `planDemoSchool` es puro: calcula todo sin tocar la base (lo usa el formulario para mostrar los totales antes
 * de crear). `createSizedDemoSchool` lo ejecuta por lotes. Todos los datos son ficticios: emails
 * @d<id>.example.com y DNIs de 9 dígitos, que no existen.
 */
import bcrypt from 'bcrypt';
import { QueryTypes } from 'sequelize';
import * as M from '../models';
import { createSchool } from './schoolSetup';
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
export const DEMO_LIMITS = { years: { INICIAL: 3, PRIMARIO: 7, SECUNDARIO: 6 } as Record<LevelType, number>, divisions: 6, studentsPerCourse: 45, guardiansPerStudent: 2, students: 2500 };

/** Conducción y administración: siempre las mismas 7 cuentas. */
const STAFF: Array<[string, string, string, SchoolRole, LevelType | null, string, string]> = [
  ['Laura', 'Benítez', 'representante', 'REPRESENTANTE_LEGAL', null, 'Representante Legal', 'Todo el colegio, incluida la facturación'],
  ['Patricia', 'Suárez', 'directora', 'DIRECTOR', 'PRIMARIO', 'Dirección · Primario', 'Conducción de Primario'],
  ['Graciela', 'Molina', 'vicedirectora', 'VICEDIRECTOR', 'PRIMARIO', 'Vicedirección · Primario', 'Acompaña a la conducción de Primario'],
  ['Silvia', 'Castro', 'rectora', 'RECTOR', 'SECUNDARIO', 'Rectoría · Secundario', 'Conducción de Secundario'],
  ['Andrea', 'Ríos', 'secretaria', 'SECRETARIO', null, 'Secretaría', 'Altas, legajos y comunicados de toda la institución'],
  ['Carla', 'Ortiz', 'preceptora', 'PRECEPTOR', 'SECUNDARIO', 'Preceptoría · Secundario', 'Asistencia, alertas y canales de Secundario'],
  ['Diego', 'Navarro', 'administracion', 'ADMINISTRACION', null, 'Administración', 'Altas de familias y comunicados (no ve notas)'],
];

/** Materias de cada nivel. `homeroom` = las da la docente del curso; el resto, docentes de la materia. */
const INICIAL_SUBJECTS = { homeroom: ['Sala'], special: ['Música', 'Educación Física'] };
const PRIMARIO_SUBJECTS = { homeroom: ['Prácticas del Lenguaje', 'Matemática', 'Ciencias Naturales', 'Ciencias Sociales'], special: ['Inglés', 'Educación Física', 'Música', 'Plástica', 'Informática'] };
const SECUNDARIO_BASIC = ['Lengua y Literatura', 'Matemática', 'Inglés', 'Historia', 'Geografía', 'Biología', 'Educación Tecnológica', 'Educación Artística', 'Formación Ética y Ciudadana', 'Educación Física'];
const SECUNDARIO_UPPER = ['Lengua y Literatura', 'Matemática', 'Inglés', 'Historia', 'Geografía', 'Física', 'Química', 'Economía', 'Filosofía', 'Informática', 'Educación Física'];
/** Cursos que toma un mismo docente de materia antes de sumar otro. */
const COURSES_PER_TEACHER: Record<LevelType, number> = { INICIAL: 12, PRIMARIO: 12, SECUNDARIO: 6 };

const SECTION_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

interface PlannedSubject { level: LevelType; name: string; gradeYear: number | null }
interface PlannedDivision { level: LevelType; name: string; gradeYear: number; section: string | null }
interface PlannedTeacher { level: LevelType; teaches: string }
interface PlannedAssignment { division: number; subject: number; teacher: number }

export interface DemoPlan {
  config: SizedDemoConfig;
  levels: LevelType[];
  divisions: PlannedDivision[];
  subjects: PlannedSubject[];
  teachers: PlannedTeacher[];
  assignments: PlannedAssignment[];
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

    // Docente del curso (Inicial y Primario): una por sala o grado.
    for (const d of levelDivisions) {
      if (!homeroom.length) break;
      const teacher = teachers.length;
      teachers.push({ level, teaches: level === 'INICIAL' ? 'Maestra de sala' : 'Maestra de grado' });
      for (const name of homeroom) assignments.push({ division: d.index, subject: subjectOf(name, d.gradeYear), teacher });
    }
    // Docentes de materia: uno cada tantos cursos que la tienen.
    const specialNames = [...new Set(levelDivisions.flatMap((d) => namesFor(d.gradeYear)))].filter((n) => !homeroom.includes(n));
    for (const name of specialNames) {
      const having = levelDivisions.filter((d) => namesFor(d.gradeYear).includes(name));
      const pool = Math.ceil(having.length / COURSES_PER_TEACHER[level]);
      const first = teachers.length;
      for (let i = 0; i < pool; i++) teachers.push({ level, teaches: name });
      having.forEach((d, i) => assignments.push({ division: d.index, subject: subjectOf(name, d.gradeYear), teacher: first + (i % pool) }));
    }
    byLevel.push({ level, courses: levelDivisions.length, students: levelDivisions.length * config.studentsPerCourse, teachers: teachers.length - firstTeacher, subjects: new Set(subjects.slice(firstSubject).map((s) => s.name)).size });
  }

  const students = divisions.length * config.studentsPerCourse;
  if (students > DEMO_LIMITS.students) throw badRequest(`Son ${students} alumnos: el demo admite hasta ${DEMO_LIMITS.students}. Bajá los cursos por año o los alumnos por curso.`);
  const guardians = students * config.guardiansPerStudent;
  const studentAccounts = byLevel.find((l) => l.level === 'SECUNDARIO')?.students ?? 0;
  const people = STAFF.length + teachers.length + guardians + studentAccounts;
  const pricePerPerson = planPrice(DEFAULT_PLAN);
  return {
    config,
    levels,
    divisions,
    subjects,
    teachers,
    assignments,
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

/** Inserta por tandas y devuelve las filas creadas, en el mismo orden. */
const bulk = async <T,>(model: { bulkCreate: (rows: never[], opts?: object) => Promise<T[]> }, rows: object[]): Promise<T[]> => {
  const out: T[] = [];
  for (let i = 0; i < rows.length; i += CHUNK) out.push(...(await model.bulkCreate(rows.slice(i, i + CHUNK) as never[])));
  return out;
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
  /** Materias de cada curso con su docente, en el orden del plan (la primera es la de la docente del curso). */
  const taught = plan.divisions.map((_, d) => plan.assignments.filter((a) => a.division === d).map((a) => ({ subject: subjects[a.subject], teacher: teacherUsers[a.teacher] })));
  const periods = new Map<LevelType, M.GradingPeriod[]>();
  for (const level of plan.levels) periods.set(level, await M.GradingPeriod.findAll({ where: { levelId: lv[level]!.id, academicYearId: year.id }, order: [['order', 'ASC']] }));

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

  // --- Notas de los dos primeros períodos y asistencia de los últimos 15 días hábiles ---
  const grades: object[] = [];
  const attendance: object[] = [];
  const days: string[] = [];
  for (const d = new Date(); days.length < 15; d.setDate(d.getDate() - 1)) if (d.getDay() !== 0 && d.getDay() !== 6) days.push(d.toISOString().slice(0, 10));
  for (const p of people) {
    const level = lv[p.level]!;
    const settings = level.settings;
    for (const period of (periods.get(p.level) ?? []).slice(0, 2)) {
      for (const { subject, teacher } of taught[p.division]) {
        const seed = (p.s * 7 + subject.id * 3 + period.order) % 10;
        grades.push({
          schoolId: school.id, studentId: students[p.s].id, subjectId: subject.id, divisionId: divisions[p.division].id, periodId: period.id,
          numericValue: period.kind === 'NUMERIC' ? Math.max(3, Math.min(10, 4 + seed)) : null,
          conceptualValue: period.kind === 'CONCEPTUAL' ? settings.conceptualScale[seed % settings.conceptualScale.length] : null,
          narrative: period.kind === 'NARRATIVE' ? `${p.firstName} participa con entusiasmo de las propuestas y avanza en su autonomía.` : null,
          observation: null, updatedById: teacher.id,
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
  }
  await bulk(M.Grade as never, grades);
  await bulk(M.Attendance as never, attendance);

  // --- Aulas: material, tarea, TP y evaluación; boletín del primer período publicado ---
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
  await bulk(M.ReportCardPublication as never, plan.divisions.map((d, i) => ({ schoolId: school.id, divisionId: divisions[i].id, periodId: periods.get(d.level)![0].id, publishedById: taught[i][0].teacher.id })).filter((r) => r.periodId));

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
