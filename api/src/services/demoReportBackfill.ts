/**
 * Pone al día los colegios demo creados antes de que existieran los boletines de ejemplo: les deja el mismo
 * esquema de evaluación, notas de todo el año, inasistencias, diseño por nivel, criterios y valoraciones que
 * trae hoy un colegio demo recién creado.
 *
 * Solo toca colegios marcados como demo (datos ficticios) y que todavía no tienen ningún diseño de boletín.
 * Corre al iniciar la API, en segundo plano: si falla, queda registrado y se reintenta en el próximo inicio.
 */
import { QueryTypes } from 'sequelize';
import * as M from '../models';
import { isRegularPeriod } from '../models/school/academics';
import type { LevelType } from '../constants/school';
import { demoDomain } from '../lib/emails';
import { addDemoReportCards, demoEarlierSchoolDays, demoGrade, demoPublishedPeriods, setupDemoGrading } from './demoReportCards';

const CHUNK = 1000;
const bulkQuiet = async (model: { bulkCreate: (rows: never[], opts?: object) => Promise<unknown> }, rows: object[]) => {
  for (let i = 0; i < rows.length; i += CHUNK) await model.bulkCreate(rows.slice(i, i + CHUNK) as never[], { returning: false, hooks: false });
};

/** Borra lo que el armado vuelve a generar: así se puede repetir sobre un colegio que quedó a medias. */
const clearReportCards = async (schoolId: number, academicYearId: number) => {
  const periods = await M.GradingPeriod.findAll({ where: { schoolId, academicYearId } });
  const periodIds = periods.map((p) => p.id);
  await M.IndicatorGrade.destroy({ where: { schoolId } });
  await M.ReportIndicator.destroy({ where: { schoolId } });
  await M.StudentReportData.destroy({ where: { schoolId, academicYearId } });
  await M.ReportCardTemplate.destroy({ where: { schoolId } });
  if (!periodIds.length) return;
  await M.ReportCardPublication.destroy({ where: { periodId: periodIds } });
  await M.Grade.destroy({ where: { periodId: periodIds } });
  const closing = periods.filter((p) => !isRegularPeriod(p)).map((p) => p.id);
  if (closing.length) await M.GradingPeriod.destroy({ where: { id: closing } });
};

