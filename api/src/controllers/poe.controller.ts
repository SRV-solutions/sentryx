/** Controlador del POE (Período de Orientación y Evaluación): la lógica de cada ruta de routes/poe.routes.ts. */
import { z } from 'zod';
import { Op } from 'sequelize';
import { AcademicYear, Division, Enrollment, Grade, GradingPeriod, Level, PoeEntry, PoeSheet, School, Student, Subject, TeachingAssignment, User, sequelize } from '../models';
import { asyncHandler, badRequest, forbidden, notFound } from '../lib/http';
import { todayLocal } from '../lib/cycles';
import { audit } from '../services/audit';
import { resolveLogo } from '../services/branding';
import { isAtRisk } from '../services/grades';
import { canPrintCards, isApproved, isBlank, normalizeBlock, normalizeClasses, poeAccess } from '../services/poe';
import { hasLoweredGrade, priorApprovalsFor, repeaterGradeOf } from '../services/promotionRules';
import { POE_INSTANCES, POE_LEVEL_TYPES } from '../constants/poe';
import { coursesQuery, poeSheetQuery, savePoeBody } from '../validators/poe.validator';

/** Curso del colegio en un nivel que tiene POE, con su nivel y su ciclo. */
const findDivision = async (id: number, schoolId: number) => {
  const division = await Division.findOne({ where: { id, schoolId }, include: [Level] });
  if (!division) throw notFound();
  if (!POE_LEVEL_TYPES.includes(division.Level!.type)) throw badRequest('El POE es de Secundario: este curso es de otro nivel.');
  return division;
};

/**
 * Lista del curso. El número es el orden alfabético (el "Nº de parte"). Incluye a quienes ya terminaron el ciclo:
 * en febrero pueden estar promovidos o egresados y todavía rendir.
 */
const studentsOf = async (divisionId: number) => {
  const enrollments = await Enrollment.findAll({
    where: { divisionId, status: { [Op.ne]: 'WITHDRAWN' } },
    include: [{ model: Student, attributes: ['id', 'firstName', 'lastName'], required: true }],
    order: [[Student, 'lastName', 'ASC'], [Student, 'firstName', 'ASC']],
  });
  return enrollments.map((e, i) => ({ id: e.Student!.id, firstName: e.Student!.firstName, lastName: e.Student!.lastName, number: i + 1 }));
};

/** Cursos y materias con POE, del ciclo elegido. El docente ve lo que dicta; la conducción y la preceptoría, su alcance. */
// GET /poe/courses
export const listPoeCourses = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const { yearId } = req.query as unknown as z.infer<typeof coursesQuery>;
  const years = await AcademicYear.findAll({ where: { schoolId: session.schoolId }, attributes: ['id', 'year'], order: [['year', 'DESC']] });
  // De enero a marzo se está tomando el POE del ciclo anterior, aunque el nuevo ya esté abierto.
  const [year, month] = todayLocal().split('-').map(Number);
  const inCourse = month <= 3 ? year - 1 : year;
  const selected = yearId ? years.find((y) => y.id === yearId) : (years.find((y) => y.year === inCourse) ?? years.find((y) => y.id === session.academicYearId));
  if (yearId && !selected) throw notFound('Ese ciclo lectivo no existe.');
  if (!selected) return res.json({ years: [], yearId: null, courses: [] });

  const assignments = await TeachingAssignment.findAll({
    where: { schoolId: session.schoolId },
    include: [
      { model: Division, where: { academicYearId: selected.id }, include: [{ model: Level, where: { type: POE_LEVEL_TYPES }, attributes: ['id', 'name', 'settings'] }], required: true },
      { model: Subject, attributes: ['id', 'name'] },
    ],
    order: [[Division, 'name', 'ASC'], [Subject, 'name', 'ASC']],
  });
  // El selector de nivel también filtra acá.
  const visible = assignments.filter((a) => !session.activeLevelId || a.Division!.levelId === session.activeLevelId);
  const divisions = new Map(visible.map((a) => [a.divisionId as number, a.Division!]));
  const sheets = await PoeSheet.findAll({ where: { divisionId: [...divisions.keys()] } });
  const entries = await PoeEntry.findAll({ where: { sheetId: sheets.map((s) => s.id) }, attributes: ['sheetId', 'studentId', 'blocks'] });
  // Quien repite aprueba con otra nota lo que ya había aprobado (solo si el nivel lo configuró: si no, no consulta nada).
  const prior = new Map<number, Awaited<ReturnType<typeof priorApprovalsFor>>>();
  for (const division of divisions.values()) {
    const sheetIds = new Set(sheets.filter((s) => s.divisionId === division.id).map((s) => s.id));
    const ids = [...new Set(entries.filter((e) => sheetIds.has(e.sheetId as number)).map((e) => e.studentId as number))];
    if (ids.length && repeaterGradeOf(division.Level!.settings) !== null) prior.set(division.id, await priorApprovalsFor(division, ids));
  }

  const courses = [...divisions.values()].map((division) => {
    const canPrint = canPrintCards(session, division);
    const mine = visible.filter((a) => a.divisionId === division.id && (canPrint || a.teacherId === session.userId));
    const subjects = new Map(mine.map((a) => [a.subjectId as number, a.Subject!.name]));
    return {
      division: { id: division.id, name: division.name },
      level: division.Level!.name,
      canPrint,
      subjects: [...subjects].map(([id, name]) => {
        const sheet = sheets.find((s) => s.divisionId === division.id && s.subjectId === id);
        const own = entries.filter((e) => e.sheetId === sheet?.id);
        const { settings } = division.Level!;
        const passingOf = (studentId: number) => (prior.get(division.id) && hasLoweredGrade(prior.get(division.id)!, studentId, id, name) ? repeaterGradeOf(settings)! : settings.passingGrade);
        return { id, name, students: own.length, approved: own.filter((e) => isApproved(e.blocks, passingOf(e.studentId as number))).length };
      }),
    };
  });
  res.json({ years: years.map((y) => ({ id: y.id, year: y.year })), yearId: selected.id, courses: courses.filter((c) => c.subjects.length) });
});

