/**
 * Controlador del cierre de año: el OK docente (Inicial y Primario) y las materias pendientes de los estudiantes.
 * La promoción anual en sí (plan y aplicación) está en academic.controller.ts.
 */
import { z } from 'zod';
import { AcademicYear, Division, Enrollment, Level, PendingSubject, PromotionProposal, Student, Subject, TeachingAssignment, User, UserRole, sequelize } from '../models';
import { asyncHandler, badRequest, conflict, forbidden, notFound } from '../lib/http';
import { Entity, Action } from '../constants/permissions';
import { isStaffRole } from '../constants/roles';
import { PENDING_IN_PROGRESS, type PendingInstance } from '../constants/promotion';
import { audit } from '../services/audit';
import type { SchoolSession } from '../services/schoolSession';
import { homeroomTeachers, needsProposal, passOutcomeOf, proposalAccess } from '../services/promotionProposals';
import { createPendingBody, pendingQuery, saveProposalBody, updatePendingBody } from '../validators/promotion.validator';

const nameOf = (u?: { firstName: string; lastName: string } | null) => (u ? `${u.firstName} ${u.lastName}`.trim() : null);

/** Tiene que ser del personal del colegio (cualquier rol que no sea familia ni estudiante). */
const assertStaffMember = async (schoolId: number, userId: number) => {
  const roles = await UserRole.findAll({ where: { userId, schoolId, active: true }, attributes: ['role'], raw: true });
  if (!roles.some((r) => isStaffRole(r.role))) throw badRequest('Esa persona no es parte del personal del colegio.');
};

// =====================================================================================================
// OK docente
// =====================================================================================================

/** Curso del ciclo en curso, de un nivel que usa el OK docente. */
const findProposalDivision = async (id: number, session: SchoolSession) => {
  const division = (await Division.findOne({ where: { id, schoolId: session.schoolId }, include: [Level] })) as (Division & { Level?: Level }) | null;
  if (!division) throw notFound();
  if (!needsProposal(division.Level!.type)) throw badRequest('El OK docente es de Inicial y Primario. En este nivel la promoción sale de las notas y de la regla que configuró la conducción.');
  if (division.academicYearId !== session.academicYearId) throw badRequest('El OK docente se carga sobre el ciclo en curso.');
  return division;
};

/** Alumnos del curso que siguen cursando. */
const activeStudents = async (divisionId: number) =>
  (
    await Enrollment.findAll({
      where: { divisionId, status: 'ACTIVE' },
      include: [{ model: Student, where: { active: true }, attributes: ['id', 'firstName', 'lastName'], required: true }],
      order: [[Student, 'lastName', 'ASC'], [Student, 'firstName', 'ASC']],
    })
  ).map((e) => e.Student!);

/** Cursos donde la persona da (o ve) el OK de promoción, con cuánto falta en cada uno. */
// GET /promotions/proposals
export const listProposalCourses = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  if (!session.academicYearId) return res.json({ year: null, courses: [] });
  const [year, all, levels] = await Promise.all([
    AcademicYear.findByPk(session.academicYearId, { attributes: ['year'] }),
    Division.findAll({ where: { schoolId: session.schoolId, academicYearId: session.academicYearId }, include: [{ model: Level, attributes: ['id', 'name', 'type'] }], order: [['levelId', 'ASC'], ['gradeYear', 'ASC'], ['name', 'ASC']] }) as Promise<Array<Division & { Level?: Level }>>,
    Level.findAll({ where: { schoolId: session.schoolId }, attributes: ['id', 'type'] }),
  ]);
  const candidates = all.filter((d) => needsProposal(d.Level!.type) && (!session.activeLevelId || d.levelId === session.activeLevelId));
  const homerooms = await homeroomTeachers(candidates);
  const visible = candidates.filter((d) => proposalAccess(session, d, homerooms.get(d.id)?.id ?? null).canView);
  const ids = visible.map((d) => d.id);
  const [enrollments, proposals] = await Promise.all([
    ids.length ? Enrollment.findAll({ where: { divisionId: ids, status: 'ACTIVE' }, attributes: ['divisionId', 'studentId'], include: [{ model: Student, where: { active: true }, attributes: [], required: true }], raw: true }) : [],
    ids.length ? PromotionProposal.findAll({ where: { divisionId: ids, academicYearId: session.academicYearId }, attributes: ['divisionId', 'studentId', 'outcome'], raw: true }) : [],
  ]);
  const siblings = all.map((d) => ({ levelId: d.levelId as number, gradeYear: d.gradeYear }));

  res.json({
    year: year?.year ?? null,
    courses: visible.map((d) => {
      const teacher = homerooms.get(d.id) ?? null;
      const access = proposalAccess(session, d, teacher?.id ?? null);
      const enrolled = new Set(enrollments.filter((e) => e.divisionId === d.id).map((e) => e.studentId as number));
      // Solo cuentan las propuestas de quienes siguen en el curso (un pase a mitad de año no deja una propuesta colgada).
      const mine = proposals.filter((p) => p.divisionId === d.id && enrolled.has(p.studentId as number));
      return {
        division: { id: d.id, name: d.name },
        level: d.Level!.name,
        teacher: teacher ? { name: teacher.name, designated: teacher.designated } : null,
        isMine: access.isHomeroom,
        canPropose: access.canPropose,
        students: enrolled.size,
        proposed: mine.length,
        repeats: mine.filter((p) => p.outcome === 'REPEATS').length,
        passOutcome: passOutcomeOf({ levelId: d.levelId as number, gradeYear: d.gradeYear, levelType: d.Level!.type }, siblings, levels),
      };
    }),
  });
});

