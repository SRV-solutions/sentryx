/** Validaciones (zod) de la factura electrónica de ARCA, la cuenta bancaria de SRV y las transferencias de los colegios. */
import { z } from 'zod';
import { idParam } from '../lib/http';
import { ENVIRONMENTS, ISSUER_IVA, RECEIVER_IVA, VOUCHER_TYPES, validCuit } from '../services/arca/catalog';

const day = z.string().date();
const optionalText = (max: number) => z.preprocess((v) => (typeof v === 'string' && !v.trim() ? null : v), z.string().trim().max(max).nullish());
const cuit = z.string().trim().transform((v) => v.replace(/\D/g, '')).refine(validCuit, 'el CUIT no es válido (11 dígitos, con su dígito verificador)');
const pem = (label: string) => z.string().trim().max(20_000).refine((v) => v.includes('-----BEGIN'), `pegá o subí el archivo ${label} completo (empieza con -----BEGIN)`);

/** 'srv' = SRV, emisor de la plataforma; un número = el colegio con ese id. */
const scopeParam = z.object({ scope: z.union([z.literal('srv'), z.coerce.number().int().positive()]) });

/** PUT /platform/arca/issuers/:scope */
export const putIssuer = {
  params: scopeParam,
  body: z.object({
    cuit,
    legalName: z.string().trim().min(3).max(160),
    address: z.string().trim().min(3).max(200),
    ivaCondition: z.enum(ISSUER_IVA),
    grossIncome: optionalText(40),
    activityStart: z.preprocess((v) => v || null, day.nullish()),
    pointOfSale: z.number().int().min(1).max(99_998),
    voucherType: z.union([z.literal(VOUCHER_TYPES.C), z.literal(VOUCHER_TYPES.B)]),
    environment: z.enum(ENVIRONMENTS),
    enabled: z.boolean(),
    invoiceFrom: z.preprocess((v) => v || null, day.nullish()),
    /** Certificado (.crt) y clave privada (.key) en texto PEM. Van juntos; si no se mandan, queda el que ya estaba. */
    certPem: pem('.crt').optional(),
    keyPem: pem('.key').optional(),
  }).refine((b) => !!b.certPem === !!b.keyPem, { message: 'el certificado y la clave privada se cargan juntos', path: ['keyPem'] }),
};

/** POST /platform/arca/issuers/:scope/test */
export const testIssuer = { params: scopeParam };

/** PUT /platform/arca/account — cuenta bancaria de SRV donde transfieren los colegios. */
export const putSrvAccount = {
  body: z
    .object({
      holder: z.string().trim().min(3).max(160),
      cuit,
      bank: z.string().trim().min(2).max(80),
      cbu: z.preprocess((v) => (typeof v === 'string' ? v.replace(/\D/g, '') || null : v), z.string().length(22, 'el CBU o CVU tiene 22 dígitos').nullish()),
      alias: z.preprocess((v) => (typeof v === 'string' ? v.trim().toUpperCase() || null : v), z.string().regex(/^[A-Z0-9.-]{6,20}$/, 'el alias tiene entre 6 y 20 letras, números, puntos o guiones').nullish()),
      instructions: optionalText(500),
    })
    .refine((b) => b.cbu || b.alias, { message: 'cargá el CBU/CVU o el alias', path: ['cbu'] }),
};

/** PUT /platform/schools/:id/fiscal-data — a nombre de quién sale la factura de SRV. */
export const putSchoolFiscalData = {
  params: idParam,
  body: z.object({
    cuit,
    legalName: z.string().trim().min(3).max(160),
    ivaCondition: z.enum(Object.keys(RECEIVER_IVA) as [keyof typeof RECEIVER_IVA, ...Array<keyof typeof RECEIVER_IVA>]),
    address: z.string().trim().max(200).default(''),
  }),
};

/** POST /platform/invoices/:id/fiscal · GET /platform/fiscal-invoices/:id · GET /platform/invoice-payments/:id/file · POST …/approve */
export const byId = { params: idParam };
/** POST /platform/invoice-payments/:id/approve — interés a cobrar (vacío = el que corresponde a la fecha de la transferencia). */
export const approveTransfer = { params: idParam, body: z.object({ interestAmount: z.number().min(0).max(1_000_000_000).optional() }) };
/** POST /platform/invoice-payments/:id/reject */
export const rejectTransfer = { params: idParam, body: z.object({ reason: z.string().trim().min(3, 'contale al colegio por qué').max(300) }) };

/** POST /school/billing/invoices/:id/transfer — el colegio informa que transfirió. */
export const reportTransfer = {
  params: idParam,
  body: z.object({
    amount: z.number().positive('el monto tiene que ser mayor a cero').max(1_000_000_000),
    paidOn: day.refine((d) => d <= new Date().toISOString().slice(0, 10), 'no puede ser una fecha futura').refine((d) => d >= new Date(Date.now() - 183 * 86_400_000).toISOString().slice(0, 10), 'es de hace más de seis meses'),
    operationNumber: z.preprocess((v) => (typeof v === 'string' ? v.replace(/\s+/g, '').toUpperCase() || null : v), z.string().max(60).nullish()),
    fileId: z.number().int().positive(),
    note: optionalText(500),
  }),
};

// ---------- Colegio → familias ----------

/** GET /school/fiscal/invoices */
export const listInvoices = {
  query: z.object({
    status: z.enum(['ALL', 'AUTHORIZED', 'PROBLEM']).default('ALL'),
    q: z.string().trim().max(80).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(30),
  }),
};
/** POST /school/fiscal/invoices — una factura con cobros pagados de un alumno. */
export const createInvoice = { body: z.object({ chargeIds: z.array(z.number().int().positive()).min(1).max(40) }) };
/**
 * POST /school/fiscal/invoices/batch — emite de a tandas las facturas de los pagos sin facturar. Hay que mandar la
 * cantidad y el total que se vieron en la vista previa: si cambiaron, no se emite nada.
 */
export const batchInvoices = { body: z.object({ confirm: z.literal(true), expectedCount: z.number().int().min(1), expectedTotal: z.number().positive(), limit: z.number().int().min(1).max(25).default(10) }) };