/** Planilla de una materia en un curso, con las dos instancias. */
// GET /poe/sheet
export const getPoeSheet = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const { divisionId, subjectId } = req.query as unknown as z.infer<typeof poeSheetQuery>;
  const division = await findDivision(divisionId, session.schoolId);
  const { canRead, canWrite } = await poeAccess(session, division, subjectId);
  if (!canRead) throw forbidden('No dictás esta materia en este curso.');
  const subject = await Subject.findOne({ where: { id: subjectId, schoolId: session.schoolId }, attributes: ['id', 'name'] });
  if (!subject) throw notFound();

  const [students, sheet, periods, grades, assignments, year, school] = await Promise.all([
    studentsOf(divisionId),
    PoeSheet.findOne({ where: { divisionId, subjectId } }),
    GradingPeriod.findAll({ where: { levelId: division.levelId, academicYearId: division.academicYearId }, order: [['order', 'DESC']], attributes: ['id', 'name'] }),
    Grade.findAll({ where: { divisionId, subjectId } }),
    TeachingAssignment.findAll({ where: { divisionId, subjectId }, include: [{ model: User, as: 'Teacher', attributes: ['firstName', 'lastName'] }] }),
    AcademicYear.findByPk(division.academicYearId as number, { attributes: ['year'] }),
    School.findByPk(session.schoolId, { attributes: ['name', 'logoUrl'] }),
  ]);
  const entries = sheet ? await PoeEntry.findAll({ where: { sheetId: sheet.id } }) : [];
  const { settings } = division.Level!;
  // Repitentes que ya habían aprobado esta materia: aprueban con la nota reducida del nivel.
  const reduced = repeaterGradeOf(settings);
  const prior = reduced !== null ? await priorApprovalsFor(division, students.map((s) => s.id)) : null;
  const passingOverrides = Object.fromEntries(students.filter((s) => prior && hasLoweredGrade(prior, s.id, subject.id, subject.name)).map((s) => [s.id, reduced!]));

  /** La última nota del año orienta a quién incluir: si está en riesgo, se sugiere. */
  const lastGrade = (studentId: number) => {
    for (const period of periods) {
      const grade = grades.find((g) => g.studentId === studentId && g.periodId === period.id && (g.numericValue !== null || g.conceptualValue));
      if (grade) return { period: period.name, value: grade.numericValue ?? grade.conceptualValue, atRisk: isAtRisk(grade, settings) };
    }
    return null;
  };

  res.json({
    school: { name: school!.name, logoUrl: await resolveLogo(school!) },
    year: year?.year ?? null,
    division: { id: division.id, name: division.name },
    level: { id: division.Level!.id, name: division.Level!.name, settings },
    subject: { id: subject.id, name: subject.name },
    teachers: assignments.map((a) => (a as unknown as { Teacher?: User }).Teacher).filter(Boolean).map((t) => `${t!.firstName} ${t!.lastName}`),
    canEdit: canWrite,
    canPrintCards: canPrintCards(session, division),
    classes: sheet?.classes ?? {},
    /** Alumno → nota con la que aprueba, solo para quienes no usan la del nivel. */
    passingOverrides,
    students: students.map((s) => ({ ...s, lastGrade: lastGrade(s.id) })),
    entries: entries.map((e) => ({ studentId: e.studentId, notRegular: e.notRegular, blocks: e.blocks })),
  });
});

