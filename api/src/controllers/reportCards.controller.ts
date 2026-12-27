/** Boletín configurable: diseño por nivel, criterios por área, su carga y la impresión del curso entero. */
import { z } from 'zod';
import { Op } from 'sequelize';
import { AcademicYear, Division, Enrollment, GradingPeriod, IndicatorGrade, Level, ReportCardTemplate, ReportIndicator, Student, StudentReportData, Subject, TeachingAssignment, ReportCardPublication, sequelize } from '../models';
import { asyncHandler, notFound, forbidden, badRequest } from '../lib/http';
import { assertDivision, assertStudentAccess, canSeeDivision, canSeePastDivision, studentDivisionId, teaches, SchoolSession } from '../services/schoolSession';
import { normalizeEntry } from '../services/grades';
import { REPORT_CARD_PRESETS, buildReportCards, indicatorsForDivision, reportDataKeys, templateFor } from '../services/reportCards';
import { audit } from '../services/audit';
import { Entity, Action } from '../constants/permissions';
import { indicatorSaveBody, indicatorSheetQuery, saveIndicators as saveIndicatorsSchema, saveReportData as saveReportDataSchema, reportCardArchiveQuery, reportCardConfig } from '../validators/grades.validator';

const inScope = (session: SchoolSession, divisionId: number) => session.scope.all || session.scope.divisionIds.includes(divisionId);

/** Criterios de una materia: quien la dicta en ese curso, o la conducción. */
const canWriteSubject = (session: SchoolSession, divisionId: number, subjectId: number) =>
  (session.can(Entity.GRADES, Action.UPDATE) && teaches(session, divisionId, subjectId)) || (session.can(Entity.GRADES, Action.UPDATE_ANY) && inScope(session, divisionId));

/** Valoraciones actitudinales: cualquier docente del curso, o la conducción. */
export const canWriteAttitudinal = (session: SchoolSession, divisionId: number) =>
  (session.can(Entity.GRADES, Action.UPDATE) && session.teaching.some((t) => t.divisionId === divisionId)) || (session.can(Entity.GRADES, Action.UPDATE_ANY) && inScope(session, divisionId));

/** Aspectos generales y PPI del alumno: docentes del curso, conducción y quien arma el boletín (secretaría). */
export const canEditReportData = (session: SchoolSession, divisionId: number) =>
  canWriteAttitudinal(session, divisionId) || (session.can(Entity.REPORT_CARDS, Action.UPDATE) && inScope(session, divisionId));

const levelInScope = async (session: SchoolSession, levelId: number) => {
  const level = await Level.findOne({ where: { id: levelId, schoolId: session.schoolId } });
  if (!level) throw notFound('Ese nivel no existe.');
  if (!session.scope.all && !session.scope.levelIds.includes(level.id)) throw forbidden('Ese nivel está fuera de tu alcance.');
  return level;
};

const levelIndicators = (levelId: number) =>
  ReportIndicator.findAll({ where: { levelId, active: true }, attributes: ['id', 'subjectId', 'parentId', 'gradeYear', 'text', 'order'], order: [['order', 'ASC'], ['id', 'ASC']] });

// ======================= DISEÑO =======================

/** Diseño del boletín de un nivel, sus criterios y lo necesario para editarlos. */
// GET /template/:id
export const getTemplate = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const level = await levelInScope(session, Number(req.params.id));
  const [template, indicators, subjects, divisions, undatedPeriods] = await Promise.all([
    templateFor(level.id),
    levelIndicators(level.id),
    Subject.findAll({ where: { levelId: level.id, active: true }, attributes: ['id', 'name', 'gradeYear'], order: [['name', 'ASC']] }),
    session.academicYearId
      ? Division.findAll({ where: { levelId: level.id, academicYearId: session.academicYearId }, attributes: ['id', 'name', 'gradeYear'], order: [['gradeYear', 'ASC'], ['name', 'ASC']] })
      : [],
    // Sin fechas no se puede saber a qué período corresponde cada falta: el editor lo avisa.
    session.academicYearId
      ? GradingPeriod.count({ where: { levelId: level.id, academicYearId: session.academicYearId, summaryOf: null, isFinal: false, [Op.or]: [{ startDate: null }, { endDate: null }] } })
      : 0,
  ]);
  res.json({
    level: { id: level.id, name: level.name, type: level.type, settings: level.settings },
    ...template,
    undatedPeriods,
    presets: REPORT_CARD_PRESETS.filter((p) => p.levels.includes(level.type)),
    indicators,
    subjects,
    divisions,
    gradeYears: [...new Set(divisions.map((d) => d.gradeYear))].sort((a, b) => a - b),
  });
});

