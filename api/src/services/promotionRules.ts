/**
 * CIERRE DE AÑO POR MATERIA: cómo terminó cada estudiante cada materia (nota final + POE de diciembre y febrero),
 * con qué nota aprueba (la de los repitentes puede ser más baja en lo que ya habían aprobado) y si, con la regla
 * del nivel, pasa de año o repite. Solo lee: no guarda nada.
 */
import { Op } from 'sequelize';
import { AcademicYear, Division, Enrollment, Grade, GradingPeriod, Level, PendingSubject, PoeEntry, PoeSheet, Subject, TeachingAssignment } from '../models';
import type { LevelSettings, PromotionRule } from '../constants/school';
import type { SubjectClosing } from '../constants/promotion';
import { POE_LEVEL_TYPES } from '../constants/poe';
import { finalGradeOf, finalSourcesOf } from './grades';

export interface SubjectResult {
  subjectId: number;
  name: string;
  weeklyHours: number | null;
  closing: SubjectClosing;
  /** La nota que definió el cierre (final o la del POE). */
  grade: number | string | null;
  /** Nota con la que aprobaba esta materia este estudiante. */
  passingGrade: number;
  /** Repite y ya la había aprobado: aprueba con la nota reducida. */
  lowered: boolean;
}

const normalize = (name: string) => name.trim().toLowerCase();
const isFailed = (r: SubjectResult) => r.closing === 'FAILED' || r.closing === 'FAILED_POE';
const toHours = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v));

/** La regla del nivel, si está configurada. */
export const promotionRuleOf = (settings: LevelSettings): PromotionRule | null =>
  settings.promotion && settings.promotion.maxPending !== null && settings.promotion.maxPending !== undefined ? settings.promotion : null;

/** Nota reducida para repitentes, si el nivel la usa (tiene que ser menor que la de aprobación). */
export const repeaterGradeOf = (settings: LevelSettings): number | null =>
  typeof settings.repeaterPassingGrade === 'number' && settings.repeaterPassingGrade < settings.passingGrade ? settings.repeaterPassingGrade : null;

/** Materias que un repitente ya había aprobado: por id y por nombre (por si la materia se volvió a crear). */
export type PriorApprovals = Map<number, { ids: Set<number>; names: Set<string> }>;

export const hasLoweredGrade = (prior: PriorApprovals, studentId: number, subjectId: number, subjectName: string) => {
  const mine = prior.get(studentId);
  return !!mine && (mine.ids.has(subjectId) || mine.names.has(normalize(subjectName)));
};

/**
 * Quiénes del curso repiten (el ciclo anterior cursaron el mismo año del mismo nivel) y qué materias habían aprobado.
 * Si el nivel no usa nota reducida, no consulta nada.
 */
export const priorApprovalsFor = async (division: Division & { Level?: Level }, studentIds: number[], depth = 2): Promise<PriorApprovals> => {
  const out: PriorApprovals = new Map();
  const settings = division.Level?.settings;
  if (!settings || repeaterGradeOf(settings) === null || !studentIds.length || depth <= 0) return out;

  const years = new Map((await AcademicYear.findAll({ where: { schoolId: division.schoolId }, attributes: ['id', 'year'], raw: true })).map((y) => [y.id, y.year]));
  const currentYear = years.get(division.academicYearId as number);
  if (currentYear === undefined) return out;
  const previous = await Enrollment.findAll({
    where: { studentId: studentIds, academicYearId: { [Op.ne]: division.academicYearId } },
    include: [{ model: Division, attributes: ['id', 'levelId', 'gradeYear'], required: true }],
  });
  // De cada estudiante, su inscripción del ciclo anterior más cercano.
  const last = new Map<number, Enrollment>();
  for (const e of previous) {
    const year = years.get(e.academicYearId as number);
    if (year === undefined || year >= currentYear) continue;
    const seen = last.get(e.studentId as number);
    if (!seen || (years.get(seen.academicYearId as number) ?? 0) < year) last.set(e.studentId as number, e);
  }
  const byPreviousDivision = new Map<number, number[]>();
  for (const [studentId, e] of last) {
    if (e.Division!.levelId !== division.levelId || e.Division!.gradeYear !== division.gradeYear) continue;
    byPreviousDivision.set(e.Division!.id, [...(byPreviousDivision.get(e.Division!.id) ?? []), studentId]);
  }
  for (const [previousDivisionId, ids] of byPreviousDivision) {
    const closing = await closingForDivision(previousDivisionId, ids, depth - 1);
    for (const id of ids) {
      const approved = (closing.get(id) ?? []).filter((r) => r.closing === 'APPROVED' || r.closing === 'APPROVED_POE');
      // Aunque no haya aprobado nada, queda registrado como repitente.
      out.set(id, { ids: new Set(approved.map((r) => r.subjectId)), names: new Set(approved.map((r) => normalize(r.name))) });
    }
  }
  return out;
};

