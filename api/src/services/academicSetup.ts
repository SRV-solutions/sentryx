import { Op, Transaction } from 'sequelize';
import { Level, Division, Subject, GradingPeriod, Grade, ReportCardPublication, AcademicYear, TeachingAssignment, sequelize } from '../models';
import { LevelType, PeriodKind, gradingModeOf, kindsForMode } from '../constants/school';
import { badRequest, conflict } from '../lib/http';
import { isRegularPeriod } from '../models/school/academics';

/**
 * CONFIGURACIÓN ACADÉMICA
 *  - Estructura por defecto para un colegio nuevo (salas, grados, años y materias).
 *  - Esquema de evaluación (trimestral / bimestral) con fechas, aplicable a todos los niveles.
 *  - Copia de la estructura de un ciclo al siguiente (para la promoción anual).
 */

// ---------------- Estructura por defecto ----------------

export interface DefaultStructureOptions {
  /** Años de Primaria: 7 en CABA y las jurisdicciones "7+5"; 6 en Provincia de Buenos Aires y las "6+6". */
  primaryYears: 6 | 7;
  /** Años de Secundaria: 5 (7+5) o 6 (6+6); la técnica suma uno (6 o 7). */
  secondaryYears: 5 | 6 | 7;
  /** Salas de Inicial a crear (2 a 5 años). Por defecto 3, 4 y 5. */
  initialRooms?: number[];
  /** Secciones por grado, ej: ['A'] o ['A', 'B']. Una sola sección no agrega letra al nombre. */
  sections: string[];
  shift: string;
  createSubjects: boolean;
  /** Solo estos niveles (por defecto, todos los del colegio). */
  levelIds?: number[];
}

/** Cursos por nivel: [nombre base, año/grado]. El año ordena la promoción (Sala de 5 → 1º grado). */
const divisionTemplates = (type: LevelType, options: DefaultStructureOptions): Array<[string, number]> => {
  if (type === 'INICIAL') return [...new Set(options.initialRooms?.length ? options.initialRooms : [3, 4, 5])].sort().map((n) => [`Sala de ${n}`, n] as [string, number]);
  if (type === 'PRIMARIO') return Array.from({ length: options.primaryYears }, (_, i) => [`${i + 1}º grado`, i + 1]);
  return Array.from({ length: options.secondaryYears }, (_, i) => [`${i + 1}º año`, i + 1]);
};

export const DEFAULT_SUBJECTS: Record<LevelType, string[]> = {
  INICIAL: ['Sala'],
  PRIMARIO: ['Prácticas del Lenguaje', 'Matemática', 'Ciencias Naturales', 'Ciencias Sociales', 'Inglés', 'Educación Física', 'Educación Artística'],
  SECUNDARIO: ['Lengua y Literatura', 'Matemática', 'Historia', 'Geografía', 'Biología', 'Físico-Química', 'Inglés', 'Educación Física', 'Construcción de Ciudadanía'],
};

/** Crea las salas, grados y años que falten (no duplica ni toca los existentes). */
export const createDefaultStructure = async (schoolId: number, academicYearId: number, options: DefaultStructureOptions) =>
  sequelize.transaction(async (transaction) => {
    const levels = await Level.findAll({ where: { schoolId, ...(options.levelIds?.length ? { id: options.levelIds } : {}) }, transaction });
    const existing = new Set(
      (await Division.findAll({ where: { schoolId, academicYearId }, attributes: ['levelId', 'name'], raw: true, transaction })).map((d) => `${d.levelId}:${d.name.toLowerCase()}`)
    );
    const sections = options.sections.length ? options.sections : ['A'];
    const created: string[] = [];
    let subjectsCreated = 0;
    for (const level of levels) {
      for (const [baseName, gradeYear] of divisionTemplates(level.type, options)) {
        for (const section of sections) {
          const name = sections.length > 1 ? `${baseName} ${section}` : baseName;
          if (existing.has(`${level.id}:${name.toLowerCase()}`)) continue;
          await Division.create(
            { schoolId, levelId: level.id, academicYearId, name, gradeYear, section: sections.length > 1 ? section : null, shift: options.shift },
            { transaction }
          );
          created.push(`${level.name} · ${name}`);
        }
      }
      if (options.createSubjects) {
        const ownSubjects = new Set((await Subject.findAll({ where: { levelId: level.id }, attributes: ['name'], raw: true, transaction })).map((s) => s.name.toLowerCase()));
        for (const name of DEFAULT_SUBJECTS[level.type]) {
          if (ownSubjects.has(name.toLowerCase())) continue;
          await Subject.create({ schoolId, levelId: level.id, name, code: null, gradeYear: null } as never, { transaction });
          subjectsCreated++;
        }
      }
    }
    return { divisionsCreated: created.length, divisions: created, subjectsCreated };
  });

