/** Reglas del POE que no dependen de la base: quién puede cargar y qué se guarda. */
import { TeachingAssignment, type Division } from '../models';
import { Entity, Action } from '../constants/permissions';
import { POE_IN_PROGRESS, PoeBlock, PoeClass, PoeMark } from '../constants/poe';
import type { LevelSettings } from '../constants/school';
import { badRequest } from '../lib/http';
import { todayLocal } from '../lib/cycles';
import { canSeeDivision, SchoolSession } from './schoolSession';

/**
 * Curso dentro del alcance, también si es de un ciclo anterior: el POE de febrero se toma cuando el colegio ya
 * puede haber abierto el ciclo nuevo, y el alcance de la sesión solo trae los cursos del ciclo vigente.
 */
const inScope = (session: SchoolSession, division: Division) => {
  if (session.schoolWide || canSeeDivision(session, division.id)) return true;
  // Con un nivel elegido en el selector, scope.levelIds es ese nivel y no los que tiene a cargo.
  const ownLevels = session.activeLevelId ? session.courseLevelIds : session.scope.levelIds;
  return ownLevels.includes(division.levelId as number);
};

/** Qué puede hacer la persona con la planilla de una materia. El docente entra por dictarla, sea del ciclo que sea. */
export const poeAccess = async (session: SchoolSession, division: Division, subjectId: number) => {
  const visible = inScope(session, division);
  const teaches = !!(await TeachingAssignment.count({ where: { divisionId: division.id, subjectId, teacherId: session.userId } }));
  return {
    canRead: teaches || (visible && session.can(Entity.GRADES, Action.READ)),
    canWrite: (teaches && session.can(Entity.GRADES, Action.UPDATE)) || (visible && session.can(Entity.GRADES, Action.UPDATE_ANY)),
  };
};

/** Las fichas reúnen las notas de todas las materias: mismo permiso que los boletines del curso. */
export const canPrintCards = (session: SchoolSession, division: Division) => session.can(Entity.GRADES, Action.READ) && inScope(session, division);

/** Los días de clase en orden y sin fechas repetidas. */
export const normalizeClasses = (classes: PoeClass[]): PoeClass[] => {
  if (new Set(classes.map((c) => c.date)).size !== classes.length) throw badRequest('Hay dos clases con la misma fecha: si ese día hubo más horas, sumalas en la misma clase.');
  if (new Set(classes.map((c) => c.id)).size !== classes.length) throw badRequest('Hay dos clases con el mismo identificador.');
  return [...classes].sort((a, b) => a.date.localeCompare(b.date));
};

/** Faltar todas las horas es estar ausente; faltar ninguna, presente. */
const normalizeMark = (mark: PoeMark, hours: number): PoeMark => {
  if (typeof mark !== 'number') return mark;
  if (mark <= 0) return 'P';
  return mark >= hours ? 'A' : mark;
};

/** Deja solo marcas de clases que existen, valida la nota con la escala del nivel y completa la fecha de la calificación. */
export const normalizeBlock = (block: PoeBlock, classes: PoeClass[], settings: Pick<LevelSettings, 'numericMin' | 'numericMax'>): PoeBlock => {
  const attendance: Record<string, PoeMark> = {};
  for (const c of classes) if (block.attendance[c.id] !== undefined) attendance[c.id] = normalizeMark(block.attendance[c.id], c.hours);
  const { grade } = block;
  if (typeof grade === 'number' && (grade < settings.numericMin || grade > settings.numericMax))
    throw badRequest(`Nota fuera de rango (${settings.numericMin} a ${settings.numericMax}, o ${POE_IN_PROGRESS}).`);
  return { attendance, grade, gradedOn: grade === null ? null : (block.gradedOn ?? todayLocal()) };
};

export const isBlank = (block?: PoeBlock) => !block || (block.grade === null && !Object.keys(block.attendance).length);

/** Aprobó la materia en alguna de las instancias. */
export const isApproved = (blocks: Partial<Record<string, PoeBlock>>, passingGrade: number) =>
  Object.values(blocks).some((b) => typeof b?.grade === 'number' && b.grade >= passingGrade);