/** La propuesta de un curso: cada alumno con lo que se cargó. */
// GET /promotions/proposals/:id
export const getProposal = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const division = await findProposalDivision(Number(req.params.id), session);
  const teacher = (await homeroomTeachers([division])).get(division.id) ?? null;
  const access = proposalAccess(session, division, teacher?.id ?? null);
  if (!access.canView) throw forbidden('Este curso no está a tu cargo.');

  const [students, proposals, year, siblings, levels, assignments] = await Promise.all([
    activeStudents(division.id),
    PromotionProposal.findAll({ where: { divisionId: division.id, academicYearId: division.academicYearId }, include: [{ model: User, as: 'ProposedBy', attributes: ['firstName', 'lastName'] }] }) as Promise<Array<PromotionProposal & { ProposedBy?: User }>>,
    AcademicYear.findByPk(division.academicYearId as number, { attributes: ['year'] }),
    Division.findAll({ where: { schoolId: session.schoolId, academicYearId: division.academicYearId }, attributes: ['levelId', 'gradeYear'], raw: true }),
    Level.findAll({ where: { schoolId: session.schoolId }, attributes: ['id', 'type'] }),
    // Para designar: quienes dan clase en el curso.
    access.canDesignate
      ? (TeachingAssignment.findAll({ where: { divisionId: division.id }, attributes: ['teacherId'], include: [{ model: User, as: 'Teacher', attributes: ['id', 'firstName', 'lastName'] }] }) as Promise<Array<TeachingAssignment & { Teacher?: User }>>)
      : [],
  ]);
  const byStudent = new Map(proposals.map((p) => [p.studentId as number, p]));
  const teachers = new Map(assignments.filter((a) => a.Teacher).map((a) => [a.Teacher!.id, nameOf(a.Teacher)!]));

  res.json({
    year: year?.year ?? null,
    division: { id: division.id, name: division.name },
    level: { name: division.Level!.name, type: division.Level!.type },
    teacher: teacher ? { id: teacher.id, name: teacher.name, designated: teacher.designated } : null,
    canEdit: access.canPropose,
    canDesignate: access.canDesignate,
    candidates: [...teachers].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, 'es')),
    passOutcome: passOutcomeOf({ levelId: division.levelId as number, gradeYear: division.gradeYear, levelType: division.Level!.type }, siblings.map((d) => ({ levelId: d.levelId as number, gradeYear: d.gradeYear })), levels),
    students: students.map((s) => {
      const p = byStudent.get(s.id);
      return { id: s.id, firstName: s.firstName, lastName: s.lastName, outcome: p?.outcome ?? null, note: p?.note ?? null, by: nameOf(p?.ProposedBy), at: p?.updatedAt ?? null };
    }),
  });
});

