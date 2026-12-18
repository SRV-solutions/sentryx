/** Validaciones (zod) de las rutas de promotion: OK docente del cierre de año y materias pendientes. */
import { z } from 'zod';
import { idParam } from '../lib/http';
import { PENDING_IN_PROGRESS, PENDING_MAX_INSTANCES, PENDING_STATUSES, PROPOSAL_OUTCOMES } from '../constants/promotion';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => !Number.isNaN(Date.parse(v)), 'Fecha inválida.');

// ----- OK docente -----

/** GET /promotions/proposals/:id */
export const getProposal = { params: idParam };

export const saveProposalBody = z.object({
  entries: z
    .array(z.object({ studentId: z.number().int(), outcome: z.enum(PROPOSAL_OUTCOMES), note: z.string().trim().max(1000).nullish() }))
    .min(1)
    .max(80),
});
/** PUT /promotions/proposals/:id — la propuesta de todo el curso. */
export const saveProposal = { params: idParam, body: saveProposalBody };

/** PUT /promotions/proposals/:id/teacher — quién es la docente a cargo del curso (null: la que dicta más áreas). */
export const setHomeroomTeacher = { params: idParam, body: z.object({ teacherId: z.number().int().positive().nullable() }) };

// ----- Materias pendientes -----

export const pendingQuery = z.object({
  studentId: z.coerce.number().int().positive().optional(),
  status: z.enum(PENDING_STATUSES).optional(),
});
/** GET /pending-subjects */
export const listPending = { query: pendingQuery };

/** GET /pending-subjects/options?studentId= — ciclos y materias para agregarle una pendiente a mano. */
export const pendingOptions = { query: z.object({ studentId: z.coerce.number().int().positive() }) };

export const createPendingBody = z.object({
  studentId: z.number().int().positive(),
  subjectId: z.number().int().positive(),
  originYearId: z.number().int().positive(),
  teacherId: z.number().int().positive().nullish(),
});
/** POST /pending-subjects */
export const createPending = { body: createPendingBody };

export const updatePendingBody = z.object({
  teacherId: z.number().int().positive().nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  instances: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z0-9]{1,16}$/),
        date: isoDate,
        label: z.string().trim().min(1).max(80),
        grade: z.union([z.literal(PENDING_IN_PROGRESS), z.number().min(0).max(100)]).nullable(),
        note: z.string().trim().max(500).nullish(),
      })
    )
    .max(PENDING_MAX_INSTANCES)
    .optional(),
});
/** PATCH /pending-subjects/:id */
export const updatePending = { params: idParam, body: updatePendingBody };

/** DELETE /pending-subjects/:id */
export const deletePending = { params: idParam };
