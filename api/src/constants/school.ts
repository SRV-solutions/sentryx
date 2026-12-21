/** Dominio escolar: enums y reglas por defecto. Compartido conceptualmente con el cliente (client/src/school/types.ts). */

export const LEVEL_TYPES = ['INICIAL', 'PRIMARIO', 'SECUNDARIO'] as const;
export type LevelType = (typeof LEVEL_TYPES)[number];

/**
 * Tope de años de un nivel. En Argentina cada jurisdicción elige: Primaria de 7 y Secundaria de 5 (Ciudad de
 * Buenos Aires y otras once) o 6 y 6 (Provincia de Buenos Aires y otras once). La secundaria técnica o agraria suma
 * un año: 6 en las primeras, 7 en las segundas. Ningún nivel pasa de 7. Cuántos tiene cada colegio lo definen sus
 * cursos, no esta constante.
 */
export const MAX_GRADE_YEAR = 7;
/** Salas de Inicial que se pueden crear (edad). */
export const INITIAL_ROOMS = [2, 3, 4, 5] as const;
/** "Sala de 4", "3º grado", "6º año". */
export const yearName = (type: LevelType, year: number) => (type === 'INICIAL' ? `Sala de ${year}` : type === 'PRIMARIO' ? `${year}º grado` : `${year}º año`);

// Roles, categorías y permisos: catálogo único en roles.ts.
export {
  SCHOOL_ROLES,
  ROLE_LABELS,
  ROLE_CATEGORY,
  CATEGORIES,
  CATEGORY_LABELS,
  NON_STAFF_ROLES,
  STAFF_ROLES,
  LEADERSHIP_ROLES,
  isStaffRole,
  categoryOf,
} from './roles';
export type { SchoolRole, Category } from './roles';

export const PERIOD_KINDS = ['CONCEPTUAL', 'NUMERIC', 'NARRATIVE'] as const;
export type PeriodKind = (typeof PERIOD_KINDS)[number];

export const ATTENDANCE_STATUSES = ['PRESENTE', 'AUSENTE', 'TARDE', 'RETIRO'] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];

export const ALERT_RULE_TYPES = ['TOTAL', 'CONSECUTIVE', 'PERCENT', 'WINDOW'] as const;
export type AlertRuleType = (typeof ALERT_RULE_TYPES)[number];

export const SEVERITIES = ['INFO', 'WARNING', 'CRITICAL'] as const;
export type Severity = (typeof SEVERITIES)[number];

/**
 * A quién va un comunicado:
 * SCHOOL todos los niveles · LEVEL niveles (ids) · DIVISION cursos (ids) · STUDENTS alumnos elegidos (ids = studentId)
 * GUARDIANS familias elegidas una por una (ids = userId de cada madre/padre/tutor) · STAFF personal (ids = niveles, opcional)
 * USERS personas elegidas una por una (ids = userId: colegas, familias o estudiantes con cuenta).
 */
export const AUDIENCE_TYPES = ['SCHOOL', 'LEVEL', 'DIVISION', 'STUDENTS', 'GUARDIANS', 'STAFF', 'USERS'] as const;
export type AudienceType = (typeof AUDIENCE_TYPES)[number];

/**
 * Para SCHOOL/LEVEL/DIVISION/STUDENTS: a quién de cada alumno le llega. Los estudiantes solo reciben si tienen cuenta
 * (Secundario). Sin valor = FAMILIES (lo que hacían todos los comunicados anteriores).
 */
export const AUDIENCE_TARGETS = ['FAMILIES', 'STUDENTS', 'BOTH'] as const;
export type AudienceTarget = (typeof AUDIENCE_TARGETS)[number];
export const AUDIENCE_TARGET_LABELS: Record<AudienceTarget, string> = { FAMILIES: 'familias', STUDENTS: 'estudiantes', BOTH: 'familias y estudiantes' };

/**
 * Tipo de comunicado (además de la prioridad Normal/Urgente). Ordena la bandeja, define el color y permite filtrar.
 * INSTITUCIONAL novedades generales · ACADEMICO evaluaciones, notas, boletines · AULICO lo del aula/materia (tareas,
 * materiales, "te tomo la semana que viene") · ASISTENCIA faltas y llegadas tarde · CONVIVENCIA disciplinario ·
 * ADMINISTRATIVO cuotas, documentación, trámites · EVENTO actos, salidas, reuniones · CONSULTA lo que escriben
 * familias y estudiantes a la escuela.
 */