/** Cómo cerró cada materia cada estudiante de un curso (del ciclo que sea). */
export const closingForDivision = async (divisionId: number, studentIds: number[], depth = 2): Promise<Map<number, SubjectResult[]>> => {
  const out = new Map<number, SubjectResult[]>();
  const division = (await Division.findByPk(divisionId, { include: [{ model: Level }] })) as (Division & { Level?: Level }) | null;
  if (!division?.Level || !studentIds.length) return out;
  const settings = division.Level.settings;

  const [periods, assignments, grades, sheets, prior] = await Promise.all([
    GradingPeriod.findAll({ where: { levelId: division.levelId, academicYearId: division.academicYearId }, attributes: ['id', 'kind', 'summaryOf', 'isFinal'] }),
    TeachingAssignment.findAll({ where: { divisionId }, attributes: ['subjectId'], raw: true }),
    Grade.findAll({ where: { divisionId, studentId: studentIds }, attributes: ['studentId', 'subjectId', 'periodId', 'numericValue', 'conceptualValue'] }),
    PoeSheet.findAll({ where: { divisionId }, attributes: ['id', 'subjectId'] }),
    priorApprovalsFor(division, studentIds, depth),
  ]);
  const entries = sheets.length ? await PoeEntry.findAll({ where: { sheetId: sheets.map((s) => s.id), studentId: studentIds }, attributes: ['sheetId', 'studentId', 'blocks'] }) : [];
  const subjectIds = [...new Set([...assignments.map((a) => a.subjectId as number), ...grades.map((g) => g.subjectId as number), ...sheets.map((s) => s.subjectId as number)])];
  const subjects = subjectIds.length ? await Subject.findAll({ where: { id: subjectIds }, attributes: ['id', 'name', 'weeklyHours'], order: [['name', 'ASC']] }) : [];

  const sources = finalSourcesOf(periods);
  const sheetSubject = new Map(sheets.map((s) => [s.id, s.subjectId as number]));
  const lowest = settings.conceptualScale[settings.conceptualScale.length - 1];
  const reduced = repeaterGradeOf(settings);

  for (const studentId of studentIds) {
    const results: SubjectResult[] = [];
    for (const subject of subjects) {
      const lowered = reduced !== null && hasLoweredGrade(prior, studentId, subject.id, subject.name);
      const passingGrade = lowered ? reduced! : settings.passingGrade;
      const base = { subjectId: subject.id, name: subject.name, weeklyHours: toHours(subject.weeklyHours), passingGrade, lowered };
      const entry = entries.find((e) => e.studentId === studentId && sheetSubject.get(e.sheetId as number) === subject.id);
      if (entry) {
        // Si fue al POE, lo que vale es cómo le fue ahí.
        const marks = Object.values(entry.blocks).map((b) => b?.grade).filter((g) => g !== null && g !== undefined);
        const numeric = marks.filter((g): g is number => typeof g === 'number');
        const best = numeric.length ? Math.max(...numeric) : null;
        const approved = best !== null && best >= passingGrade;
        results.push({ ...base, closing: approved ? 'APPROVED_POE' : 'FAILED_POE', grade: best ?? (marks.length ? String(marks[marks.length - 1]) : null) });
        continue;
      }
      const byPeriod: Record<number, { numericValue: number | null; conceptualValue: string | null }> = {};
      for (const g of grades) if (g.studentId === studentId && g.subjectId === subject.id) byPeriod[g.periodId as number] = { numericValue: g.numericValue, conceptualValue: g.conceptualValue };
      const final = finalGradeOf(byPeriod, sources);
      const closing: SubjectClosing = final === null ? 'MISSING' : typeof final === 'number' ? (final >= passingGrade ? 'APPROVED' : 'FAILED') : final === lowest ? 'FAILED' : 'APPROVED';
      results.push({ ...base, closing, grade: final });
    }
    out.set(studentId, results);
  }
  return out;
};

