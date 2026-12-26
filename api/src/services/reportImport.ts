/**
 * IMPORTACIÓN DE BOLETINES YA EMITIDOS
 * Carga como datos (no como archivos) las notas de cursos de este ciclo o de anteriores y las enlaza a cada alumno.
 *  - Se puede repetir: lo que ya existe se actualiza, no se duplica. Una celda vacía no borra lo cargado.
 *  - No crea cuentas ni familias, no publica períodos y no avisa a nadie: solo lo ve el personal.
 *  - Quien solo figura en un ciclo anterior queda como alumno inactivo, con su historial.
 */
import { Op, Transaction } from 'sequelize';
import { z } from 'zod';
import { AcademicYear, Division, Enrollment, Grade, GradingPeriod, IndicatorGrade, Level, ReportCardPublication, ReportCardTemplate, ReportIndicator, Student, StudentReportData, Subject, sequelize } from '../models';
import type { LevelType } from '../constants/school';
import { badRequest, conflict } from '../lib/http';
import * as V from '../validators/reportImport.validator';

type TemplateInput = z.infer<typeof V.importTemplate.body>;
type CourseInput = z.infer<typeof V.importCourse.body>;

const CHUNK = 2000;
const norm = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const contextOf = async (schoolId: number, type: LevelType, yearNumber: number, transaction: Transaction) => {
  const level = await Level.findOne({ where: { schoolId, type }, transaction });
  if (!level) throw badRequest('El colegio no tiene ese nivel.');
  let year = await AcademicYear.findOne({ where: { schoolId, year: yearNumber }, transaction });
  if (!year) {
    const current = await AcademicYear.findOne({ where: { schoolId, isCurrent: true }, transaction });
    if (current && yearNumber > current.year) throw badRequest(`El ciclo ${yearNumber} todavía no existe en el colegio.`);
    year = await AcademicYear.create({ schoolId, year: yearNumber, startDate: `${yearNumber}-03-01`, endDate: `${yearNumber}-12-20`, isCurrent: false }, { transaction });
  }
  return { level, year };
};

/** Diseño del boletín. El del ciclo actual es el del nivel; el de un ciclo anterior queda aparte, solo para ese ciclo. */
export const importReportTemplate = (schoolId: number, userId: number, input: TemplateInput) =>
  sequelize.transaction(async (transaction) => {
    const { level, year } = await contextOf(schoolId, input.level, input.year, transaction);
    const academicYearId = year.isCurrent ? null : year.id;
    const existing = await ReportCardTemplate.findOne({ where: { levelId: level.id, academicYearId }, transaction });
    if (existing) await existing.update({ config: input.config, updatedById: userId }, { transaction });
    else await ReportCardTemplate.create({ schoolId, levelId: level.id, academicYearId, config: input.config, updatedById: userId }, { transaction });
    if (input.settings && year.isCurrent) await level.update({ settings: { ...level.settings, ...input.settings } }, { transaction });
  });

/** Períodos del nivel en ese ciclo. Los que vienen por defecto se reemplazan solo si nadie cargó nada en ellos. */
const periodsFor = async (level: Level, year: AcademicYear, wanted: CourseInput['periods'], transaction: Transaction) => {
  const existing = await GradingPeriod.findAll({ where: { levelId: level.id, academicYearId: year.id }, order: [['order', 'ASC']], transaction });
  const same = existing.length === wanted.length && existing.every((p, i) => p.name === wanted[i].name && p.kind === wanted[i].kind && (p.summaryOf ?? null) === (wanted[i].summaryOf ?? null) && !!p.isFinal === !!wanted[i].isFinal);
  if (same) return existing;
  if (existing.length) {
    const where = { periodId: existing.map((p) => p.id) };
    const used = (await Grade.count({ where, transaction })) + (await IndicatorGrade.count({ where, transaction })) + (await ReportCardPublication.count({ where, transaction }));
    if (used) throw conflict(`${level.name} ${year.year} ya tiene notas con otros períodos. No se cambió nada.`);
    await GradingPeriod.destroy({ where: { id: where.periodId }, transaction });
  }
  return GradingPeriod.bulkCreate(
    wanted.map((p, i) => ({
      schoolId: level.schoolId, levelId: level.id, academicYearId: year.id, name: p.name, groupName: p.groupName, kind: p.kind, order: i + 1,
      startDate: null, endDate: null, closedAt: year.isCurrent ? null : new Date(`${year.endDate}T12:00:00-03:00`), summaryOf: p.summaryOf ?? null, isFinal: !!p.isFinal,
    })),
    { transaction, returning: true }
  );
};

