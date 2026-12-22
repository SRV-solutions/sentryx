/** Consola de Sentryx: cuentas mensuales de todos los colegios (ver, registrar el pago, anular, recalcular). */
import { Op } from 'sequelize';
import { asyncHandler, notFound, conflict, badRequest } from '../lib/http';
import { School, SchoolInvoice, SchoolInvoicePayment } from '../models';
import { audit } from '../services/audit';
import { todayLocal } from '../lib/cycles';
import { invoiceView, payInvoice, recalculateInvoice, runInvoicing } from '../services/schoolInvoices';
import { platformFiscalStates } from '../services/fiscal';
import { issuerBlocker } from '../services/arca/issuer';
import { srvAccount, transfersFor } from './arca.controller';

const withoutLines = { exclude: ['lines'] };

const find = async (id: number) => {
  const invoice = await SchoolInvoice.findByPk(id, { attributes: withoutLines });
  if (!invoice) throw notFound();
  return invoice;
};

const snapshot = (inv: SchoolInvoice) => ({ status: inv.status, amount: inv.amount, dueDate: inv.dueDate, paidAt: inv.paidAt, interestAmount: inv.interestAmount, paidAmount: inv.paidAmount, fiscalNumber: inv.fiscalNumber, note: inv.note });

const log = (req: { user?: { id: number } }, inv: SchoolInvoice, action: string, before: object) =>
  audit({ schoolId: inv.schoolId, userId: req.user!.id, entity: 'SchoolInvoice', entityId: inv.id, action, before, after: snapshot(inv) });

// GET /invoices?scope=open|all
export const listInvoices = asyncHandler(async (req, res) => {
  // Por si la tarea de cada hora todavía no pasó: lo que hay que cobrar tiene que estar al abrir la pantalla.
  await runInvoicing().catch((err) => console.error('[invoices] tarea', err));
  const scope = (req.query as { scope?: 'open' | 'all' }).scope ?? 'open';
  const today = todayLocal();
  const yearStart = `${today.slice(0, 4)}-01`;
  const [rows, schools] = await Promise.all([
    SchoolInvoice.findAll({
      where: scope === 'open' ? { [Op.or]: [{ status: 'PENDING' }, { cycle: { [Op.gte]: yearStart } }] } : {},
      attributes: withoutLines,
      order: [['cycle', 'DESC'], ['id', 'DESC']],
      limit: 600,
    }),
    School.findAll({ attributes: ['id', 'name', 'isDemo'] }),
  ]);
  const schoolOf = new Map(schools.map((s) => [s.id, s]));
  const [fiscal, transfers, account] = await Promise.all([platformFiscalStates(rows), transfersFor(rows.map((r) => r.id)), srvAccount()]);
  const invoices = rows.map((inv) => ({
    ...invoiceView(inv, today),
    note: inv.note,
    schoolName: schoolOf.get(inv.schoolId)?.name ?? `Colegio ${inv.schoolId}`,
    demo: !!schoolOf.get(inv.schoolId)?.isDemo,
    // Factura de ARCA: el comprobante (si se pidió) y, si todavía no se puede emitir, por qué.
    fiscal: fiscal.states.get(inv.id)?.fiscal ?? null,
    fiscalBlocker: fiscal.states.get(inv.id)?.blocker ?? null,
    transfer: transfers.get(inv.id) ?? null,
  }));
  // Los colegios de demostración se listan, pero no suman.
  const real = invoices.filter((i) => !i.demo);
  const sum = (list: typeof real, pick: (i: (typeof real)[number]) => number) => Math.round(list.reduce((t, i) => t + pick(i), 0) * 100) / 100;
  res.json({
    today,
    invoices,
    arca: { ready: !issuerBlocker(fiscal.issuer), blocker: issuerBlocker(fiscal.issuer), environment: fiscal.issuer?.environment ?? null, hasAccount: !!account },
    totals: {
      pending: sum(real.filter((i) => i.state === 'PENDING'), (i) => i.amount),
      overdue: sum(real.filter((i) => i.state === 'OVERDUE'), (i) => i.totalDue),
      overdueCount: real.filter((i) => i.state === 'OVERDUE').length,
      paidThisYear: sum(real.filter((i) => i.state === 'PAID' && (i.paidAt ?? '') >= `${yearStart}-01`), (i) => i.totalDue),
    },
  });
});