export const upgradeDemoSchool = async (school: M.School) => {
  const schoolId = school.id;
  const year = (await M.AcademicYear.findOne({ where: { schoolId, isCurrent: true } })) ?? (await M.AcademicYear.findOne({ where: { schoolId }, order: [['year', 'DESC']] }));
  if (!year) return false;
  const levels = await M.Level.findAll({ where: { schoolId } });
  const lv = Object.fromEntries(levels.map((l) => [l.type, l])) as Partial<Record<LevelType, M.Level>>;
  const levelOf = new Map(levels.map((l) => [l.id, l]));
  const divisions = await M.Division.findAll({ where: { schoolId, academicYearId: year.id }, order: [['id', 'ASC']] });
  if (!divisions.length) return false;
  const divisionIds = divisions.map((d) => d.id);
  const [subjects, assignments, enrollments] = await Promise.all([
    M.Subject.findAll({ where: { schoolId } }),
    M.TeachingAssignment.findAll({ where: { divisionId: divisionIds }, order: [['id', 'ASC']] }),
    M.Enrollment.findAll({
      where: { divisionId: divisionIds, academicYearId: year.id, status: 'ACTIVE' },
      include: [{ model: M.Student, attributes: ['id', 'firstName'], where: { active: true } }],
      order: [['studentId', 'ASC']],
    }),
  ]);
  const subjectById = new Map(subjects.map((s) => [s.id, s]));
  /** Materias de cada curso con su docente; la primera asignación es la de la docente del curso. */
  const taught = new Map<number, Array<{ subject: M.Subject; teacherId: number }>>();
  for (const a of assignments) {
    const subject = subjectById.get(a.subjectId as number);
    if (!subject) continue;
    const list = taught.get(a.divisionId as number) ?? [];
    list.push({ subject, teacherId: a.teacherId as number });
    taught.set(a.divisionId as number, list);
  }
  const staff = async (alias: string) => M.User.findOne({ where: { email: `${alias}@${demoDomain(schoolId)}` }, attributes: ['id', 'firstName', 'lastName'] });
  const [secretaria, directora, rectora, preceptora] = await Promise.all(['secretaria', 'directora', 'rectora', 'preceptora'].map(staff));
  const authorId = secretaria?.id ?? directora?.id ?? rectora?.id ?? assignments[0]?.teacherId;
  if (!authorId) return false;
  const fullName = (u: M.User | null) => (u ? `${u.firstName} ${u.lastName}` : undefined);

  await clearReportCards(schoolId, year.id);
  const periods = await setupDemoGrading(schoolId, year, lv);

  // Alumnos en el orden en que se crearon, con su lugar dentro del curso.
  const seatOf = new Map<number, number>();
  const people = enrollments
    .filter((e) => e.Student && taught.has(e.divisionId as number))
    .map((e, s) => {
      const divisionId = e.divisionId as number;
      const k = seatOf.get(divisionId) ?? 0;
      seatOf.set(divisionId, k + 1);
      const level = levelOf.get(divisions.find((d) => d.id === divisionId)!.levelId as number)!;
      return { s, k, divisionId, level, studentId: e.Student!.id, firstName: e.Student!.firstName };
    });

  // Notas de todo el año.
  const grades: object[] = [];
  for (const p of people) {
    const levelPeriods = periods.get(p.level.type) ?? [];
    for (const period of levelPeriods) {
      for (const { subject, teacherId } of taught.get(p.divisionId)!) {
        grades.push({
          schoolId, studentId: p.studentId, subjectId: subject.id, divisionId: p.divisionId, periodId: period.id,
          ...demoGrade({ periods: levelPeriods, period, studentId: p.studentId, subjectId: subject.id, subjectName: subject.name, firstName: p.firstName, scale: p.level.settings.conceptualScale }),
          updatedById: teacherId,
        });
      }
    }
  }
  await bulkQuiet(M.Grade as never, grades);

  // Inasistencias de los meses anteriores a lo que ya tenía cargado (para que cada período muestre las suyas).
  const [first] = (await M.sequelize.query(`SELECT MIN(date)::text AS date FROM "Attendance" WHERE "schoolId" = :schoolId`, { replacements: { schoolId }, type: QueryTypes.SELECT })) as Array<{ date: string | null }>;
  const earlierDays = demoEarlierSchoolDays(year, first?.date ?? new Date().toISOString().slice(0, 10));
  const attendance: object[] = [];
  for (const p of people) {
    const weights = p.level.settings.attendanceWeights;
    const recordedById = taught.get(p.divisionId)![0].teacherId;
    earlierDays.forEach((date, n) => {
      const absent = (p.s * 3 + n * 5) % 13 === 0;
      const late = !absent && (p.s * 5 + n * 3) % 17 === 0;
      const status = absent ? 'AUSENTE' : late ? 'TARDE' : 'PRESENTE';
      attendance.push({ schoolId, studentId: p.studentId, divisionId: p.divisionId, date, status, value: status === 'PRESENTE' ? 0 : weights[status], justified: absent && (p.s + n) % 3 === 0, note: null, recordedById });
    });
  }
  await bulkQuiet(M.Attendance as never, attendance);

  // Boletines publicados hasta el último período que ya terminó.
  await bulkQuiet(
    M.ReportCardPublication as never,
    divisions
      .filter((d) => taught.has(d.id))
      .flatMap((d) => demoPublishedPeriods(periods.get(levelOf.get(d.levelId as number)!.type) ?? []).map((period) => ({ schoolId, divisionId: d.id, periodId: period.id, publishedById: taught.get(d.id)![0].teacherId, publishedAt: new Date() })))
  );

  await addDemoReportCards({
    schoolId, year, levels: lv, periods, subjects,
    students: people.map((p) => ({ id: p.studentId, divisionId: p.divisionId, level: p.level.type, seat: p.k })),
    homeroomOf: new Map([...taught.entries()].map(([divisionId, list]) => [divisionId, list[0].teacherId])),
    authorId,
    names: { director: fullName(directora), rector: fullName(rectora), preceptor: fullName(preceptora), school: school.name },
    bulk: bulkQuiet as never,
  });
  return true;
};

/** Colegios demo que todavía no tienen boletín armado. */
export const upgradeDemoSchools = async () => {
  const pending = (await M.sequelize.query(
    `SELECT s.id FROM "School" s WHERE s."isDemo" AND NOT EXISTS (SELECT 1 FROM "ReportCardTemplate" t WHERE t."schoolId" = s.id) ORDER BY s.id`,
    { type: QueryTypes.SELECT }
  )) as Array<{ id: number }>;
  if (!pending.length) return { pending: 0, done: 0 };
  let done = 0;
  // Un candado de la base mientras dura: si hay dos procesos de la API, lo hace uno solo.
  await M.sequelize.transaction(async (transaction) => {
    const [lock] = (await M.sequelize.query(`SELECT pg_try_advisory_xact_lock(20261204) AS ok`, { type: QueryTypes.SELECT, transaction })) as Array<{ ok: boolean }>;
    if (!lock?.ok) return;
    for (const { id } of pending) {
      const school = await M.School.findByPk(id);
      if (!school?.isDemo || (await M.ReportCardTemplate.count({ where: { schoolId: id } }))) continue;
      try {
        if (await upgradeDemoSchool(school)) done++;
      } catch (err) {
        console.error(`[demo] no se pudo armar el boletín del colegio demo ${id}`, err);
        // Sin diseño guardado, el próximo inicio lo vuelve a intentar desde cero.
        await M.ReportCardTemplate.destroy({ where: { schoolId: id } }).catch(() => {});
      }
    }
  });
  console.log(`[demo] boletines de ejemplo armados en ${done} de ${pending.length} colegios demo`);
  return { pending: pending.length, done };
};
