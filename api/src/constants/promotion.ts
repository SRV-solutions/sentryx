/**
 * Cierre de año: OK docente (Inicial y Primario), reglas de promoción (Secundario) y materias pendientes.
 * Espejo de client/src/school/promotion.ts.
 */
import type { LevelType } from './school';

/** Niveles donde la docente del curso propone quién pasa y quién repite antes de que la conducción aplique la promoción. */
export const PROPOSAL_LEVEL_TYPES: LevelType[] = ['INICIAL', 'PRIMARIO'];

/**
 * Lo que propone la docente por alumno. PASSES: sigue su recorrido (promueve al año siguiente o egresa, según el curso).
 * REPEATS: vuelve a cursar el mismo año (permanece).
 */
export const PROPOSAL_OUTCOMES = ['PASSES', 'REPEATS'] as const;
export type ProposalOutcome = (typeof PROPOSAL_OUTCOMES)[number];

/** Estado de una materia pendiente (promoción acompañada / previa). */
export const PENDING_STATUSES = ['PENDING', 'APPROVED'] as const;
export type PendingStatus = (typeof PENDING_STATUSES)[number];

/** "En proceso": rindió y todavía no aprobó. */
export const PENDING_IN_PROGRESS = 'EP';

/** Cada vez que el estudiante rinde o entrega algo de la materia pendiente. */
export interface PendingInstance {
  id: string;
  date: string;
  /** Qué fue: "Mesa de julio", "Trabajo práctico 2", "Encuentro de acompañamiento"… */
  label: string;
  grade: typeof PENDING_IN_PROGRESS | number | null;
  note: string | null;
}

export const PENDING_MAX_INSTANCES = 40;

/** Cómo quedó una materia al cierre del año. */
export type SubjectClosing =
  | 'APPROVED' // aprobó con la nota final
  | 'APPROVED_POE' // aprobó en diciembre o febrero
  | 'FAILED' // nota final por debajo de la aprobación
  | 'FAILED_POE' // fue al POE y no aprobó
  | 'MISSING'; // sin nota final: no se puede saber
