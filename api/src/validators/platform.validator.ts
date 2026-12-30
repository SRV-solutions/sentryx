/** Validaciones (zod) de las rutas de platform. */
import { z } from 'zod';
import { idParam } from '../lib/http';
import { LEVEL_TYPES } from '../constants/school';
import { PLAN_CODES } from '../constants/plans';
import { PRICING_MODES } from '../models/school/contracts';

/** POST /platform/superadmins */
export const createSuperadmin = { body: z.object({ firstName: z.string().trim().min(1).max(80), lastName: z.string().trim().min(1).max(80), email: z.string().trim().email().max(120), dni: z.string().trim().max(12).nullish() }) };

export const schoolBody = z.object({
  name: z.string().trim().min(3).max(160),
  slug: z.string().trim().regex(/^[a-z0-9-]{3,80}$/, 'solo minúsculas, números y guiones (ej: divina-providencia)'),
  cue: z.string().trim().max(20).nullish(),
  levels: z.array(z.enum(LEVEL_TYPES)).min(1, 'elegí al menos un nivel'),
  year: z.number().int().min(2020).max(2100),
  admin: z.object({
    firstName: z.string().trim().min(1).max(80),
    lastName: z.string().trim().min(1).max(80),
    email: z.string().trim().email().max(120),
    dni: z.string().trim().regex(/^[\d.\s]{6,12}$/, 'debe tener solo números').nullish(),
  }),
});

/** POST /schools */
export const registerSchool = { body: schoolBody };

/** PATCH /schools/:id */
export const updateSchool = { params: idParam, body: z.object({ name: z.string().trim().min(3).max(160).optional(), active: z.boolean().optional(), outboundPaused: z.boolean().optional() }) };

/** GET /schools/:id/deletion — lo que se borraría. */
export const deletionSummary = { params: idParam };
/** DELETE /schools/:id — eliminación definitiva; hay que escribir el identificador del colegio. */
export const deleteSchool = { params: idParam, body: z.object({ confirm: z.string().trim().min(1, 'escribí el identificador del colegio').max(80) }) };

/** GET /users/:id/deletion */
export const userDeletion = { params: idParam };
/** DELETE /users/:id — se confirma con el apellido y con lo que mostró la pantalla (borrado total o de datos personales). */
export const deleteUser = { params: idParam, body: z.object({ confirm: z.string().trim().min(1, 'escribí el apellido').max(120), mode: z.enum(['DELETE', 'ANONYMIZE']) }) };

/** GET /billing */
export const getPlatformBilling = { query: z.object({ cycle: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional() }) };

// ---------- Acuerdos comerciales ----------
const cycle = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'mes inválido (AAAA-MM)');
const amount = z.number().min(0).max(1_000_000_000);
const cap = z.number().int().positive().max(1_000_000);

export const contractBody = z
  .object({
    name: z.string().trim().min(3).max(80),
    startCycle: cycle,
    endCycle: cycle,
    includedPlan: z.enum(PLAN_CODES),
    pricingMode: z.enum(PRICING_MODES),
    pricePerPerson: amount.nullish(),
    monthlyAmount: amount.nullish(),
    maxPeople: cap.nullish(),
    extraPersonPrice: amount.nullish(),
    maxStudents: cap.nullish(),
    extraStudentPrice: amount.nullish(),
    notes: z.string().trim().max(500).nullish(),
    /** Cuenta mensual para pagar: se emite sola al empezar cada mes que se factura. */
    invoicing: z.boolean().optional(),
    billedMonths: z.array(z.number().int().min(1).max(12)).max(12).nullish(),
    dueDay: z.number().int().min(1).max(28).optional(),
    lateRateMonthly: z.number().min(0).max(20).optional(),
    paymentInfo: z.string().trim().max(400).nullish(),
  })
  .refine((b) => b.startCycle <= b.endCycle, { message: 'el período termina antes de empezar', path: ['endCycle'] })
  .refine((b) => b.pricingMode !== 'PER_PERSON' || b.pricePerPerson != null, { message: 'falta el precio por persona', path: ['pricePerPerson'] })
  .refine((b) => b.pricingMode !== 'FLAT' || b.monthlyAmount != null, { message: 'falta el monto fijo mensual', path: ['monthlyAmount'] });

// ---------- Cuentas mensuales de los colegios ----------
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'fecha inválida (AAAA-MM-DD)');
/** GET /invoices */
export const listInvoices = { query: z.object({ scope: z.enum(['open', 'all']).optional() }) };
/** POST /invoices/:id/pay */
export const payInvoice = {
  params: idParam,
  body: z.object({ paidAt: day.optional(), interestAmount: amount.optional(), fiscalNumber: z.string().trim().max(40).nullish(), note: z.string().trim().max(300).nullish() }),
};
/** PATCH /invoices/:id */
export const updateInvoice = { params: idParam, body: z.object({ dueDate: day.optional(), fiscalNumber: z.string().trim().max(40).nullish(), note: z.string().trim().max(300).nullish() }) };
/** POST /invoices/:id/cancel */
export const cancelInvoice = { params: idParam, body: z.object({ note: z.string().trim().max(300).nullish() }) };
/** POST /invoices/:id/reopen · POST /invoices/:id/recalculate */
export const invoiceAction = { params: idParam };

/** GET /schools/:id/contracts */
export const listContracts = { params: idParam };
/** POST /schools/:id/contracts */
export const createContract = { params: idParam, body: contractBody };
/** PATCH /contracts/:id */
export const updateContract = { params: idParam, body: contractBody };
/** DELETE /contracts/:id */
export const deleteContract = { params: idParam };

// ---------- Colegios de demostración ----------
const demoLevel = z.object({ years: z.number().int().min(1).max(7), divisions: z.number().int().min(1).max(6) });
/** Tamaño del colegio demo: años y cursos por nivel, alumnos por curso y familiares por alumno. */
const demoConfig = z.object({
  levels: z.object({ INICIAL: demoLevel.optional(), PRIMARIO: demoLevel.optional(), SECUNDARIO: demoLevel.optional() }),
  studentsPerCourse: z.number().int().min(1).max(45),
  guardiansPerStudent: z.number().int().min(1).max(2),
});
/** POST /demo-schools/preview — cuántos cursos, docentes y personas daría esa configuración (no crea nada). */
export const previewDemoSchool = { body: z.object({ config: demoConfig, contract: contractBody.optional() }) };
/** POST /demo-schools */
export const createDemoSchool = {
  body: z.object({
    name: z.string().trim().min(3).max(160),
    slug: z.string().trim().regex(/^[a-z0-9-]{3,80}$/, 'solo minúsculas, números y guiones (ej: demo-san-antonio)'),
    config: demoConfig.optional(),
    /** Acuerdo con el que arranca el demo (ej: todo el Integral a $500 por persona durante 3 meses). */
    contract: contractBody.optional(),
  }),
};
/** POST /schools/:id/demo-password */
export const resetDemoPassword = { params: idParam };
/** POST /schools/:id/legal-rep-access */
export const legalRepAccess = {
  params: idParam,
  body: z.object({ firstName: z.string().trim().min(1).max(80), lastName: z.string().trim().min(1).max(80), email: z.string().trim().toLowerCase().email().max(120) }),
};
