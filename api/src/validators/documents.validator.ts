/** Validaciones (zod) de constancias de alumno regular y conformidades. */
import { z } from 'zod';
import { idParam } from '../lib/http';
import { attachmentSchema } from './announcements.validator';
import { CONSENT_MODES } from '../models/school/documents';

const optionalText = (max: number) => z.preprocess((v) => (typeof v === 'string' && !v.trim() ? null : v), z.string().trim().max(max).nullish());

/** Código de verificación: se acepta con o sin guion y en minúsculas. */
const certificateCode = z
  .string()
  .trim()
  .transform((v) => v.toUpperCase().replace(/[^A-Z0-9]/g, ''))
  .refine((v) => /^[A-Z0-9]{10}$/.test(v), 'código inválido');

/** POST /certificates */
export const createCertificate = {
  body: z.object({ studentId: z.number().int().positive(), presentedTo: optionalText(120) }),
};

/** GET /certificates/:code y GET /public/certificates/:code */
export const certificateParam = { params: z.object({ code: certificateCode }) };

const audience = z
  .object({ type: z.enum(['SCHOOL', 'LEVEL', 'DIVISION']), ids: z.array(z.number().int().positive()).max(300).default([]) })
  .refine((a) => a.type === 'SCHOOL' || a.ids.length > 0, { message: 'elegí al menos un nivel o curso', path: ['ids'] });

/** POST /consents/preview */
export const previewConsent = { body: z.object({ audience }) };

/** POST /consents */
export const createConsent = {
  body: z.object({
    title: z.string().trim().min(3).max(160),
    body: z.string().trim().min(10, 'contá qué se está pidiendo (al menos 10 letras)').max(20_000),
    mode: z.enum(CONSENT_MODES),
    dueDate: z.preprocess((v) => (v === '' ? null : v), z.string().date().nullish()),
    audience,
    attachments: z.array(attachmentSchema).max(5).default([]),
    notifyFamilies: z.boolean().default(true),
  }),
};

/** GET /consents/:id */
export const getConsent = {
  params: idParam,
  query: z.object({
    status: z.enum(['ALL', 'PENDING', 'ACCEPTED', 'DECLINED']).default('ALL'),
    divisionId: z.coerce.number().int().positive().optional(),
  }),
};

/** POST /consents/:id/remind y /close */
export const consentId = { params: idParam };

/** POST /consents/:id/respond (familias) */
export const respondConsent = {
  params: idParam,
  body: z.object({
    studentId: z.number().int().positive(),
    decision: z.enum(['ACCEPTED', 'DECLINED']),
    comment: optionalText(500),
  }),
};
