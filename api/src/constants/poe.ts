/**
 * POE: Período de Orientación y Evaluación a estudiantes (diciembre y febrero).
 * Espejo de client/src/school/poe.ts.
 */
import type { LevelType } from './school';

/** Instancias del POE, en el orden en que van en la planilla. */
export const POE_INSTANCES = ['DICIEMBRE', 'FEBRERO'] as const;
export type PoeInstance = (typeof POE_INSTANCES)[number];

/** Niveles que tienen POE (espacios curriculares con calificación y acreditación por materia). */
export const POE_LEVEL_TYPES: LevelType[] = ['SECUNDARIO'];

/** "En proceso": todavía no acreditó la materia. */
export const POE_IN_PROGRESS = 'EP';

/** Tope de horas cátedra (40 min) en un mismo día. */
export const POE_MAX_HOURS = 10;

/** Un día de clase del período, con sus horas cátedra de 40 minutos. */
export interface PoeClass {
  id: string;
  date: string;
  hours: number;
}

/** P: presente · A: ausente todo el día · número: cuántas horas faltó (la "2A" de la planilla en papel). */
export type PoeMark = 'P' | 'A' | number;

/** Lo que se carga de un estudiante en una instancia. Una clase sin marca es "sin dato" y no cuenta para el porcentaje. */
export interface PoeBlock {
  attendance: Record<string, PoeMark>;
  grade: typeof POE_IN_PROGRESS | number | null;
  gradedOn: string | null;
}