/** Guarda la propuesta del curso (el OK docente). Se puede corregir hasta que la conducción aplique la promoción. */
// PUT /promotions/proposals/:id
export const saveProposal = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const { entries } = req.body as z.infer<typeof saveProposalBody>;
  const division = await findProposalDivision(Number(req.params.id), session);
  const teacher = (await homeroomTeachers([division])).get(division.id) ?? null;
  if (!proposalAccess(session, division, teacher?.id ?? null).canPropose) throw forbidden('El OK de promoción lo da la docente a cargo del curso (o la conducción del nivel).');
  const enrolled = new Set((await activeStudents(division.id)).map((s) => s.id));
  if (new Set(entries.map((e) => e.studentId)).size !== entries.length) throw badRequest('Hay un alumno repetido en la propuesta.');
  for (const entry of entries) if (!enrolled.has(entry.studentId)) throw badRequest(`El alumno ${entry.studentId} no pertenece a este curso.`);

  let changed = 0;
  await sequelize.transaction(async (transaction) => {
    const current = new Map(
      (await PromotionProposal.findAll({ where: { studentId: entries.map((e) => e.studentId), academicYearId: division.academicYearId }, transaction })).map((p) => [p.studentId as number, p])
    );
    for (const entry of entries) {
      const note = entry.note?.trim() || null;
      const existing = current.get(entry.studentId);
      if (existing && existing.outcome === entry.outcome && existing.note === note && existing.divisionId === division.id) continue;
      const before = existing ? { outcome: existing.outcome, note: existing.note } : null;
      const saved = existing
        ? await existing.update({ outcome: entry.outcome, note, divisionId: division.id, proposedById: session.userId }, { transaction })
        : await PromotionProposal.create(
            { schoolId: session.schoolId, academicYearId: division.academicYearId as number, divisionId: division.id, studentId: entry.studentId, outcome: entry.outcome, note, proposedById: session.userId },
            { transaction }
          );
      await audit({ schoolId: session.schoolId, userId: session.userId, entity: 'PromotionProposal', entityId: saved.id, action: existing ? 'update' : 'create', before, after: { studentId: entry.studentId, outcome: entry.outcome, note } }, transaction);
      changed++;
    }
  });
  res.json({ saved: entries.length, changed });
});

/** Designa a la docente a cargo del curso. Con null vuelve a tomarse a quien dicta más áreas. */
// PUT /promotions/proposals/:id/teacher
export const setHomeroomTeacher = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const { teacherId } = req.body as { teacherId: number | null };
  const division = await findProposalDivision(Number(req.params.id), session);
  if (!proposalAccess(session, division, null).canDesignate) throw forbidden('La docente a cargo la designa la conducción del nivel.');
  if (teacherId) await assertStaffMember(session.schoolId, teacherId);
  const before = { homeroomTeacherId: division.homeroomTeacherId ?? null };
  await division.update({ homeroomTeacherId: teacherId });
  await audit({ schoolId: session.schoolId, userId: session.userId, entity: 'Division', entityId: division.id, action: 'homeroom-teacher', before, after: { homeroomTeacherId: teacherId } });
  const teacher = (await homeroomTeachers([division])).get(division.id) ?? null;
  res.json({ teacher: teacher ? { id: teacher.id, name: teacher.name, designated: teacher.designated } : null });
});

// =====================================================================================================
// Materias pendientes (promoción acompañada)
// =====================================================================================================

type PendingRow = PendingSubject & { Subject?: Subject; Student?: Student; Teacher?: User; OriginYear?: AcademicYear };

/** Niveles que conduce (con el selector de nivel activo, scope.levelIds es solo el elegido). */
const ownLevelIds = (session: SchoolSession) => (session.activeLevelId ? [...new Set([...session.courseLevelIds, ...session.scope.levelIds])] : session.scope.levelIds);
const levelInScope = (session: SchoolSession, levelId: number | null | undefined) => session.schoolWide || (!!levelId && ownLevelIds(session).includes(levelId));

/** Qué puede hacer la persona con una materia pendiente. */
const pendingAccess = (session: SchoolSession, row: { teacherId: number | null; levelId: number | null }) => {
  const scoped = levelInScope(session, row.levelId);
  const canManage = scoped && session.can(Entity.GRADES, Action.UPDATE_ANY);
  const assigned = !!row.teacherId && row.teacherId === session.userId;
  return {
    canManage,
    canRecord: canManage || (assigned && session.can(Entity.GRADES, Action.UPDATE)),
    canView: canManage || assigned || (scoped && session.can(Entity.GRADES, Action.READ)),
  };
};