export const ANNOUNCEMENT_CATEGORIES = ['INSTITUCIONAL', 'ACADEMICO', 'AULICO', 'ASISTENCIA', 'CONVIVENCIA', 'ADMINISTRATIVO', 'EVENTO', 'CONSULTA'] as const;
export type AnnouncementCategory = (typeof ANNOUNCEMENT_CATEGORIES)[number];
export const ANNOUNCEMENT_CATEGORY_LABELS: Record<AnnouncementCategory, string> = {
  INSTITUCIONAL: 'Institucional',
  ACADEMICO: 'Académico',
  AULICO: 'Áulico',
  ASISTENCIA: 'Asistencia',
  CONVIVENCIA: 'Convivencia',
  ADMINISTRATIVO: 'Administrativo',
  EVENTO: 'Eventos y actos',
  CONSULTA: 'Consulta',
};
/** Lo que pueden elegir familias y estudiantes al escribirle a la escuela. */
export const NON_STAFF_CATEGORIES: AnnouncementCategory[] = ['CONSULTA', 'ACADEMICO', 'ASISTENCIA', 'ADMINISTRATIVO'];

/**
 * Convivencia: tipo de registro en el historial del alumno (Secundario). El historial no se edita ni se borra:
 * un error se corrige con un registro RECTIFICACION que apunta al original (refId).
 * quantity: cantidad de amonestaciones o días de suspensión, según el tipo.
 */
export const CONDUCT_KINDS = ['OBSERVACION', 'LLAMADO_ATENCION', 'APERCIBIMIENTO', 'AMONESTACION', 'SUSPENSION', 'ACTA', 'RECONOCIMIENTO', 'RECTIFICACION'] as const;
export type ConductKind = (typeof CONDUCT_KINDS)[number];
export const CONDUCT_KIND_LABELS: Record<ConductKind, string> = {
  OBSERVACION: 'Observación',
  LLAMADO_ATENCION: 'Llamado de atención',
  APERCIBIMIENTO: 'Apercibimiento',
  AMONESTACION: 'Amonestación',
  SUSPENSION: 'Suspensión',
  ACTA: 'Acta / acuerdo de convivencia',
  RECONOCIMIENTO: 'Reconocimiento',
  RECTIFICACION: 'Rectificación',
};
/** Tipos que llevan cantidad: amonestaciones (cuántas) y suspensión (días). */
export const CONDUCT_KINDS_WITH_QUANTITY: ConductKind[] = ['AMONESTACION', 'SUSPENSION'];

/**
 * Modo de calificación por defecto del nivel (lo define la conducción del nivel; cada período se puede cambiar igual):
 * NUMERIC solo números · CONCEPTUAL solo letras/escala · NARRATIVE informes · MIXED el esquema clásico de Secundario
 * (bimestre impar conceptual, par numérico).
 */
export const GRADING_MODES = ['NUMERIC', 'CONCEPTUAL', 'NARRATIVE', 'MIXED'] as const;
export type GradingMode = (typeof GRADING_MODES)[number];
export const DEFAULT_GRADING_MODE: Record<LevelType, GradingMode> = { INICIAL: 'NARRATIVE', PRIMARIO: 'CONCEPTUAL', SECUNDARIO: 'MIXED' };
export const gradingModeOf = (level: { type: LevelType; settings: { gradingMode?: GradingMode | null } }): GradingMode => level.settings?.gradingMode ?? DEFAULT_GRADING_MODE[level.type];
/** Tipo de nota de cada período según el modo (MIXED alterna conceptual/numérico; con cantidad impar, todo numérico). */
export const kindsForMode = (mode: GradingMode, count: number): PeriodKind[] =>
  Array.from({ length: count }, (_, i) => (mode === 'MIXED' ? (count % 2 === 0 ? (i % 2 === 0 ? 'CONCEPTUAL' : 'NUMERIC') : 'NUMERIC') : mode));

