/** Validaciones (zod) de configuración académica y recorrido de los alumnos. */
import { z } from 'zod';
import { idParam } from '../lib/http';
import { GRADING_SCHEMES } from '../services/academicSetup';
import { LEAVE_REASONS } from '../models/school/people';
import { PERIOD_KINDS, MAX_GRADE_YEAR } from '../constants/school';

const dateRange = z.object({ startDate: z.string().date(), endDate: z.string().date() });

/** POST /structure/defaults — salas, grados y años por defecto para un colegio nuevo. */
export const createDefaultStructure = {
  body: z.object({
    // Lo habitual: 7 (CABA y las jurisdicciones 7+5) o 6 (Provincia de Buenos Aires y las 6+6). Menos, si el colegio
    // todavía no abrió todos los grados.
    primaryYears: z.number().int().min(1).max(MAX_GRADE_YEAR).default(6),
    // Lo habitual: 5 (7+5), 6 (6+6, o técnica de las 7+5) o 7 (técnica o agraria de las 6+6). Menos, si el secundario
    // se está abriendo de a un año por ciclo.
    secondaryYears: z.number().int().min(1).max(MAX_GRADE_YEAR).default(6),
    /** Salas de Inicial: 2, 3, 4 y 5 años. */
    initialRooms: z.array(z.number().int().min(2).max(5)).min(1).max(4).default([3, 4, 5]),
    sections: z.array(z.string().trim().min(1).max(10)).max(6).default(['A']),
    shift: z.string().trim().max(30).default('Mañana'),
    createSubjects: z.boolean().default(true),
    levelIds: z.array(z.number().int()).optional(),
  }),
};

/** GET /periods/suggested-ranges */
export const suggestedRanges = { query: z.object({ scheme: z.enum(GRADING_SCHEMES), academicYearId: z.coerce.number().int().optional() }) };

/** POST /periods/scheme — trimestral o bimestral, con fechas, para los niveles elegidos (todos por defecto). */
export const applyGradingScheme = {
  body: z.object({
    scheme: z.enum(GRADING_SCHEMES),
    ranges: z.array(dateRange).min(3).max(4),
    levelIds: z.array(z.number().int()).optional(),
    academicYearId: z.number().int().optional(),
  }),
};

/** POST /years — ciclo lectivo nuevo (opcional: copiar los cursos y docentes del actual). */
export const createAcademicYear = {
  body: z.object({
    year: z.number().int().min(2020).max(2100),
    startDate: z.string().date(),
    endDate: z.string().date(),
    makeCurrent: z.boolean().default(false),
    copyDivisionsFromCurrent: z.boolean().default(true),
    copyAssignments: z.boolean().default(false),
  }),
};

/** POST /students/transfer — cambio de curso dentro del mismo ciclo. */
export const transferStudents = {
  body: z.object({ studentIds: z.array(z.number().int()).min(1).max(100), divisionId: z.number().int(), reason: z.string().trim().max(200).nullish() }),
};

/** POST /students/:id/withdraw — baja con motivo. */
export const withdrawStudent = {
  params: idParam,
  body: z.object({
    reason: z.enum(Object.keys(LEAVE_REASONS) as [keyof typeof LEAVE_REASONS, ...Array<keyof typeof LEAVE_REASONS>]),
    date: z.string().date(),
    notes: z.string().trim().max(1000).nullish(),
  }),
};

/** POST /students/:id/reactivate */
export const reactivateStudent = { params: idParam, body: z.object({ divisionId: z.number().int() }) };

/** POST/DELETE /periods/summaries — nota de cuatrimestre por grupo de períodos. */
export const summaryPeriods = { body: z.object({ levelId: z.number().int(), academicYearId: z.number().int().optional() }) };

/** POST /periods/final — nota final del año que carga la docente (valoración integral). */
export const addFinalPeriod = { body: z.object({ levelId: z.number().int(), academicYearId: z.number().int().optional(), kind: z.enum(PERIOD_KINDS).optional() }) };

/** GET /promotions/plan */
export const promotionPlan = { query: z.object({ targetYearId: z.coerce.number().int() }) };

/** POST /promotions — aplica la promoción y pasa al ciclo nuevo. */
export const applyPromotion = {
  body: z.object({
    targetYearId: z.number().int(),
    moves: z
      .array(z.object({ studentId: z.number().int(), outcome: z.enum(['PROMOTED', 'REPEATS', 'GRADUATED']), targetDivisionId: z.number().int().nullable() }))
      .min(1)
      .max(5000),
    /** La conducción confirma que aplica aunque falte el OK docente de algún alumno de Inicial o Primario. */
    allowMissingProposals: z.boolean().optional(),
  }),
};