const pendingInclude = [
  { model: Subject, attributes: ['id', 'levelId', 'weeklyHours'] },
  { model: Student, attributes: ['id', 'firstName', 'lastName', 'active'] },
  { model: User, as: 'Teacher', attributes: ['id', 'firstName', 'lastName'] },
  { model: AcademicYear, as: 'OriginYear', attributes: ['id', 'year'] },
];

const serialize = (session: SchoolSession, row: PendingRow, course: string | null) => {
  const access = pendingAccess(session, { teacherId: (row.teacherId as number | null) ?? null, levelId: (row.Subject?.levelId as number | undefined) ?? null });
  return {
    id: row.id,
    student: { id: row.Student?.id ?? (row.studentId as number), firstName: row.Student?.firstName ?? '', lastName: row.Student?.lastName ?? '', active: row.Student?.active ?? false },
    course,
    subject: { id: row.subjectId as number, name: row.subjectName, gradeYear: row.gradeYear, levelId: (row.Subject?.levelId as number | undefined) ?? null },
    originYear: row.OriginYear?.year ?? null,
    teacher: row.Teacher ? { id: row.Teacher.id, name: nameOf(row.Teacher)! } : null,
    status: row.status,
    finalGrade: row.finalGrade,
    resolvedOn: row.resolvedOn,
    instances: row.instances,
    notes: row.notes,
    canManage: access.canManage,
    canRecord: access.canRecord,
  };
};

/** Curso actual de cada estudiante (para ubicarlo en la lista). */
const currentCourses = async (session: SchoolSession, studentIds: number[]) =>
  new Map(
    session.academicYearId && studentIds.length
      ? (
          await Enrollment.findAll({ where: { studentId: studentIds, academicYearId: session.academicYearId, status: 'ACTIVE' }, attributes: ['studentId'], include: [{ model: Division, attributes: ['name'] }] })
        ).map((e) => [e.studentId as number, e.Division?.name ?? null])
      : []
  );

/** Materias pendientes que la persona puede ver: las que tiene asignadas o, si conduce o mira notas, las de su alcance. */
// GET /pending-subjects
export const listPending = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const { studentId, status } = req.query as unknown as z.infer<typeof pendingQuery>;
  const rows = (await PendingSubject.findAll({
    where: { schoolId: session.schoolId, ...(studentId ? { studentId } : {}), ...(status ? { status } : {}) },
    include: pendingInclude,
    order: [['status', 'DESC'], ['createdAt', 'DESC']],
  })) as PendingRow[];
  const visible = rows.filter((r) => {
    const levelId = (r.Subject?.levelId as number | undefined) ?? null;
    // El selector de nivel también filtra acá.
    if (session.activeLevelId && levelId !== session.activeLevelId) return false;
    return pendingAccess(session, { teacherId: (r.teacherId as number | null) ?? null, levelId }).canView;
  });
  const courses = await currentCourses(session, [...new Set(visible.map((r) => r.studentId as number))]);
  const levels = await Level.findAll({ where: { schoolId: session.schoolId }, attributes: ['id', 'name', 'settings'] });
  res.json({
    /** Puede agregar pendientes a mano y asignar docentes en algún nivel. */
    canManage: session.can(Entity.GRADES, Action.UPDATE_ANY) && (session.schoolWide || ownLevelIds(session).length > 0),
    levels: levels.map((l) => ({ id: l.id, name: l.name, numericMin: l.settings.numericMin, numericMax: l.settings.numericMax, passingGrade: l.settings.passingGrade })),
    items: visible
      .map((r) => serialize(session, r, courses.get(r.studentId as number) ?? null))
      .sort((a, b) => (a.status === b.status ? `${a.student.lastName} ${a.student.firstName}`.localeCompare(`${b.student.lastName} ${b.student.firstName}`, 'es') : a.status === 'PENDING' ? -1 : 1)),
  });
});

/** Docentes del colegio, para asignar. */
// GET /pending-subjects/teachers
export const listPendingTeachers = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const roles = (await UserRole.findAll({ where: { schoolId: session.schoolId, active: true }, attributes: ['userId', 'role'], include: [{ model: User, attributes: ['id', 'firstName', 'lastName', 'isActive'] }] })) as Array<UserRole & { User?: User & { isActive?: boolean } }>;
  const people = new Map<number, string>();
  for (const r of roles) if (isStaffRole(r.role) && r.User && r.User.isActive !== false) people.set(r.User.id, nameOf(r.User)!);
  res.json([...people].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, 'es')));
});