/** Guarda una instancia de la planilla en una transacción: clases, estudiantes cambiados y quitados. Deja auditoría. */
// PUT /poe/sheet
export const savePoeSheet = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const { divisionId, subjectId, instance, entries, removed, ...body } = req.body as z.infer<typeof savePoeBody>;
  const division = await findDivision(divisionId, session.schoolId);
  if (!(await poeAccess(session, division, subjectId)).canWrite) throw forbidden('No dictás esta materia en este curso.');
  if (!(await Subject.count({ where: { id: subjectId, schoolId: session.schoolId, levelId: division.levelId } }))) throw badRequest('Esa materia no es de este nivel.');
  const classes = normalizeClasses(body.classes);
  const enrolled = new Set((await studentsOf(divisionId)).map((s) => s.id));
  const { settings } = division.Level!;

  await sequelize.transaction(async (transaction) => {
    const record = { schoolId: session.schoolId, userId: session.userId };
    const [sheet] = await PoeSheet.findOrCreate({ where: { divisionId, subjectId }, defaults: { divisionId, subjectId, schoolId: session.schoolId, updatedById: session.userId }, transaction });
    // Dos docentes de la misma materia pueden guardar a la vez: el segundo espera y parte de lo que guardó el primero.
    await sheet.reload({ transaction, lock: transaction.LOCK.UPDATE });

    if (JSON.stringify(sheet.classes[instance] ?? []) !== JSON.stringify(classes)) {
      const before = sheet.classes;
      await sheet.update({ classes: { ...before, [instance]: classes }, updatedById: session.userId }, { transaction });
      await audit({ ...record, entity: 'PoeSheet', entityId: sheet.id, action: 'update', before, after: sheet.classes }, transaction);
    }

    const current = new Map((await PoeEntry.findAll({ where: { sheetId: sheet.id }, transaction })).map((e) => [e.studentId as number, e]));
    for (const studentId of removed) {
      const entry = current.get(studentId);
      if (!entry) continue;
      if (POE_INSTANCES.some((other) => other !== instance && !isBlank(entry.blocks[other])))
        throw badRequest('No se puede quitar: el estudiante ya tiene datos cargados en la otra instancia.');
      await audit({ ...record, entity: 'PoeEntry', entityId: entry.id, action: 'delete', before: entry.toJSON() }, transaction);
      await entry.destroy({ transaction });
    }
    for (const { studentId, notRegular, ...block } of entries) {
      if (!enrolled.has(studentId)) throw badRequest(`El alumno ${studentId} no pertenece a este curso.`);
      const entry = current.get(studentId);
      const before = entry?.toJSON() ?? null;
      const values = { notRegular, blocks: { ...entry?.blocks, [instance]: normalizeBlock(block, classes, settings) }, updatedById: session.userId };
      const saved = entry ? await entry.update(values, { transaction }) : await PoeEntry.create({ ...values, schoolId: session.schoolId, sheetId: sheet.id, studentId }, { transaction });
      await audit({ ...record, entity: 'PoeEntry', entityId: saved.id, action: entry ? 'update' : 'create', before, after: saved.toJSON() }, transaction);
    }
  });
  res.json({ saved: entries.length, removed: removed.length });
});

/** Todo lo necesario para imprimir las fichas volantes de un curso (una por estudiante). */
// GET /poe/cards/:id
export const getPoeCards = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const division = await findDivision(Number(req.params.id), session.schoolId);
  if (!canPrintCards(session, division)) throw forbidden('Ese curso está fuera de tu alcance.');
  const [students, sheets, assignments, year, school] = await Promise.all([
    studentsOf(division.id),
    PoeSheet.findAll({ where: { divisionId: division.id } }),
    TeachingAssignment.findAll({ where: { divisionId: division.id }, include: [{ model: Subject, attributes: ['id', 'name'] }] }),
    AcademicYear.findByPk(division.academicYearId as number, { attributes: ['year'] }),
    School.findByPk(session.schoolId, { attributes: ['name', 'logoUrl'] }),
  ]);
  const entries = await PoeEntry.findAll({ where: { sheetId: sheets.map((s) => s.id) } });
  const subjects = new Map(assignments.map((a) => [a.subjectId as number, a.Subject!.name]));
  const reduced = repeaterGradeOf(division.Level!.settings);
  const prior = reduced !== null ? await priorApprovalsFor(division, students.map((s) => s.id)) : null;
  /** Materia en la que este estudiante aprueba con la nota reducida (repite y ya la había aprobado). */
  const lowered = (studentId: number, subjectId: number) => !!prior && hasLoweredGrade(prior, studentId, subjectId, subjects.get(subjectId) ?? '');
  res.json({
    school: { name: school!.name, logoUrl: await resolveLogo(school!) },
    year: year?.year ?? null,
    division: { id: division.id, name: division.name },
    passingGrade: division.Level!.settings.passingGrade,
    subjects: [...subjects]
      .sort((a, b) => a[1].localeCompare(b[1], 'es'))
      .map(([id, name]) => ({ id, name, classes: sheets.find((s) => s.subjectId === id)?.classes ?? {} })),
    students: students.map((s) => ({
      ...s,
      subjects: Object.fromEntries(
        entries.filter((e) => e.studentId === s.id).map((e) => {
          const subjectId = sheets.find((x) => x.id === e.sheetId)!.subjectId as number;
          return [subjectId, { notRegular: e.notRegular, blocks: e.blocks, ...(lowered(s.id, subjectId) ? { passingGrade: reduced! } : {}) }];
        })
      ),
    })),
  });
});
