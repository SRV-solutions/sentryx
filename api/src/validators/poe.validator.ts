/** Validaciones (zod) de las rutas de poe. */
import { z } from 'zod';
import { idParam } from '../lib/http';
import { POE_INSTANCES, POE_IN_PROGRESS, POE_MAX_HOURS } from '../constants/poe';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => !Number.isNaN(Date.parse(v)), 'Fecha inválida.');
const classId = z.string().regex(/^[a-z0-9]{1,16}$/);

export const coursesQuery = z.object({ yearId: z.coerce.number().int().optional() });
export const poeSheetQuery = z.object({ divisionId: z.coerce.number().int(), subjectId: z.coerce.number().int() });

export const savePoeBody = z.object({
  divisionId: z.number().int(),
  subjectId: z.number().int(),
  instance: z.enum(POE_INSTANCES),
  classes: z.array(z.object({ id: classId, date: isoDate, hours: z.number().int().min(1).max(POE_MAX_HOURS) })).max(20),
  entries: z
    .array(
      z.object({
        studentId: z.number().int(),
        notRegular: z.boolean(),
        attendance: z.record(classId, z.union([z.enum(['P', 'A']), z.number().int().min(0).max(POE_MAX_HOURS)])),
        grade: z.union([z.literal(POE_IN_PROGRESS), z.number().int().min(0).max(100)]).nullable(),
        gradedOn: isoDate.nullable(),
      })
    )
    .max(80),
  /** Estudiantes que se sacan de la planilla. */
  removed: z.array(z.number().int()).max(80),
});

/** GET /poe/courses */
export const getPoeCourses = { query: coursesQuery };

/** GET /poe/sheet */
export const getPoeSheet = { query: poeSheetQuery };

/** PUT /poe/sheet */
export const savePoeSheet = { body: savePoeBody };

/** GET /poe/cards/:id (id = curso) */
export const getPoeCards = { params: idParam };