/** Para agregar una pendiente a mano: los ciclos que cursó el estudiante y las materias de cada curso. */
// GET /pending-subjects/options
export const pendingOptions = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const studentId = Number((req.query as unknown as { studentId: number }).studentId);
  const student = await Student.findOne({ where: { id: studentId, schoolId: session.schoolId }, attributes: ['id', 'firstName', 'lastName'] });
  if (!student) throw notFound();
  const enrollments = (await Enrollment.findAll({
    where: { studentId },
    include: [{ model: Division, attributes: ['id', 'name', 'levelId', 'gradeYear', 'academicYearId'] }],
  })) as Array<Enrollment & { Division?: Division }>;
  const years = new Map((await AcademicYear.findAll({ where: { schoolId: session.schoolId }, attributes: ['id', 'year'], raw: true })).map((y) => [y.id, y.year]));
  const inScope = enrollments.filter((e) => e.Division && levelInScope(session, e.Division.levelId as number));
  const subjects = inScope.length ? await Subject.findAll({ where: { schoolId: session.schoolId, levelId: [...new Set(inScope.map((e) => e.Division!.levelId as number))], active: true }, attributes: ['id', 'name', 'levelId', 'gradeYear'], order: [['name', 'ASC']] }) : [];
  res.json({
    student: { id: student.id, firstName: student.firstName, lastName: student.lastName },
    years: inScope
      .map((e) => ({
        yearId: e.academicYearId as number,
        year: years.get(e.academicYearId as number) ?? 0,
        course: e.Division!.name,
        subjects: subjects.filter((s) => s.levelId === e.Division!.levelId && (s.gradeYear === null || s.gradeYear === e.Division!.gradeYear)).map((s) => ({ id: s.id, name: s.name })),
      }))
      .sort((a, b) => b.year - a.year),
  });
});

/** Agrega una materia pendiente a mano (por ejemplo, una previa de antes de usar Sentryx o de otro colegio). */
// POST /pending-subjects
export const createPending = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const body = req.body as z.infer<typeof createPendingBody>;
  const [student, subject, year] = await Promise.all([
    Student.findOne({ where: { id: body.studentId, schoolId: session.schoolId }, attributes: ['id'] }),
    Subject.findOne({ where: { id: body.subjectId, schoolId: session.schoolId } }),
    AcademicYear.findOne({ where: { id: body.originYearId, schoolId: session.schoolId }, attributes: ['id'] }),
  ]);
  if (!student || !subject || !year) throw notFound('Alumno, materia o ciclo inexistente.');
  if (!pendingAccess(session, { teacherId: null, levelId: subject.levelId as number }).canManage) throw forbidden('Esa materia es de un nivel que no está a tu cargo.');
  if (body.teacherId) await assertStaffMember(session.schoolId, body.teacherId);
  if (await PendingSubject.count({ where: { studentId: student.id, subjectId: subject.id, originYearId: year.id } })) throw conflict(`"${subject.name}" ya figura como pendiente de ese ciclo.`);
  const enrollment = (await Enrollment.findOne({ where: { studentId: student.id, academicYearId: year.id }, include: [{ model: Division, attributes: ['id', 'gradeYear'] }] })) as (Enrollment & { Division?: Division }) | null;
  const row = await PendingSubject.create({
    schoolId: session.schoolId, studentId: student.id, subjectId: subject.id, subjectName: subject.name, originYearId: year.id,
    originDivisionId: enrollment?.Division?.id ?? null, gradeYear: subject.gradeYear ?? enrollment?.Division?.gradeYear ?? null,
    teacherId: body.teacherId ?? null, createdById: session.userId, updatedById: session.userId,
  });
  await audit({ schoolId: session.schoolId, userId: session.userId, entity: 'PendingSubject', entityId: row.id, action: 'create', after: { studentId: student.id, subject: subject.name, originYearId: year.id, teacherId: body.teacherId ?? null } });
  res.status(201).json({ id: row.id });
});

/** Aprobó cuando alguna instancia tiene una nota numérica que llega a la de aprobación del nivel. */
const resolveStatus = (instances: PendingInstance[], passingGrade: number) => {
  const passed = instances.filter((i) => typeof i.grade === 'number' && i.grade >= passingGrade).sort((a, b) => a.date.localeCompare(b.date))[0];
  return passed ? { status: 'APPROVED' as const, finalGrade: passed.grade as number, resolvedOn: passed.date } : { status: 'PENDING' as const, finalGrade: null, resolvedOn: null };
};