export interface LevelSettings {
  /** Si falta, se usa DEFAULT_GRADING_MODE según el tipo de nivel. */
  gradingMode?: GradingMode;
  conceptualScale: string[];
  numericMin: number;
  numericMax: number;
  passingGrade: number;
  /** Valor de cada tipo de inasistencia en faltas. */
  attendanceWeights: Record<Exclude<AttendanceStatus, 'PRESENTE'>, number>;
  /** Horario del nivel: entrada, duración del módulo y recreos (Administración → Horarios). */
  timetable?: { start?: string; moduleMinutes: number; breaks: Array<{ from: string; minutes: number; shift?: string | null; label?: string }> };
  /** Condiciones para pasar de año (Administración → Calificaciones). Sin esto, el cierre de año no sugiere quién repite. */
  promotion?: PromotionRule;
  /**
   * Nota con la que aprueba quien repite, en las materias que ya había aprobado el año anterior (ej: 4 en vez de 6).
   * Sin valor, aprueba con la misma nota que el resto.
   */
  repeaterPassingGrade?: number | null;
}

/**
 * Regla de promoción del nivel: con cuántas materias sin aprobar se pasa de año.
 * maxPending: tope de materias sin aprobar (ej: 2 → con una tercera, repite). null = sin regla.
 * heavyHours + maxHeavyPending (opcional): de esas, cuántas pueden ser de esa carga horaria semanal o más
 * (ej: heavyHours 4 y maxHeavyPending 1 → con dos materias de 4 horas o más, repite).
 */
export interface PromotionRule {
  maxPending: number | null;
  heavyHours?: number | null;
  maxHeavyPending?: number | null;
}

export const DEFAULT_LEVEL_SETTINGS: Record<LevelType, LevelSettings> = {
  INICIAL: {
    gradingMode: 'NARRATIVE',
    conceptualScale: ['Logrado', 'En proceso', 'Con dificultad'],
    numericMin: 1,
    numericMax: 10,
    passingGrade: 6,
    attendanceWeights: { AUSENTE: 1, TARDE: 0.5, RETIRO: 0.5 },
  },
  PRIMARIO: {
    gradingMode: 'CONCEPTUAL',
    conceptualScale: ['Sobresaliente', 'Muy Bueno', 'Bueno', 'Regular', 'Insuficiente'],
    numericMin: 1,
    numericMax: 10,
    passingGrade: 6,
    attendanceWeights: { AUSENTE: 1, TARDE: 0.5, RETIRO: 0.5 },
  },
  SECUNDARIO: {
    gradingMode: 'MIXED',
    conceptualScale: ['Avanzado', 'Suficiente', 'En proceso', 'Insuficiente'],
    numericMin: 1,
    numericMax: 10,
    passingGrade: 6,
    attendanceWeights: { AUSENTE: 1, TARDE: 0.25, RETIRO: 0.5 },
  },
};

export interface PeriodTemplate {
  name: string;
  groupName: string | null;
  kind: PeriodKind;
}

/**
 * Esquema de calificación por defecto de cada nivel (editable después desde administración).
 * Secundario: 2 cuatrimestres × 2 bimestres; el 1º bimestre de cada cuatrimestre es conceptual y el 2º numérico.
 */
export const DEFAULT_PERIODS: Record<LevelType, PeriodTemplate[]> = {
  INICIAL: [
    { name: '1º Informe', groupName: null, kind: 'NARRATIVE' },
    { name: '2º Informe', groupName: null, kind: 'NARRATIVE' },
  ],
  PRIMARIO: [
    { name: '1º Trimestre', groupName: null, kind: 'CONCEPTUAL' },
    { name: '2º Trimestre', groupName: null, kind: 'CONCEPTUAL' },
    { name: '3º Trimestre', groupName: null, kind: 'CONCEPTUAL' },
  ],
  SECUNDARIO: [
    { name: '1º Bimestre', groupName: '1º Cuatrimestre', kind: 'CONCEPTUAL' },
    { name: '2º Bimestre', groupName: '1º Cuatrimestre', kind: 'NUMERIC' },
    { name: '3º Bimestre', groupName: '2º Cuatrimestre', kind: 'CONCEPTUAL' },
    { name: '4º Bimestre', groupName: '2º Cuatrimestre', kind: 'NUMERIC' },
  ],
};
