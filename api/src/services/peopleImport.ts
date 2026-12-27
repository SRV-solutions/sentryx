/**
 * IMPORTACIÓN DE PERSONAS
 * Alumnos, personal y familias que un colegio trae de otra plataforma (solo el equipo de Sentryx).
 *  - No manda mails ni avisos, y las contraseñas temporales no se devuelven: el acceso se entrega después, persona por persona.
 *  - Se puede repetir: cada uno se identifica por DNI (o email) y no se duplica. Una fila con error no frena al resto.
 *  - Los cursos de cada docente son los del ciclo actual; cada año se asignan de nuevo.
 */
import { Op, Transaction } from 'sequelize';
import { z } from 'zod';
import { AcademicYear, Division, Enrollment, Level, Student, StudentGuardian, Subject, TeachingAssignment, UserRole, sequelize } from '../models';
import type { LevelType } from '../constants/school';
import { RoleCode, SchoolRole } from '../constants/roles';
import { HttpError, badRequest, conflict } from '../lib/http';
import { findOrCreatePerson } from './accounts';
import { ensureStudentAccount } from './studentAccounts';
import * as V from '../validators/peopleImport.validator';

type Input = z.infer<typeof V.importPeople.body>;
type StudentRow = Input['students'][number];
type StaffRow = Input['staff'][number];
type GuardianRow = Input['guardians'][number];
interface Context { schoolId: number; actorId: number; year: AcademicYear; levels: Map<LevelType, Level> }

const norm = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const levelOf = (ctx: Context, type: LevelType) => {
  const level = ctx.levels.get(type);
  if (!level) throw badRequest('El colegio no tiene ese nivel.');
  return level;
};

const importStudent = async (ctx: Context, row: StudentRow, transaction: Transaction) => {
  const { schoolId, year } = ctx;
  let student = row.dni ? await Student.findOne({ where: { schoolId, dni: row.dni }, transaction }) : null;
  if (!student) {
    // Su boletín pudo haberse cargado sin DNI: se completa.
    const same = (await Student.findAll({ where: { schoolId, dni: null }, transaction })).filter((s) => norm(`${s.lastName} ${s.firstName}`) === norm(`${row.lastName} ${row.firstName}`));
    if (same.length > 1) throw conflict('hay más de un alumno con ese nombre y sin DNI.');
    if (same.length) student = await same[0].update({ dni: row.dni }, { transaction });
  }
  const created = !student;
  if (!student) {
    student = await Student.create({ schoolId, firstName: row.firstName, lastName: row.lastName, dni: row.dni, birthDate: null, photoUrl: null, notes: null, active: !!row.division }, { transaction });
  }
  if (!row.division) return created;

  const level = levelOf(ctx, row.division.level);
  const { level: _type, ...course } = row.division;
  const base = { schoolId, levelId: level.id, academicYearId: year.id };
  const [division] = await Division.findOrCreate({ where: { ...base, name: course.name }, defaults: { ...base, ...course }, transaction });
  const [enrollment] = await Enrollment.findOrCreate({
    where: { studentId: student.id, academicYearId: year.id },
    defaults: { studentId: student.id, academicYearId: year.id, divisionId: division.id, status: 'ACTIVE' },
    transaction,
  });
  if (enrollment.divisionId !== division.id) throw conflict('ya está en otro curso de este ciclo.');
  if (!student.active && !student.leftAt) await student.update({ active: true }, { transaction });
  if (row.account) {
    const account = await ensureStudentAccount({ schoolId, actorUserId: ctx.actorId, student, transaction, divisionId: division.id });
    if (account.status === 'skipped') throw badRequest(`no se pudo crear su cuenta: ${account.reason}`);
  }
  return created;
};