/**
 * Cambia el docente asignado o las observaciones (conducción) y registra las instancias (el docente asignado o la
 * conducción). El estado se calcula solo con las notas cargadas.
 */
// PATCH /pending-subjects/:id
export const updatePending = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const body = req.body as z.infer<typeof updatePendingBody>;
  const row = (await PendingSubject.findOne({ where: { id: req.params.id, schoolId: session.schoolId }, include: pendingInclude })) as PendingRow | null;
  if (!row) throw notFound();
  const levelId = (row.Subject?.levelId as number | undefined) ?? null;
  const access = pendingAccess(session, { teacherId: (row.teacherId as number | null) ?? null, levelId });
  if (!access.canView) throw forbidden('Esta materia pendiente no está a tu cargo.');
  const before = { teacherId: row.teacherId ?? null, notes: row.notes, status: row.status, finalGrade: row.finalGrade, instances: row.instances };
  const values: Partial<Pick<PendingSubject, 'teacherId' | 'notes' | 'instances' | 'status' | 'finalGrade' | 'resolvedOn'>> = {};

  if (body.teacherId !== undefined || body.notes !== undefined) {
    if (!access.canManage) throw forbidden('El docente y las observaciones los define la conducción del nivel.');
    if (body.teacherId) await assertStaffMember(session.schoolId, body.teacherId);
    if (body.teacherId !== undefined) values.teacherId = body.teacherId;
    if (body.notes !== undefined) values.notes = body.notes || null;
  }
  if (body.instances !== undefined) {
    if (!access.canRecord) throw forbidden('Las instancias las carga el docente asignado o la conducción.');
    const level = levelId ? await Level.findByPk(levelId, { attributes: ['settings'] }) : null;
    if (!level) throw badRequest('La materia ya no pertenece a un nivel del colegio.');
    const { numericMin, numericMax, passingGrade } = level.settings;
    if (new Set(body.instances.map((i) => i.id)).size !== body.instances.length) throw badRequest('Hay dos instancias con el mismo identificador.');
    for (const i of body.instances) {
      if (typeof i.grade === 'number' && (i.grade < numericMin || i.grade > numericMax)) throw badRequest(`Nota fuera de rango (${numericMin} a ${numericMax}, o ${PENDING_IN_PROGRESS}).`);
    }
    const instances: PendingInstance[] = [...body.instances].sort((a, b) => a.date.localeCompare(b.date)).map((i) => ({ id: i.id, date: i.date, label: i.label, grade: i.grade, note: i.note?.trim() || null }));
    Object.assign(values, { instances, ...resolveStatus(instances, passingGrade) });
  }
  if (!Object.keys(values).length) return res.json({ id: row.id, status: row.status });
  await row.update({ ...values, updatedById: session.userId });
  await audit({ schoolId: session.schoolId, userId: session.userId, entity: 'PendingSubject', entityId: row.id, action: 'update', before, after: { teacherId: row.teacherId ?? null, notes: row.notes, status: row.status, finalGrade: row.finalGrade, instances: row.instances } });
  res.json({ id: row.id, status: row.status, finalGrade: row.finalGrade });
});

/** Quita una pendiente cargada por error. Con instancias registradas no se borra: es parte del legajo. */
// DELETE /pending-subjects/:id
export const deletePending = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const row = (await PendingSubject.findOne({ where: { id: req.params.id, schoolId: session.schoolId }, include: [{ model: Subject, attributes: ['levelId'] }] })) as PendingRow | null;
  if (!row) throw notFound();
  if (!pendingAccess(session, { teacherId: null, levelId: (row.Subject?.levelId as number | undefined) ?? null }).canManage) throw forbidden('Esa materia es de un nivel que no está a tu cargo.');
  if (row.instances.length) throw badRequest('Ya tiene instancias cargadas: queda en el legajo. Si fue un error, borrá primero las instancias.');
  await audit({ schoolId: session.schoolId, userId: session.userId, entity: 'PendingSubject', entityId: row.id, action: 'delete', before: { studentId: row.studentId, subject: row.subjectName, originYearId: row.originYearId } });
  await row.destroy();
  res.status(204).end();
});
