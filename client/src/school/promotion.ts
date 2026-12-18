/**
 * Cierre de año: OK docente de promoción (Inicial y Primario) y materias pendientes.
 * Espejo de api/src/constants/promotion.ts.
 */
import type { LevelType } from './types';

/** Lo que propone la docente por alumno: sigue su recorrido (promueve o egresa) o vuelve a cursar el año. */
export type ProposalOutcome = 'PASSES' | 'REPEATS';

export interface ProposalCourse {
  division: { id: number; name: string };
  level: string;
  teacher: { name: string; designated: boolean } | null;
  /** Es la docente a cargo de este curso. */
  isMine: boolean;
  canPropose: boolean;
  students: number;
  proposed: number;
  repeats: number;
  passOutcome: 'PROMOTED' | 'GRADUATED';
}

export interface ProposalSheet {
  year: number | null;
  division: { id: number; name: string };
  level: { name: string; type: LevelType };
  teacher: { id: number; name: string; designated: boolean } | null;
  canEdit: boolean;
  canDesignate: boolean;
  /** Quienes dan clase en el curso (para designar a la docente a cargo). */
  candidates: Array<{ id: number; name: string }>;
  passOutcome: 'PROMOTED' | 'GRADUATED';
  students: Array<{ id: number; firstName: string; lastName: string; outcome: ProposalOutcome | null; note: string | null; by: string | null; at: string | null }>;
}

/** "Promueve" / "Egresa" según el curso; en Inicial no se repite: se permanece en la sala. */
export const passLabel = (passOutcome: 'PROMOTED' | 'GRADUATED') => (passOutcome === 'GRADUATED' ? 'Egresa' : 'Promueve');
export const repeatLabel = (levelType: LevelType) => (levelType === 'INICIAL' ? 'Permanece' : 'Repite');

// ----- Materias pendientes -----

export type PendingStatus = 'PENDING' | 'APPROVED';
/** "En proceso": rindió y todavía no aprobó. */
export const PENDING_IN_PROGRESS = 'EP';

export interface PendingInstance {
  id: string;
  date: string;
  label: string;
  grade: typeof PENDING_IN_PROGRESS | number | null;
  note: string | null;
}

export interface PendingItem {
  id: number;
  student: { id: number; firstName: string; lastName: string; active: boolean };
  /** Curso actual del estudiante (null: egresó o no está inscripto en el ciclo en curso). */
  course: string | null;
  subject: { id: number; name: string; gradeYear: number | null; levelId: number | null };
  originYear: number | null;
  teacher: { id: number; name: string } | null;
  status: PendingStatus;
  finalGrade: number | null;
  resolvedOn: string | null;
  instances: PendingInstance[];
  notes: string | null;
  canManage: boolean;
  canRecord: boolean;
}

export interface PendingList {
  canManage: boolean;
  levels: Array<{ id: number; name: string; numericMin: number; numericMax: number; passingGrade: number }>;
  items: PendingItem[];
}

export interface PendingOptions {
  student: { id: number; firstName: string; lastName: string };
  years: Array<{ yearId: number; year: number; course: string; subjects: Array<{ id: number; name: string }> }>;
}

export const newInstanceId = () => Math.random().toString(36).slice(2, 10);