// PUT /template/:id
export const saveTemplate = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const level = await levelInScope(session, Number(req.params.id));
  const config = (req.body as { config: z.infer<typeof reportCardConfig> }).config;
  const existing = await ReportCardTemplate.findOne({ where: { levelId: level.id, academicYearId: null } });
  const before = existing?.toJSON() ?? null;
  const template = existing
    ? await existing.update({ config: config as never, updatedById: session.userId })
    : await ReportCardTemplate.create({ schoolId: session.schoolId, levelId: level.id, config: config as never, updatedById: session.userId });
  await audit({ schoolId: session.schoolId, userId: session.userId, entity: 'ReportCardTemplate', entityId: template.id, action: existing ? 'update' : 'create', before, after: template.toJSON() });
  res.json(await templateFor(level.id));
});

/**
 * Guarda la lista de criterios de un grupo. Los que se quitan se borran, salvo que ya tengan valoraciones:
 * esos quedan dados de baja para no romper los boletines emitidos.
 */
// PUT /template/:id/indicators
export const saveIndicators = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const level = await levelInScope(session, Number(req.params.id));
  const { subjectId, parentId, gradeYear, items } = req.body as z.infer<typeof saveIndicatorsSchema.body>;
  if (subjectId && parentId) throw badRequest('Un criterio es de una materia o de un área actitudinal, no de las dos.');
  if (subjectId && !(await Subject.findOne({ where: { id: subjectId, levelId: level.id }, attributes: ['id'] }))) throw badRequest('Esa materia no es de este nivel.');
  if (parentId && !(await ReportIndicator.findOne({ where: { id: parentId, levelId: level.id, subjectId: null, parentId: null } as never, attributes: ['id'] }))) throw badRequest('Esa área actitudinal no existe.');
  const texts = items.map((i) => i.text.toLowerCase());
  if (new Set(texts).size !== texts.length) throw badRequest('Hay criterios repetidos en la lista.');

  await sequelize.transaction(async (transaction) => {
    const group = await ReportIndicator.findAll({ where: { levelId: level.id, subjectId, parentId, gradeYear, active: true } as never, transaction });
    const byId = new Map(group.map((g) => [g.id, g]));
    const kept = new Set<number>();
    for (const [order, item] of items.entries()) {
      const current = item.id ? byId.get(item.id) : undefined;
      if (current) {
        kept.add(current.id);
        if (current.text !== item.text || current.order !== order) await current.update({ text: item.text, order }, { transaction });
      } else {
        await ReportIndicator.create({ schoolId: session.schoolId, levelId: level.id, subjectId, parentId, gradeYear, text: item.text, order }, { transaction });
      }
    }
    const removed = group.filter((g) => !kept.has(g.id));
    if (removed.length) {
      // Al quitar un área actitudinal se van también sus criterios.
      const children = !subjectId && !parentId ? await ReportIndicator.findAll({ where: { parentId: removed.map((r) => r.id) }, transaction }) : [];
      const all = [...removed, ...children];
      const graded = new Set(
        (await IndicatorGrade.findAll({ where: { indicatorId: all.map((i) => i.id) }, attributes: ['indicatorId'], group: ['indicatorId'], raw: true, transaction })).map((g) => g.indicatorId as number)
      );
      const keepParents = new Set(children.filter((c) => graded.has(c.id)).map((c) => c.parentId as number));
      for (const indicator of all) {
        if (graded.has(indicator.id) || keepParents.has(indicator.id)) await indicator.update({ active: false }, { transaction });
        else await indicator.destroy({ transaction });
      }
    }
    await audit({ schoolId: session.schoolId, userId: session.userId, entity: 'ReportIndicator', entityId: level.id, action: 'update', after: { subjectId, parentId, gradeYear, items: items.map((i) => i.text) } }, transaction);
  });
  res.json({ indicators: await levelIndicators(level.id) });
});

