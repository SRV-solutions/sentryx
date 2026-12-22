/** Validaciones (zod) de las rutas de cobros (cuotas, matrícula, salidas y otros conceptos, por transferencia). */
import { z } from 'zod';
import { idParam } from '../lib/http';
import { FEE_KINDS, PAID_VIA } from '../models/school/payments';

const amount = z.number().positive('el monto tiene que ser mayor a cero').max(100_000_000);
const day = z.string().date();
const optionalText = (max: number) => z.preprocess((v) => (typeof v === 'string' && !v.trim() ? null : v), z.string().trim().max(max).nullish());

/** PUT /payments/account */
export const putAccount = {
  body: z
    .object({
      holder: z.string().trim().min(3).max(160),
      cuit: z.string().trim().transform((v) => v.replace(/\D/g, '')).refine((v) => v.length === 11, 'el CUIT tiene 11 dígitos'),
      bank: z.string().trim().min(2).max(80),
      cbu: z.preprocess((v) => (typeof v === 'string' ? v.replace(/\D/g, '') || null : v), z.string().length(22, 'el CBU o CVU tiene 22 dígitos').nullish()),
      alias: z.preprocess((v) => (typeof v === 'string' ? v.trim().toUpperCase() || null : v), z.string().regex(/^[A-Z0-9.-]{6,20}$/, 'el alias tiene entre 6 y 20 letras, números, puntos o guiones').nullish()),
      instructions: optionalText(500),
    })
    .refine((b) => b.cbu || b.alias, { message: 'cargá el CBU/CVU o el alias', path: ['cbu'] }),
};

const audience = z
  .object({ type: z.enum(['SCHOOL', 'LEVEL', 'DIVISION', 'STUDENTS']), ids: z.array(z.number().int().positive()).max(600).default([]) })
  .refine((a) => a.type === 'SCHOOL' || a.ids.length > 0, { message: 'elegí al menos un nivel, un curso o un alumno', path: ['ids'] });

/** Un cobro puede dividirse en hasta 12 cuotas mensuales (campamentos, viajes, matrícula). */
export const MAX_INSTALLMENTS = 12;

/** GET /payments/students */
export const divisionStudents = { query: z.object({ divisionId: z.coerce.number().int().positive() }) };

/** POST /payments/batches/preview */
export const previewBatch = { body: z.object({ audience }) };

/** POST /payments/batches */
export const createBatch = {
  body: z.object({
    concept: z.string().trim().min(3).max(120),
    kind: z.enum(FEE_KINDS),
    amount,
    dueDate: day,
    audience,
    /** Cantidad de cuotas mensuales en que se divide el monto (1 = un solo pago). `amount` es el total por alumno. */
    installments: z.number().int().min(1).max(MAX_INSTALLMENTS).default(1),
    notifyFamilies: z.boolean().default(true),
  }),
};

/** POST /payments/batches/:id/cancel */
export const cancelBatch = { params: idParam };

/** GET /payments/charges */
export const listCharges = {
  query: z.object({
    status: z.enum(['OPEN', 'PENDING', 'OVERDUE', 'IN_REVIEW', 'PAID', 'CANCELLED', 'ALL']).default('OPEN'),
    divisionId: z.coerce.number().int().positive().optional(),
    batchId: z.coerce.number().int().positive().optional(),
    kind: z.enum(FEE_KINDS).optional(),
    q: z.string().trim().max(80).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  }),
};

/** POST /payments/charges/:id/mark-paid — pago en efectivo, en la ventanilla o informado por otro medio. */
export const markPaid = { params: idParam, body: z.object({ via: z.enum(PAID_VIA).default('CASH'), note: optionalText(300) }) };

/** GET /payments/debtors — deuda por alumno: con deuda, con algo vencido o todos los alumnos. */
export const listDebtors = {
  query: z.object({
    only: z.enum(['DEBT', 'OVERDUE', 'ALL']).default('DEBT'),
    divisionId: z.coerce.number().int().positive().optional(),
    q: z.string().trim().max(80).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  }),
};

/** GET /payments/students/:id/account — la cuenta de un alumno: lo facturado, lo pagado y lo que debe. */
export const studentAccount = { params: idParam };

/**
 * POST /payments/students/:id/mark-paid — registra un pago de uno o varios cobros del alumno.
 * `amount` es lo que se recibió: si es menos que la suma, se aplica a los más viejos y el resto queda como saldo.
 */
export const payStudent = {
  params: idParam,
  body: z.object({
    chargeIds: z.array(z.number().int().positive()).min(1, 'elegí qué cobros pagó').max(60),
    amount: amount.optional(),
    via: z.enum(PAID_VIA).default('CASH'),
    note: optionalText(300),
  }),
};

/** POST /payments/charges/:id/cancel — beca, error o baja. */
export const cancelCharge = { params: idParam, body: z.object({ reason: z.string().trim().min(3).max(300) }) };

/** GET /payments/proofs */
export const listProofs = {
  query: z.object({
    status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'ALL']).default('PENDING'),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(30),
  }),
};

/** POST /payments/proofs — una familia informa la transferencia. */
export const createProof = {
  body: z.object({
    chargeIds: z.array(z.number().int().positive()).min(1, 'elegí qué cuotas pagaste').max(40),
    amount,
    // Sin fechas futuras ni de hace más de seis meses (la API usa UTC: va por delante de Argentina, así "hoy" nunca se rechaza).
    paidOn: day.refine((d) => d <= new Date().toISOString().slice(0, 10), 'no puede ser una fecha futura').refine((d) => d >= new Date(Date.now() - 183 * 86_400_000).toISOString().slice(0, 10), 'es de hace más de seis meses'),
    operationNumber: z.preprocess((v) => (typeof v === 'string' ? v.replace(/\s+/g, '').toUpperCase() || null : v), z.string().max(60).nullish()),
    fileId: z.number().int().positive(),
    note: optionalText(500),
  }),
};

/** POST /payments/proofs/:id/approve · GET /payments/proofs/:id/file */
export const proofId = { params: idParam };

/** POST /payments/proofs/:id/reject */
export const rejectProof = { params: idParam, body: z.object({ reason: z.string().trim().min(3, 'contale a la familia por qué').max(300) }) };
