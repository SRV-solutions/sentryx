/** Validaciones (zod) de las rutas de structure. */
import { z } from 'zod';
import { idParam } from '../lib/http';
import { LEVEL_TYPES, PERIOD_KINDS, GRADING_MODES, MAX_GRADE_YEAR } from '../constants/school';

/** Año, grado o sala de un curso (0 = sin año, como las salas que llegan de una importación). */
const gradeYear = z.number().int().min(0).max(MAX_GRADE_YEAR);

// ----- Divisiones -----
export const divisionBody = z.object({
  levelId: z.number().int().positive(),
  name: z.string().min(1).max(60),
  gradeYear,
  section: z.string().max(20).nullish(),
  shift: z.string().max(30).nullish(),
});

// ----- Materias -----
export const subjectBody = z.object({
  levelId: z.number().int().positive(),
  name: z.string().min(2).max(100),
  code: z.string().max(20).nullish(),
  gradeYear: gradeYear.nullish(),
  /** Carga horaria semanal (horas cátedra): la usa la regla de promoción por carga horaria. */
  weeklyHours: z.number().min(0).max(40).nullish(),
});

/** PATCH /levels/:id */
export const updateLevel = {
    params: idParam,
    body: z.object({
      name: z.string().min(2).max(60).optional(),
      settings: z
        .object({
          gradingMode: z.enum(GRADING_MODES).optional(),
          conceptualScale: z.array(z.string().min(1).max(40)).min(2).max(10),
          numericMin: z.number().min(0).max(10),
          numericMax: z.number().min(1).max(100),
          passingGrade: z.number().min(0).max(100),
          attendanceWeights: z.object({ AUSENTE: z.number().min(0).max(1), TARDE: z.number().min(0).max(1), RETIRO: z.number().min(0).max(1) }),
          timetable: z.object({
            start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
            moduleMinutes: z.number().int().min(20).max(120),
            breaks: z
              .array(z.object({ from: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'usá el formato HH:MM'), minutes: z.number().int().min(5).max(120), shift: z.string().max(30).nullish(), label: z.string().trim().max(40).optional() }))
              .max(16),
          }),
          // Condiciones para pasar de año. maxPending null = sin regla (el cierre no sugiere quién repite).
          promotion: z.object({
            maxPending: z.number().int().min(0).max(20).nullable(),
            heavyHours: z.number().min(1).max(40).nullish(),
            maxHeavyPending: z.number().int().min(0).max(20).nullish(),
          }),
          // Nota con la que aprueba quien repite, en lo que ya había aprobado. null = la misma que el resto.
          repeaterPassingGrade: z.number().min(0).max(100).nullable(),
        })
        // Se guarda lo que llega (se combina con lo que ya tenía el nivel).
        .partial()
        .optional(),
    }),
  };

/** POST /levels/:id/grading-mode/apply — aplica el modo del nivel a los períodos del ciclo que todavía no tienen notas. */
export const applyGradingMode = { params: idParam, body: z.object({ academicYearId: z.number().int().optional() }).default({}) };

/** POST /levels */
export const createLevel = { body: z.object({ type: z.enum(LEVEL_TYPES) }) };


/** POST /years/:id/current */
export const setCurrentYear = { params: idParam };

/** POST /divisions — academicYearId: el ciclo donde se crea (por defecto el actual; también el siguiente, ya preparado). */
export const createDivision = { body: divisionBody.extend({ academicYearId: z.number().int().positive().optional() }) };

/**
 * POST /levels/:id/years — agrega un año entero al nivel (ej: 6º año, o 7º en una técnica) con los mismos cursos
 * y turnos que el año anterior. gradeYear: por defecto, el que sigue al último. sections: para armar otros cursos
 * (ej: ["A", "B"]). copySubjects: copia las materias del año anterior cuando el nivel las tiene separadas por año.
 */
export const addLevelYear = {
  params: idParam,
  body: z
    .object({
      gradeYear: z.number().int().min(1).max(MAX_GRADE_YEAR).optional(),
      academicYearId: z.number().int().positive().optional(),
      sections: z.array(z.string().trim().min(1).max(10)).max(6).optional(),
      shift: z.string().trim().min(1).max(30).optional(),
      copySubjects: z.boolean().default(true),
    })
    .default({ copySubjects: true }),
};

/** PATCH /divisions/:id */
export const updateDivision = { params: idParam, body: divisionBody.partial() };

/** DELETE /divisions/:id */
export const deleteDivision = { params: idParam };

/** POST /subjects */
/** POST /subjects — gradeYears: crearla en varios años a la vez (ej: Matemática en 1º a 5º). */
export const createSubject = { body: subjectBody.extend({ gradeYears: z.array(gradeYear).max(10).optional() }) };

/** POST /subjects/:id/split */
export const splitSubject = { params: idParam };
/** POST /subjects/split-level */
export const splitLevelSubjects = { body: z.object({ levelId: z.number().int().positive() }) };

/** POST /subjects/copy — copia las materias de un año a otros (fromYear null = las comunes a todo el nivel). */
export const copySubjects = { body: z.object({ levelId: z.number().int().positive(), fromYear: gradeYear.nullable(), toYears: z.array(gradeYear).min(1).max(10) }) };

/** PATCH /subjects/:id */
export const updateSubject = { params: idParam, body: subjectBody.partial().extend({ active: z.boolean().optional() }) };

/** POST /assignments */
export const assignTeacher = { body: z.object({ divisionId: z.number().int(), subjectId: z.number().int(), teacherId: z.number().int() }) };

/** DELETE /assignments/:id */
export const removeAssignment = { params: idParam };

/** PATCH /periods/:id */
export const updatePeriod = {
    params: idParam,
    body: z.object({
      name: z.string().min(2).max(60).optional(),
      groupName: z.string().max(60).nullish(),
      kind: z.enum(PERIOD_KINDS).optional(),
      startDate: z.string().date().nullish(),
      endDate: z.string().date().nullish(),
    }),
  };

/** POST /periods/:id/:action(close|reopen) */
export const setPeriodStatus = { params: z.object({ id: z.coerce.number().int(), action: z.enum(['close', 'reopen']) }) };