/** Materias, áreas actitudinales y criterios del curso. Devuelve, por renglón, dónde se guarda su nota. */
const targetsFor = async (level: Level, year: AcademicYear, input: CourseInput, transaction: Transaction) => {
  const base = { schoolId: level.schoolId, levelId: level.id };
  const active = !!year.isCurrent;
  const gradeYear = input.division.gradeYear;
  const subjects = await Subject.findAll({ where: { levelId: level.id }, transaction });
  const indicators = await ReportIndicator.findAll({ where: { levelId: level.id }, order: [['order', 'ASC'], ['id', 'ASC']], transaction });

  const subjectOf = async (name: string) => {
    const same = subjects.filter((s) => norm(s.name) === norm(name));
    const found = same.find((s) => s.gradeYear === gradeYear) ?? same.find((s) => s.gradeYear === null);
    if (found) return active && !found.active ? found.update({ active: true }, { transaction }) : found;
    // Las materias que solo existieron en un ciclo anterior quedan inactivas: no se ofrecen para los cursos de hoy.
    const created = await Subject.create({ ...base, name, code: null, gradeYear: null, active }, { transaction });
    subjects.push(created);
    return created;
  };
  /** El mismo criterio puede estar dos veces en una lista: nth dice cuál es. */
  const indicatorOf = async (key: { subjectId: number | null; parentId: number | null; gradeYear: number | null }, text: string, order: number, nth = 0) => {
    const found = indicators.filter((i) => i.subjectId === key.subjectId && i.parentId === key.parentId && i.gradeYear === key.gradeYear && norm(i.text) === norm(text))[nth];
    // El repetido queda inactivo: sale en los boletines que lo tienen valorado y no se ofrece para cargar.
    if (found) return active && !nth && !found.active ? found.update({ active: true }, { transaction }) : found;
    const created = await ReportIndicator.create({ ...base, ...key, text, order, active: active && !nth }, { transaction });
    indicators.push(created);
    return created;
  };

  const seen = new Map<string, number>();
  const orders = new Map<string, number>();
  const next = (key: string) => (orders.set(key, (orders.get(key) ?? -1) + 1), orders.get(key)!);
  const targets: Array<{ subjectId: number } | { indicatorId: number }> = [];
  for (const row of input.rows) {
    const owner = row.attitudinal ? await indicatorOf({ subjectId: null, parentId: null, gradeYear: null }, row.area, row.text === null ? next('areas') : 0) : await subjectOf(row.area);
    if (row.text === null) {
      targets.push(row.attitudinal ? { indicatorId: owner.id } : { subjectId: owner.id });
      continue;
    }
    const key = `${row.attitudinal ? 'a' : 's'}${owner.id}`;
    const repeated = `${key}:${norm(row.text)}`;
    const nth = seen.get(repeated) ?? 0;
    seen.set(repeated, nth + 1);
    const where = { subjectId: row.attitudinal ? null : owner.id, parentId: row.attitudinal ? owner.id : null, gradeYear };
    targets.push({ indicatorId: (await indicatorOf(where, row.text, next(key), nth)).id });
  }
  return targets;
};