const importStaffMember = async (ctx: Context, row: StaffRow, transaction: Transaction) => {
  const { schoolId, year } = ctx;
  const { user, created } = await findOrCreatePerson(row, transaction);
  for (const r of row.roles) {
    const levelId = r.level ? levelOf(ctx, r.level).id : null;
    const role = r.role as SchoolRole;
    // Un rol dado de baja por el colegio no se reactiva al repetir la carga.
    await UserRole.findOrCreate({ where: { userId: user.id, schoolId, role, levelId }, defaults: { userId: user.id, schoolId, role, levelId, title: r.title }, transaction });
  }
  for (const c of row.courses) {
    const level = levelOf(ctx, c.level);
    const division = await Division.findOne({ where: { schoolId, levelId: level.id, academicYearId: year.id, name: c.name }, transaction });
    if (!division) throw badRequest(`el curso ${c.name} no existe en ${year.year}.`);
    const subjects = await Subject.findAll({ where: { levelId: level.id, active: true, gradeYear: { [Op.or]: [null, division.gradeYear] } } as never, transaction });
    for (const wanted of c.subjects) {
      const same = subjects.filter((s) => norm(s.name) === norm(wanted));
      const subject = same.find((s) => s.gradeYear !== null) ?? same[0];
      if (!subject) throw badRequest(`la materia ${wanted} no existe en ${c.name}.`);
      const key = { divisionId: division.id, subjectId: subject.id, teacherId: user.id };
      await TeachingAssignment.findOrCreate({ where: key, defaults: { schoolId, ...key }, transaction });
    }
    if (c.homeroom && !division.homeroomTeacherId) await division.update({ homeroomTeacherId: user.id }, { transaction });
  }
  return created;
};

const importGuardian = async (ctx: Context, row: GuardianRow, transaction: Transaction) => {
  const { schoolId } = ctx;
  const children = row.children.length ? await Student.findAll({ where: { schoolId, dni: row.children }, transaction }) : [];
  const missing = row.children.filter((dni) => !children.some((s) => s.dni === dni));
  if (missing.length) throw badRequest(`${missing.length === 1 ? 'uno de sus hijos no está cargado' : `${missing.length} de sus hijos no están cargados`}.`);
  const { user, created } = await findOrCreatePerson(row, transaction);
  await UserRole.findOrCreate({ where: { userId: user.id, schoolId, role: RoleCode.TUTOR }, defaults: { userId: user.id, schoolId, role: RoleCode.TUTOR, levelId: null, title: null }, transaction });
  for (const student of children) {
    if (student.userId === user.id) throw conflict('es la misma cuenta que la del alumno.');
    // unscoped: un vínculo que el colegio dio de baja no se vuelve a crear ni se reactiva.
    if (await StudentGuardian.unscoped().count({ where: { studentId: student.id, userId: user.id }, transaction })) continue;
    const isPrimary = !(await StudentGuardian.count({ where: { studentId: student.id, isPrimary: true }, transaction }));
    await StudentGuardian.create({ studentId: student.id, userId: user.id, relationship: row.relationship, isPrimary }, { transaction });
  }
  return created;
};

export const importPeople = async (schoolId: number, actorId: number, input: Input) => {
  const [year, levels] = await Promise.all([AcademicYear.findOne({ where: { schoolId, isCurrent: true } }), Level.findAll({ where: { schoolId } })]);
  if (!year) throw badRequest('El colegio no tiene un ciclo lectivo actual.');
  const ctx: Context = { schoolId, actorId, year, levels: new Map(levels.map((l) => [l.type as LevelType, l])) };
  const errors: Array<{ name: string; message: string }> = [];
  let created = 0;
  let existing = 0;
  const run = async <T extends { firstName: string; lastName: string }>(rows: T[], save: (ctx: Context, row: T, transaction: Transaction) => Promise<boolean>) => {
    for (const row of rows) {
      try {
        if (await sequelize.transaction((transaction) => save(ctx, row, transaction))) created++;
        else existing++;
      } catch (err) {
        // Dato con problemas: se informa y sigue. Un error de la base sí frena la tanda.
        if (!(err instanceof HttpError)) throw err;
        errors.push({ name: `${row.lastName}, ${row.firstName}`, message: err.message });
      }
    }
  };
  await run(input.students, importStudent);
  await run(input.staff, importStaffMember);
  await run(input.guardians, importGuardian);
  return { created, existing, errors };
};
