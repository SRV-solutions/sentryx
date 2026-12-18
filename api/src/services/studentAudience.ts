/**
 * Destino "por alumnos" (todo el colegio, niveles, cursos o alumnos puntuales) que usan los cobros y las conformidades: a qué
 * alumnos activos del ciclo vigente llega y cómo se nombra. Respeta el alcance de quien lo arma.
 */
import { QueryTypes } from 'sequelize';
import { sequelize } from '../config/database';
import { Level, Division } from '../models';
import { badRequest } from '../lib/http';
import type { SchoolSession } from './schoolSession';

export interface StudentAudience {
  /** STUDENTS: alumnos elegidos uno por uno (ids de alumno). Lo usan los cobros (salidas, campamentos). */
  type: 'SCHOOL' | 'LEVEL' | 'DIVISION' | 'STUDENTS';
  ids: number[];
}

/** Parámetros del alcance para las consultas (:yid y :scopeDivs). */
export const scopeParams = (session: SchoolSession) => ({
  yid: session.academicYearId ?? 0,
  scopeDivs: session.scope.divisionIds.length ? session.scope.divisionIds : [0],
});

/** Alumnos activos con inscripción ACTIVA en el ciclo vigente, dentro del destino y del alcance de la persona. */
export const audienceStudents = async (session: SchoolSession, audience: StudentAudience) => {
  if (!session.academicYearId) throw badRequest('No hay un ciclo lectivo vigente.');
  const filter =
    audience.type === 'LEVEL' ? `AND d."levelId" IN (:ids)` : audience.type === 'DIVISION' ? `AND d.id IN (:ids)` : audience.type === 'STUDENTS' ? `AND s.id IN (:ids)` : '';
  return sequelize.query<{ studentId: number; divisionId: number }>(
    `SELECT s.id AS "studentId", d.id AS "divisionId" FROM "Enrollment" e
       JOIN "Student" s ON s.id = e."studentId" AND s.active AND s."schoolId" = :sid
       JOIN "Division" d ON d.id = e."divisionId" AND d."schoolId" = :sid
      WHERE e."academicYearId" = :yid AND e.status = 'ACTIVE' ${filter}
        ${session.scope.all ? '' : 'AND d.id IN (:scopeDivs)'}`,
    { replacements: { sid: session.schoolId, ids: audience.ids.length ? audience.ids : [0], ...scopeParams(session) }, type: QueryTypes.SELECT }
  );
};

/** "Todo el colegio", "Primario, Secundario" o "1º A, 2º A y 3 más". */
export const audienceLabel = async (schoolId: number, audience: StudentAudience) => {
  if (audience.type === 'SCHOOL') return 'Todo el colegio';
  if (audience.type === 'STUDENTS') return audience.ids.length === 1 ? '1 alumno elegido' : `${audience.ids.length} alumnos elegidos`;
  const names =
    audience.type === 'LEVEL'
      ? (await Level.findAll({ where: { schoolId, id: audience.ids }, attributes: ['name'], order: [['id', 'ASC']] })).map((l) => l.name)
      : (await Division.findAll({ where: { schoolId, id: audience.ids }, attributes: ['name'], order: [['gradeYear', 'ASC'], ['name', 'ASC']] })).map((d) => d.name);
  return names.length > 4 ? `${names.slice(0, 4).join(', ')} y ${names.length - 4} más` : names.join(', ');
};