/** Copia los cursos de un ciclo a otro (mismos nombres, niveles y turnos). Opcional: también los docentes asignados. */
export const copyDivisionsToYear = async (schoolId: number, fromYearId: number, toYearId: number, copyAssignments: boolean, transaction?: Transaction) => {
  const [source, target] = await Promise.all([
    Division.findAll({ where: { schoolId, academicYearId: fromYearId }, transaction }),
    Division.findAll({ where: { schoolId, academicYearId: toYearId }, attributes: ['levelId', 'name'], raw: true, transaction }),
  ]);
  const existing = new Set(target.map((d) => `${d.levelId}:${d.name.toLowerCase()}`));
  let created = 0;
  for (const division of source) {
    if (existing.has(`${division.levelId}:${division.name.toLowerCase()}`)) continue;
    const copy = await Division.create(
      // Con los docentes copiados, la docente a cargo del curso también sigue (se puede cambiar después).
      { schoolId, levelId: division.levelId, academicYearId: toYearId, name: division.name, gradeYear: division.gradeYear, section: division.section, shift: division.shift, homeroomTeacherId: copyAssignments ? division.homeroomTeacherId : null },
      { transaction }
    );
    created++;
    if (copyAssignments) {
      const assignments = await TeachingAssignment.findAll({ where: { divisionId: division.id }, transaction });
      if (assignments.length) {
        await TeachingAssignment.bulkCreate(
          assignments.map((a) => ({ schoolId, divisionId: copy.id, subjectId: a.subjectId as number, teacherId: a.teacherId as number })),
          { transaction, ignoreDuplicates: true }
        );
      }
    }
  }
  return created;
};

// ---------------- Esquema de evaluación ----------------

export const GRADING_SCHEMES = ['TRIMESTRAL', 'BIMESTRAL'] as const;
export type GradingScheme = (typeof GRADING_SCHEMES)[number];

interface PeriodSpec {
  name: string;
  groupName: string | null;
  kind: PeriodKind;
}

/** Períodos de cada nivel según el esquema. Secundario bimestral: 1º bimestre de cada cuatrimestre conceptual, 2º numérico. */
/** Nombres según nivel/esquema; tipo de nota según el modo de calificación del nivel. */
export const periodsFor = (level: { type: LevelType; settings: Level['settings'] }, scheme: GradingScheme): PeriodSpec[] => {
  const count = scheme === 'TRIMESTRAL' ? 3 : 4;
  const kinds = kindsForMode(gradingModeOf(level), count);
  if (level.type === 'INICIAL') return kinds.map((kind, i) => ({ name: `${i + 1}º Informe`, groupName: null, kind }));
  if (level.type === 'PRIMARIO' || scheme === 'TRIMESTRAL') return kinds.map((kind, i) => ({ name: `${i + 1}º ${scheme === 'TRIMESTRAL' ? 'Trimestre' : 'Bimestre'}`, groupName: null, kind }));
  // Secundario bimestral: agrupado por cuatrimestre (habilita la nota de cuatrimestre).
  return kinds.map((kind, i) => ({ name: `${i + 1}º Bimestre`, groupName: i < 2 ? '1º Cuatrimestre' : '2º Cuatrimestre', kind }));
};

export interface DateRange {
  startDate: string;
  endDate: string;
}

const assertRanges = (ranges: DateRange[], expected: number) => {
  if (ranges.length !== expected) throw badRequest(`El esquema necesita ${expected} rangos de fechas (uno por período).`);
  ranges.forEach((range, i) => {
    if (range.startDate > range.endDate) throw badRequest(`Período ${i + 1}: la fecha "desde" es posterior a "hasta".`);
    if (i > 0 && range.startDate <= ranges[i - 1].endDate) throw badRequest(`Período ${i + 1}: se superpone con el anterior.`);
  });
};