// PATCH /invoices/:id — número de factura de ARCA, nota interna o prórroga del vencimiento
export const updateInvoice = asyncHandler(async (req, res) => {
  const invoice = await find(Number(req.params.id));
  const input = req.body as { dueDate?: string; fiscalNumber?: string | null; note?: string | null };
  if (input.dueDate && invoice.status !== 'PENDING') throw conflict('Solo se puede cambiar el vencimiento de una cuenta pendiente.');
  const before = snapshot(invoice);
  await invoice.update({
    ...(input.dueDate ? { dueDate: input.dueDate, reminderSentAt: null, overdueNoticeAt: null } : {}),
    ...(input.fiscalNumber !== undefined ? { fiscalNumber: input.fiscalNumber || null } : {}),
    ...(input.note !== undefined ? { note: input.note || null } : {}),
  });
  await log(req, invoice, 'update', before);
  res.json({ ...invoiceView(invoice), note: invoice.note });
});

// POST /invoices/:id/pay
export const payInvoiceHandler = asyncHandler(async (req, res) => {
  const invoice = await find(Number(req.params.id));
  if (invoice.status !== 'PENDING') throw conflict(invoice.status === 'PAID' ? 'Esa cuenta ya está pagada.' : 'Esa cuenta está anulada.');
  const input = req.body as { paidAt?: string; interestAmount?: number; fiscalNumber?: string | null; note?: string | null };
  if (input.paidAt && input.paidAt > todayLocal()) throw badRequest('La fecha de pago no puede ser futura.');
  const before = snapshot(invoice);
  await payInvoice(invoice, input, req.user!.id);
  // Si el colegio había informado la transferencia, queda confirmada con este pago.
  await SchoolInvoicePayment.update({ status: 'APPROVED', reviewedById: req.user!.id, reviewedAt: new Date() }, { where: { invoiceId: invoice.id, status: 'PENDING' } });
  await log(req, invoice, 'pay', before);
  res.json({ ...invoiceView(invoice), note: invoice.note });
});

// POST /invoices/:id/cancel
export const cancelInvoice = asyncHandler(async (req, res) => {
  const invoice = await find(Number(req.params.id));
  if (invoice.status !== 'PENDING') throw conflict('Solo se puede anular una cuenta pendiente. Si está pagada, primero reabrila.');
  const before = snapshot(invoice);
  const note = (req.body as { note?: string | null }).note;
  await invoice.update({ status: 'CANCELLED', closedById: req.user!.id, ...(note !== undefined ? { note: note || null } : {}) });
  await log(req, invoice, 'cancel', before);
  res.json({ ...invoiceView(invoice), note: invoice.note });
});

// POST /invoices/:id/reopen — deshace un pago o una anulación cargados por error
export const reopenInvoice = asyncHandler(async (req, res) => {
  const invoice = await find(Number(req.params.id));
  if (invoice.status === 'PENDING') throw conflict('Esa cuenta ya está pendiente.');
  const before = snapshot(invoice);
  await invoice.update({ status: 'PENDING', paidAt: null, interestAmount: null, paidAmount: null, closedById: null });
  await log(req, invoice, 'reopen', before);
  res.json({ ...invoiceView(invoice), note: invoice.note });
});

// POST /invoices/:id/recalculate — vuelve a calcular una cuenta pendiente con el acuerdo como está hoy
export const recalculateInvoiceHandler = asyncHandler(async (req, res) => {
  const invoice = await find(Number(req.params.id));
  if (invoice.status !== 'PENDING') throw conflict('Solo se puede recalcular una cuenta pendiente.');
  const before = snapshot(invoice);
  const updated = await recalculateInvoice(invoice);
  if (!updated) throw conflict('Con el acuerdo de hoy esa cuenta daría $0 o no hay acuerdo para ese mes. Si no corresponde cobrarla, anulala.');
  await log(req, invoice, 'recalculate', before);
  res.json({ ...invoiceView(invoice), note: invoice.note });
});