// ======================= CARGA DE CRITERIOS =======================

const sheetContext = async (session: SchoolSession, divisionId: number, subjectId: number | null) => {
  const division = await Division.findOne({ where: { id: divisionId, schoolId: session.schoolId }, include: [Level] });
  if (!division?.Level) throw notFound('Ese curso no existe.');
  const subject = subjectId ? await Subject.findOne({ where: { id: subjectId, schoolId: session.schoolId }, attributes: ['id', 'name'] }) : null;
  if (subjectId && !subject) throw notFound('Esa materia no existe.');
  const all = await indicatorsForDivision(division);
  // Actitudinales: cada área seguida de sus criterios.
  const indicators = subject
    ? all.filter((i) => i.subjectId === subject.id)
    : all.filter((i) => i.subjectId === null && i.parentId === null).flatMap((area) => [area, ...all.filter((i) => i.parentId === area.id)]);
  return { division, level: division.Level, subject, indicators };
};

/** Planilla de criterios de una materia en un curso (o, sin materia, las valoraciones actitudinales). */
// GET /indicators/sheet
export const getIndicatorSheet = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const { divisionId, subjectId } = req.query as unknown as z.infer<typeof indicatorSheetQuery>;
  const canEdit = subjectId ? canWriteSubject(session, divisionId, subjectId) : canWriteAttitudinal(session, divisionId);
  if (!canEdit) {
    if (!session.can(Entity.GRADES, Action.READ)) throw forbidden();
    assertDivision(session, divisionId);
  }
  const { division, level, subject, indicators } = await sheetContext(session, divisionId, subjectId ?? null);
  const [periods, enrollments, grades, publications, template] = await Promise.all([
    GradingPeriod.findAll({ where: { levelId: level.id, academicYearId: division.academicYearId }, order: [['order', 'ASC']] }),
    Enrollment.findAll({
      where: { divisionId, status: 'ACTIVE' },
      include: [{ model: Student, attributes: ['id', 'firstName', 'lastName'], where: { active: true } }],
      order: [[Student, 'lastName', 'ASC'], [Student, 'firstName', 'ASC']],
    }),
    indicators.length ? IndicatorGrade.findAll({ where: { divisionId, indicatorId: indicators.map((i) => i.id) } }) : [],
    ReportCardPublication.findAll({ where: { divisionId }, attributes: ['periodId'], raw: true }),
    templateFor(level.id),
  ]);
  const published = new Set(publications.map((p) => p.periodId));
  res.json({
    division: { id: division.id, name: division.name },
    subject,
    level: { id: level.id, name: level.name, type: level.type, settings: level.settings },
    title: subject ? subject.name : template.config.attitudinal.title,
    bands: template.config.bands,
    periods: periods.filter((p) => !p.summaryOf && !p.isFinal).map((p) => ({ id: p.id, name: p.name, groupName: p.groupName, kind: p.kind, closed: !!p.closedAt, published: published.has(p.id) })),
    students: enrollments.map((e) => e.Student),
    indicators: indicators.map((i) => ({ id: i.id, text: i.text, parentId: i.parentId, isArea: i.subjectId === null && i.parentId === null })),
    grades: grades.map((g) => ({ indicatorId: g.indicatorId, studentId: g.studentId, periodId: g.periodId, numericValue: g.numericValue, conceptualValue: g.conceptualValue })),
    canEdit,
    canEditClosed: session.can(Entity.GRADES, Action.UPDATE_ANY),
  });
});