/**
 * Aplica el esquema y las fechas a los niveles elegidos del ciclo.
 *  - Si un nivel ya tiene la misma cantidad de períodos, se actualizan nombres y fechas (las notas se conservan;
 *    el tipo de nota solo cambia si el período todavía no tiene notas cargadas).
 *  - Si la cantidad cambia, se rearma el esquema solo cuando el nivel no tiene notas ni boletines publicados.
 */
export const applyGradingScheme = async (schoolId: number, academicYearId: number, scheme: GradingScheme, ranges: DateRange[], levelIds?: number[]) => {
  const expected = scheme === 'TRIMESTRAL' ? 3 : 4;
  assertRanges(ranges, expected);
  const year = await AcademicYear.findOne({ where: { id: academicYearId, schoolId } });
  if (!year) throw badRequest('Ciclo lectivo inexistente.');
  const levels = await Level.findAll({ where: { schoolId, ...(levelIds?.length ? { id: levelIds } : {}) } });
  const summary: Array<{ level: string; result: 'actualizado' | 'rearmado' }> = [];

  await sequelize.transaction(async (transaction) => {
    for (const level of levels) {
      const specs = periodsFor(level, scheme);
      const all = await GradingPeriod.findAll({ where: { levelId: level.id, academicYearId }, order: [['order', 'ASC']], transaction });
      // El esquema son los períodos comunes: las notas de cuatrimestre y la nota final no cuentan para la cantidad.
      const periods = all.filter(isRegularPeriod);
      const finalPeriod = all.find((p) => p.isFinal);
      const periodIds = all.map((p) => p.id);
      const gradedPeriodIds = new Set(
        periodIds.length ? (await Grade.findAll({ where: { periodId: periodIds }, attributes: ['periodId'], group: ['periodId'], raw: true, transaction })).map((g) => g.periodId as number) : []
      );

      if (periods.length === specs.length) {
        for (const [i, period] of periods.entries()) {
          await period.update(
            {
              name: specs[i].name,
              groupName: specs[i].groupName,
              kind: gradedPeriodIds.has(period.id) ? period.kind : specs[i].kind,
              startDate: ranges[i].startDate,
              endDate: ranges[i].endDate,
            },
            { transaction }
          );
        }
        // La nota de cuatrimestre abarca las fechas nuevas de sus bimestres.
        for (const closing of all.filter((p) => p.summaryOf)) {
          const members = periods.filter((p) => p.groupName === closing.summaryOf);
          if (members.length) await closing.update({ startDate: members.map((m) => m.startDate).filter(Boolean).sort()[0] ?? null, endDate: members.map((m) => m.endDate).filter(Boolean).sort().reverse()[0] ?? null }, { transaction });
        }
        summary.push({ level: level.name, result: 'actualizado' });
        continue;
      }

      const published = periodIds.length ? await ReportCardPublication.count({ where: { periodId: periodIds }, transaction }) : 0;
      if (gradedPeriodIds.size || published) {
        throw conflict(`${level.name} ya tiene notas o boletines en el esquema actual (${periods.length} períodos). Solo se pueden cambiar las fechas, no la cantidad de períodos.`);
      }
      // Períodos vacíos (sin notas ni publicaciones): se reemplazan por los del esquema nuevo.
      if (periodIds.length) await GradingPeriod.destroy({ where: { id: periodIds }, transaction });
      await GradingPeriod.bulkCreate(
        specs.map((spec, i) => ({
          schoolId,
          levelId: level.id,
          academicYearId,
          name: spec.name,
          groupName: spec.groupName,
          kind: spec.kind,
          order: i + 1,
          startDate: ranges[i].startDate,
          endDate: ranges[i].endDate,
          closedAt: null,
        })),
        { transaction }
      );
      // Si el nivel tenía nota final a cargo de la docente, se conserva al final del esquema nuevo.
      if (finalPeriod) await addFinalPeriod(level, academicYearId, { kind: finalPeriod.kind, name: finalPeriod.name }, transaction);
      summary.push({ level: level.name, result: 'rearmado' });
    }
  });
  return summary;
};