export interface CarriedSubject {
  id: number;
  subjectId: number;
  name: string;
  weeklyHours: number | null;
}

/** Materias pendientes de años anteriores que todavía no aprobó (las "previas"): también cuentan para la regla. */
export const carriedPendingFor = async (schoolId: number, studentIds: number[]): Promise<Map<number, CarriedSubject[]>> => {
  const out = new Map<number, CarriedSubject[]>();
  if (!studentIds.length) return out;
  const rows = await PendingSubject.findAll({ where: { schoolId, studentId: studentIds, status: 'PENDING' }, include: [{ model: Subject, attributes: ['weeklyHours'] }] });
  for (const row of rows) {
    const hours = toHours((row as PendingSubject & { Subject?: Subject }).Subject?.weeklyHours);
    out.set(row.studentId as number, [...(out.get(row.studentId as number) ?? []), { id: row.id, subjectId: row.subjectId as number, name: row.subjectName, weeklyHours: hours }]);
  }
  return out;
};

export interface RuleVerdict {
  /** Cuántas adeuda en total (las de este año más las pendientes de años anteriores). */
  pending: number;
  /** De esas, cuántas son de mucha carga horaria (solo si la regla la mira). */
  heavy: number;
  repeats: boolean;
  reason: string;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Aplica la regla del nivel a lo que adeuda un estudiante. Sin regla, solo cuenta: nunca sugiere repetir. */
export const ruleVerdict = (rule: PromotionRule | null, results: SubjectResult[], carried: CarriedSubject[]): RuleVerdict => {
  const owed = [...results.filter(isFailed).map((r) => r.weeklyHours), ...carried.map((c) => c.weeklyHours)];
  const usesHours = !!rule && typeof rule.heavyHours === 'number' && rule.heavyHours > 0 && typeof rule.maxHeavyPending === 'number';
  const heavy = usesHours ? owed.filter((h) => h !== null && h >= rule!.heavyHours!).length : 0;
  const overTotal = !!rule && rule.maxPending !== null && owed.length > rule.maxPending;
  const overHeavy = usesHours && heavy > rule!.maxHeavyPending!;
  const reason = overTotal
    ? `Adeuda ${plural(owed.length, 'materia', 'materias')}: el tope para pasar es ${rule!.maxPending}.`
    : overHeavy
      ? `Adeuda ${plural(heavy, 'materia', 'materias')} de ${rule!.heavyHours} horas semanales o más: el tope es ${rule!.maxHeavyPending}.`
      : owed.length
        ? `${rule ? 'Pasa adeudando' : 'Adeuda'} ${plural(owed.length, 'materia', 'materias')}.`
        : 'No adeuda materias.';
  return { pending: owed.length, heavy, repeats: overTotal || overHeavy, reason };
};

/** Niveles donde se sigue materia por materia quién adeuda qué: los que tienen POE o una regla de promoción. */
export const tracksSubjects = (level: { type: string; settings: LevelSettings }) => (POE_LEVEL_TYPES as string[]).includes(level.type) || !!promotionRuleOf(level.settings);

/** Texto de la regla para mostrar a quien decide. */
export const describeRule = (rule: PromotionRule) => {
  const parts = [`Pasa de año con hasta ${plural(rule.maxPending ?? 0, 'materia sin aprobar', 'materias sin aprobar')}`];
  if (typeof rule.heavyHours === 'number' && rule.heavyHours > 0 && typeof rule.maxHeavyPending === 'number')
    parts.push(`de las cuales hasta ${rule.maxHeavyPending} de ${rule.heavyHours} horas semanales o más`);
  return `${parts.join(', ')}.`;
};

export { isFailed };