/** Guarda en bloque las valoraciones de un período. Cada valor queda con quién lo cargó; el guardado, en la auditoría. */
// PUT /indicators/sheet
export const saveIndicatorSheet = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const { divisionId, subjectId, periodId, entries } = req.body as z.infer<typeof indicatorSaveBody>;
  if (!(subjectId ? canWriteSubject(session, divisionId, subjectId) : canWriteAttitudinal(session, divisionId)))
    throw forbidden(subjectId ? 'No dictás esta materia en este curso.' : 'Las valoraciones las cargan los docentes del curso y la conducción.');
  const { division, level, indicators } = await sheetContext(session, divisionId, subjectId);
  const period = await GradingPeriod.findOne({ where: { id: periodId, schoolId: session.schoolId } });
  if (!period || period.levelId !== division.levelId || period.summaryOf || period.isFinal) throw badRequest('Período inválido para este curso.');
  if (period.closedAt && !session.can(Entity.GRADES, Action.UPDATE_ANY)) throw forbidden('El período está cerrado. Pedile a dirección que lo reabra.');

  const allowed = new Set(indicators.map((i) => i.id));
  const enrolled = new Set((await Enrollment.findAll({ where: { divisionId, status: 'ACTIVE' }, attributes: ['studentId'], raw: true })).map((e) => e.studentId));
  // En períodos de informe (Inicial), los criterios usan la escala conceptual del nivel.
  const kind = period.kind === 'NUMERIC' ? 'NUMERIC' : 'CONCEPTUAL';

  const changes: Array<{ studentId: number; indicatorId: number; from: string | number | null; to: string | number | null }> = [];
  await sequelize.transaction(async (transaction) => {
    const existing = await IndicatorGrade.findAll({ where: { divisionId, periodId, indicatorId: [...allowed] }, transaction });
    const byKey = new Map(existing.map((g) => [`${g.studentId}:${g.indicatorId}`, g]));
    for (const entry of entries) {
      if (!allowed.has(entry.indicatorId)) throw badRequest('Uno de los criterios no corresponde a esta planilla.');
      if (!enrolled.has(entry.studentId)) throw badRequest(`El alumno ${entry.studentId} no pertenece al curso.`);
      const values = normalizeEntry({ studentId: entry.studentId, numericValue: entry.numericValue, conceptualValue: entry.conceptualValue }, kind, level.settings);
      const next = values.numericValue ?? values.conceptualValue ?? null;
      const current = byKey.get(`${entry.studentId}:${entry.indicatorId}`);
      const prev = current ? (current.numericValue ?? current.conceptualValue ?? null) : null;
      if (prev === next) continue;
      if (current && next === null) await current.destroy({ transaction });
      else if (current) await current.update({ numericValue: values.numericValue, conceptualValue: values.conceptualValue, updatedById: session.userId }, { transaction });
      else
        await IndicatorGrade.create(
          { schoolId: session.schoolId, indicatorId: entry.indicatorId, studentId: entry.studentId, divisionId, periodId, numericValue: values.numericValue, conceptualValue: values.conceptualValue, updatedById: session.userId },
          { transaction }
        );
      changes.push({ studentId: entry.studentId, indicatorId: entry.indicatorId, from: prev, to: next });
    }
    if (changes.length)
      await audit({ schoolId: session.schoolId, userId: session.userId, entity: 'IndicatorGrade', entityId: divisionId, action: 'update', after: { divisionId, subjectId, periodId, count: changes.length, changes: changes.slice(0, 400) } }, transaction);
  });
  res.json({ saved: changes.length });
});

// ======================= DATOS DEL ALUMNO =======================

/** Aspectos generales y áreas con PPI de un alumno en el ciclo actual. */
// PUT /report-data/:id
export const saveReportData = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const studentId = Number(req.params.id);
  const { asGuardian } = await assertStudentAccess(session, studentId);
  const divisionId = asGuardian ? null : await studentDivisionId(session, studentId);
  if (!divisionId || !session.academicYearId) throw forbidden('El alumno no está cursando en el ciclo actual.');
  if (!canEditReportData(session, divisionId)) throw forbidden('Estos datos los cargan los docentes del curso, la conducción y secretaría.');
  const body = req.body as z.infer<typeof saveReportDataSchema.body>;
  const division = await Division.findByPk(divisionId, { attributes: ['id', 'levelId'] });
  const { config } = await templateFor(division!.levelId as number);
  const keys = reportDataKeys(config);
  const general = Object.fromEntries(Object.entries(body.general).filter(([k, v]) => keys.has(k) && v !== ''));
  const subjectIds = new Set((await TeachingAssignment.findAll({ where: { divisionId }, attributes: ['subjectId'], raw: true })).map((a) => a.subjectId as number));
  const ppiSubjectIds = [...new Set(body.ppiSubjectIds)].filter((id) => subjectIds.has(id));

  const existing = await StudentReportData.findOne({ where: { studentId, academicYearId: session.academicYearId } });
  const before = existing?.toJSON() ?? null;
  const row = existing
    ? await existing.update({ general, ppiSubjectIds, updatedById: session.userId })
    : await StudentReportData.create({ schoolId: session.schoolId, studentId, academicYearId: session.academicYearId, general, ppiSubjectIds, updatedById: session.userId });
  await audit({ schoolId: session.schoolId, userId: session.userId, entity: 'StudentReportData', entityId: row.id, action: existing ? 'update' : 'create', before, after: row.toJSON() });
  res.json({ general: row.general, ppiSubjectIds: row.ppiSubjectIds });
});