export const importReportCourse = (schoolId: number, userId: number, input: CourseInput) =>
  sequelize.transaction(async (transaction) => {
    const dnis = input.students.flatMap((s) => s.dni ?? []);
    if (new Set(dnis).size !== dnis.length) throw badRequest('Hay dos alumnos con el mismo DNI en el curso.');
    const { level, year } = await contextOf(schoolId, input.level, input.year, transaction);
    const isCurrent = !!year.isCurrent;
    const periods = await periodsFor(level, year, input.periods, transaction);
    const [division] = await Division.findOrCreate({
      where: { schoolId, levelId: level.id, academicYearId: year.id, name: input.division.name },
      defaults: { schoolId, levelId: level.id, academicYearId: year.id, ...input.division },
      transaction,
    });
    if (division.gradeYear !== input.division.gradeYear) throw conflict(`El curso ${division.name} ya existe en ${year.year} y es de otro año.`);
    const targets = await targetsFor(level, year, input, transaction);

    // Alumnos: por DNI; sin DNI, por nombre y apellido si hay uno solo.
    const byDni = new Map((await Student.findAll({ where: { schoolId, dni: { [Op.in]: dnis } }, transaction })).map((s) => [s.dni, s]));
    const people = input.students.some((s) => !s.dni) ? await Student.findAll({ where: { schoolId }, transaction }) : [];
    const grades: Array<Record<string, unknown>> = [];
    const valuations: Array<Record<string, unknown>> = [];
    let created = 0;
    for (const s of input.students) {
      const namesakes = s.dni ? [] : people.filter((p) => norm(`${p.lastName} ${p.firstName}`) === norm(`${s.lastName} ${s.firstName}`));
      if (namesakes.length > 1) throw conflict(`Hay más de un alumno llamado ${s.lastName}, ${s.firstName} y su boletín no tiene DNI.`);
      let student = s.dni ? byDni.get(s.dni) : namesakes[0];
      if (!student) {
        student = await Student.create({ schoolId, firstName: s.firstName, lastName: s.lastName, dni: s.dni, birthDate: null, photoUrl: null, notes: null, active: isCurrent }, { transaction });
        created++;
      }
      const enrollment = await Enrollment.findOne({ where: { studentId: student.id, academicYearId: year.id }, transaction });
      if (enrollment && enrollment.divisionId !== division.id) throw conflict(`${s.lastName}, ${s.firstName} ya está en otro curso de ${year.year}.`);
      if (!enrollment) {
        await Enrollment.create({ studentId: student.id, divisionId: division.id, academicYearId: year.id, status: isCurrent ? 'ACTIVE' : 'COMPLETED' }, { transaction });
        // Estaba solo en el historial y cursa este año.
        if (isCurrent && !student.active && !student.leftAt) await student.update({ active: true }, { transaction });
      }

      s.values.forEach((cells, r) =>
        cells.forEach((value, p) => {
          if (value === null) return;
          const cell = { schoolId, studentId: student!.id, divisionId: division.id, periodId: periods[p].id, numericValue: typeof value === 'number' ? value : null, conceptualValue: typeof value === 'string' ? value : null, updatedById: userId };
          const target = targets[r];
          if ('subjectId' in target) grades.push({ ...cell, subjectId: target.subjectId, narrative: null, observation: null });
          else valuations.push({ ...cell, indicatorId: target.indicatorId });
        })
      );

      const absences = s.absences ? Object.fromEntries(s.absences.flatMap((n, p) => (n === null ? [] : [[String(periods[p].id), n]]))) : null;
      const general = Object.fromEntries(Object.entries(s.general).filter(([, v]) => v !== ''));
      const data = await StudentReportData.findOne({ where: { studentId: student.id, academicYearId: year.id }, transaction });
      if (data) await data.update({ general: { ...data.general, ...general }, ...(absences ? { absences } : {}), updatedById: userId }, { transaction });
      else await StudentReportData.create({ schoolId, studentId: student.id, academicYearId: year.id, general, ppiSubjectIds: [], absences, updatedById: userId }, { transaction });
    }

    const updateOnDuplicate = ['numericValue', 'conceptualValue', 'updatedById', 'updatedAt'];
    for (let i = 0; i < grades.length; i += CHUNK) await Grade.bulkCreate(grades.slice(i, i + CHUNK) as never[], { updateOnDuplicate: updateOnDuplicate as never[], returning: false, transaction });
    for (let i = 0; i < valuations.length; i += CHUNK) await IndicatorGrade.bulkCreate(valuations.slice(i, i + CHUNK) as never[], { updateOnDuplicate: updateOnDuplicate as never[], returning: false, transaction });
    return { divisionId: division.id, division: division.name, students: input.students.length, created, grades: grades.length, valuations: valuations.length };
  });
