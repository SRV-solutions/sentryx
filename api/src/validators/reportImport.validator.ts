/** Validaciones (zod) de la importación de boletines de un colegio. */
import { z } from 'zod';
import { idParam } from '../lib/http';
import { GRADING_MODES, LEVEL_TYPES, PERIOD_KINDS } from '../constants/school';
import { reportCardConfig } from './grades.validator';

const year = z.number().int().min(2000).max(2100);

/** PUT /schools/:id/report-import/template */
export const importTemplate = {
  params: idParam,
  body: z.object({
    year,
    level: z.enum(LEVEL_TYPES),
    config: reportCardConfig,
    /** Modo y escala con los que se calificó (solo se aplican si es el ciclo actual). */
    settings: z.object({ gradingMode: z.enum(GRADING_MODES), conceptualScale: z.array(z.string().trim().min(1).max(40)).min(2).max(10) }).optional(),
  }),
};

/** POST /schools/:id/report-import/course — un curso con sus alumnos, sus áreas y todas sus notas. */
export const importCourse = {
  params: idParam,
  body: z
    .object({
      year,
      level: z.enum(LEVEL_TYPES),
      division: z.object({ name: z.string().trim().min(1).max(60), gradeYear: z.number().int().min(0).max(9), section: z.string().trim().max(20).nullable(), shift: z.string().trim().max(30).nullable() }),
      periods: z
        .array(z.object({ name: z.string().trim().min(1).max(60), groupName: z.string().trim().max(60).nullable(), kind: z.enum(PERIOD_KINDS), summaryOf: z.string().trim().max(60).nullish(), isFinal: z.boolean().optional() }))
        .min(1)
        .max(12),
      /** text null = la nota del área; con texto, uno de sus criterios. */
      rows: z.array(z.object({ area: z.string().trim().min(1).max(100), text: z.string().trim().min(2).max(400).nullable(), attitudinal: z.boolean() })).min(1).max(200),
      students: z
        .array(
          z.object({
            firstName: z.string().trim().min(1).max(80),
            lastName: z.string().trim().min(1).max(80),
            dni: z.string().trim().regex(/^\d{6,12}$/, 'debe tener solo números').nullable(),
            /** Un renglón por área o criterio, en el orden de rows; una celda por período. */
            values: z.array(z.array(z.union([z.number().min(0).max(99), z.string().trim().min(1).max(40), z.null()]))),
            absences: z.array(z.number().min(0).max(400).nullable()).nullable(),
            general: z.record(z.string().regex(/^[a-z0-9_]{1,30}$/), z.string().trim().max(300)),
          })
        )
        .min(1)
        .max(60),
    })
    .superRefine((b, ctx) => {
      b.students.forEach((s, i) => {
        if (s.values.length !== b.rows.length || s.values.some((r) => r.length !== b.periods.length) || (s.absences && s.absences.length !== b.periods.length))
          ctx.addIssue({ code: 'custom', path: ['students', i], message: `las notas de ${s.lastName}, ${s.firstName} no coinciden con las áreas o los períodos del curso` });
      });
    }),
};
