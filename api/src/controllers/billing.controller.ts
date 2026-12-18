/** Dashboard de facturación: Representante Legal (su colegio) y superadmin de Sentryx (todos). */
import { asyncHandler, forbidden, notFound } from '../lib/http';
import { billingFor, availableCycles, cycleOf } from '../services/billing';
import { School, SchoolInvoice } from '../models';
import { contractFor } from '../services/contracts';
import { todayLocal } from '../lib/cycles';
import { ensureInvoice, invoiceView, billsCycle } from '../services/schoolInvoices';

// GET /billing
export const getSchoolBilling = asyncHandler(async (req, res) => {
    const session = req.schoolSession!;
    const cycle = (req.query as { cycle?: string }).cycle ?? cycleOf();
    if (cycle > cycleOf()) throw forbidden('Ese ciclo todavía no empezó.');
    const [summary, cycles, school] = await Promise.all([billingFor(session.schoolId, cycle), availableCycles(session.schoolId), School.findByPk(session.schoolId, { attributes: ['isDemo'] })]);
    // Colegio de demostración: la cuenta se muestra como ejemplo, pero no se cobra.
    res.json({ ...summary, cycles, currentCycle: cycleOf(), priceSource: 'BILLING_PRICE_ARS', demo: !!school?.isDemo });
  });

// GET /billing/invoices
export const listSchoolInvoices = asyncHandler(async (req, res) => {
  const { schoolId } = req.schoolSession!;
  // Si la tarea de cada hora no pasó todavía, la cuenta del mes se emite al abrir la pantalla.
  await ensureInvoice(schoolId).catch((err) => console.error('[invoices] emitir', err));
  const cycle = cycleOf();
  const today = todayLocal();
  const [rows, contract] = await Promise.all([
    SchoolInvoice.findAll({ where: { schoolId }, attributes: { exclude: ['lines'] }, order: [['cycle', 'DESC']], limit: 36 }),
    contractFor(schoolId, cycle),
  ]);
  const invoices = rows.filter((r) => r.status !== 'CANCELLED').map((r) => invoiceView(r, today));
  res.json({
    today,
    currentCycle: cycle,
    invoices,
    // Condiciones vigentes, para explicar cómo se cobra aunque todavía no haya ninguna cuenta.
    terms: contract?.invoicing
      ? { dueDay: contract.dueDay, lateRateMonthly: contract.lateRateMonthly, billedMonths: contract.billedMonths ?? null, billsThisMonth: billsCycle(contract, cycle), paymentInfo: contract.paymentInfo ?? null }
      : null,
  });
});

// GET /billing/invoices/:id — con el detalle persona por persona
export const getSchoolInvoice = asyncHandler(async (req, res) => {
  const invoice = await SchoolInvoice.findOne({ where: { id: Number(req.params.id), schoolId: req.schoolSession!.schoolId } });
  if (!invoice || invoice.status === 'CANCELLED') throw notFound();
  res.json({ ...invoiceView(invoice), lines: invoice.lines });
});