// ======================= IMPRESIÓN DEL CURSO =======================

/** Quienes terminaron un ciclo anterior en el curso, aunque ya no estén en el colegio. */
const COURSED: Array<'ACTIVE' | 'COMPLETED'> = ['ACTIVE', 'COMPLETED'];

/** Cursos de todos los ciclos con sus alumnos, para buscar un boletín de cualquier año. */
// GET /report-cards/archive?yearId=
export const getReportCardArchive = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const { yearId } = req.query as unknown as z.infer<typeof reportCardArchiveQuery>;
  const years = await AcademicYear.findAll({ where: { schoolId: session.schoolId }, attributes: ['id', 'year', 'isCurrent'], order: [['year', 'DESC']] });
  const year = yearId ? years.find((y) => y.id === yearId) : years.find((y) => y.id === session.academicYearId) ?? years[0];
  if (yearId && !year) throw notFound('Ese ciclo lectivo no existe.');
  const isCurrent = year?.id === session.academicYearId;
  const divisions = year
    ? ((await Division.findAll({ where: { schoolId: session.schoolId, academicYearId: year.id }, attributes: ['id', 'name', 'gradeYear', 'levelId', 'academicYearId'], include: [{ model: Level, attributes: ['name'] }], order: [['levelId', 'ASC'], ['gradeYear', 'ASC'], ['name', 'ASC']] })) as Array<Division & { Level?: Level }>).filter((d) =>
        isCurrent ? canSeeDivision(session, d.id) : canSeePastDivision(session, d)
      )
    : [];
  const enrollments = divisions.length
    ? ((await Enrollment.findAll({
        where: { divisionId: divisions.map((d) => d.id), status: isCurrent ? 'ACTIVE' : COURSED },
        attributes: ['divisionId'],
        include: [{ model: Student, attributes: ['id', 'firstName', 'lastName', 'dni', 'active'], where: isCurrent ? { active: true } : {}, required: true }],
        order: [[Student, 'lastName', 'ASC'], [Student, 'firstName', 'ASC']],
      })) as Array<Enrollment & { Student?: Student }>)
    : [];
  res.json({
    years,
    yearId: year?.id ?? null,
    divisions: divisions.map((d) => ({ id: d.id, name: d.name, level: d.Level?.name ?? '', students: enrollments.filter((e) => e.divisionId === d.id).map((e) => e.Student) })),
  });
});

/** Boletines de todos los alumnos de un curso, para imprimirlos de una vez. */
// GET /report-cards/division/:id
export const getDivisionReportCards = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const divisionId = Number(req.params.id);
  const division = await Division.findOne({ where: { id: divisionId, schoolId: session.schoolId }, attributes: ['id', 'name', 'levelId', 'academicYearId'] });
  if (!division) throw notFound('Ese curso no existe.');
  const past = canSeePastDivision(session, division);
  if (!past) assertDivision(session, divisionId);
  const studentIds = (
    await Enrollment.findAll({ where: past ? { divisionId, status: COURSED } : { divisionId, status: 'ACTIVE' }, attributes: ['studentId'], include: [{ model: Student, attributes: [], where: past ? {} : { active: true }, required: true }], raw: true })
  ).map((e) => e.studentId as number);
  const year = await AcademicYear.findByPk(division.academicYearId as number, { attributes: ['id', 'year', 'isCurrent'] });
  res.json({ division: { id: division.id, name: division.name }, year, items: await buildReportCards({ divisionId, studentIds, onlyPublished: false }) });
});