// ---------------- Nota de cuatrimestre ----------------

/**
 * Agrega la nota de cierre de cada cuatrimestre (un período numérico con `summaryOf`), ubicada justo después de
 * sus bimestres. Sus fechas abarcan el grupo entero (se superponen a propósito). Devuelve los grupos que sumó.
 */
export const addSummaryPeriods = async (schoolId: number, levelId: number, academicYearId: number) => {
  const periods = await GradingPeriod.findAll({ where: { schoolId, levelId, academicYearId }, order: [['order', 'ASC']] });
  // Orden contiguo (1..n) antes de intercalar: si quedó algún hueco, se corrige acá.
  for (const [i, p] of periods.entries()) if (p.order !== i + 1) await p.update({ order: i + 1 });
  const groups = [...new Set(periods.filter((p) => p.groupName && !p.summaryOf && !p.isFinal).map((p) => p.groupName as string))];
  if (!groups.length) throw badRequest('Este nivel no tiene cuatrimestres (los períodos no están agrupados).');
  const created: string[] = [];
  await sequelize.transaction(async (transaction) => {
    for (const group of groups) {
      if (periods.some((p) => p.summaryOf === group)) continue;
      const members = periods.filter((p) => p.groupName === group && !p.summaryOf);
      const last = members[members.length - 1];
      // Deja lugar justo después del último bimestre del grupo (y refleja el corrimiento en memoria para el próximo grupo).
      const after = last.order;
      await GradingPeriod.increment('order', { by: 1, where: { schoolId, levelId, academicYearId, order: { [Op.gt]: after } }, transaction });
      periods.forEach((p) => {
        if (p.order > after) p.order += 1;
      });
      await GradingPeriod.create(
        {
          schoolId,
          levelId,
          academicYearId,
          name: `Nota ${group}`,
          groupName: group,
          kind: 'NUMERIC',
          order: last.order + 1,
          startDate: members.map((m) => m.startDate).filter(Boolean).sort()[0] ?? null,
          endDate: members.map((m) => m.endDate).filter(Boolean).sort().reverse()[0] ?? null,
          closedAt: null,
          summaryOf: group,
        },
        { transaction }
      );
      created.push(group);
    }
  });
  return created;
};

// ---------------- Nota final como valoración integral ----------------

export const FINAL_PERIOD_NAME = 'Nota final';

/**
 * Agrega al nivel la nota final del año que carga la docente (valoración integral, no promedio): un período sin
 * fechas, último en el orden. Por defecto toma el tipo de nota del último período común. Si ya existe, lo devuelve.
 */
export const addFinalPeriod = async (level: Level, academicYearId: number, opts: { kind?: PeriodKind; name?: string } = {}, transaction?: Transaction) => {
  const periods = await GradingPeriod.findAll({ where: { levelId: level.id, academicYearId }, order: [['order', 'ASC']], transaction });
  const existing = periods.find((p) => p.isFinal);
  if (existing) return existing;
  const regular = periods.filter(isRegularPeriod);
  if (!regular.length) throw badRequest(`${level.name} todavía no tiene períodos en este ciclo: primero aplicá un esquema de evaluación.`);
  return GradingPeriod.create(
    {
      schoolId: level.schoolId,
      levelId: level.id,
      academicYearId,
      name: opts.name ?? FINAL_PERIOD_NAME,
      groupName: null,
      kind: opts.kind ?? regular[regular.length - 1].kind,
      order: Math.max(...periods.map((p) => p.order)) + 1,
      startDate: null,
      endDate: null,
      closedAt: null,
      isFinal: true,
    },
    { transaction }
  );
};

/** Fechas sugeridas: reparte el ciclo lectivo en partes iguales. */
export const suggestRanges = (startDate: string, endDate: string, count: number): DateRange[] => {
  const start = new Date(`${startDate}T12:00:00Z`).getTime();
  const end = new Date(`${endDate}T12:00:00Z`).getTime();
  const step = (end - start) / count;
  const day = 86_400_000;
  return Array.from({ length: count }, (_, i) => ({
    startDate: new Date(start + step * i + (i ? day : 0)).toISOString().slice(0, 10),
    endDate: new Date(i === count - 1 ? end : start + step * (i + 1)).toISOString().slice(0, 10),
  }));
};

