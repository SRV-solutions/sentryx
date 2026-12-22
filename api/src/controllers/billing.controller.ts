/** Dashboard de facturación: Representante Legal (su colegio) y superadmin de Sentryx (todos). */
import { z } from 'zod';
import { asyncHandler, conflict, badRequest, forbidden, notFound } from '../lib/http';
import { billingFor, availableCycles, cycleOf } from '../services/billing';
import { School, SchoolInvoice, SchoolInvoicePayment, User, UserRole } from '../models';
import { contractFor } from '../services/contracts';
import { todayLocal } from '../lib/cycles';
import { ensureInvoice, invoiceView, billsCycle, monthName } from '../services/schoolInvoices';
import { platformFiscalStates } from '../services/fiscal';
import { audit } from '../services/audit';
import { notify } from '../services/notifications';
import { RoleCode } from '../constants/roles';
import { billingFile, srvAccount, transferView } from './arca.controller';
import * as FiscalValidator from '../validators/fiscal.validator';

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
  const visible = rows.filter((r) => r.status !== 'CANCELLED');
  const [account, fiscal, transfers] = await Promise.all([
    srvAccount(),
    platformFiscalStates(visible),
    visible.length ? SchoolInvoicePayment.findAll({ where: { schoolId, invoiceId: visible.map((r) => r.id) }, order: [['id', 'ASC']] }) : [],
  ]);
  const lastTransfer = new Map(transfers.map((t) => [t.invoiceId, t]));
  const invoices = visible.map((r) => {
    const f = fiscal.states.get(r.id)?.fiscal;
    const t = lastTransfer.get(r.id);
    return {
      ...invoiceView(r, today),
      // La factura de ARCA se muestra solo si es real (autorizada y de producción): las de prueba no valen.
      fiscal: f && f.status === 'AUTHORIZED' && f.environment === 'PRODUCCION' ? { id: f.id, number: f.number, cae: f.cae, issueDate: f.issueDate } : null,
      transfer: t ? transferView(t) : null,
    };
  });
  res.json({
    today,
    currentCycle: cycle,
    // Cuenta bancaria de SRV para transferir (si no está cargada, queda el texto del acuerdo: paymentInfo).
    account,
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

/**
 * El colegio informa que transfirió a la cuenta de SRV, con el comprobante. La cuenta sigue pendiente hasta que el
 * equipo de Sentryx confirma que el dinero entró (ahí pasa a pagada) o la rechaza con un motivo.
 */
// POST /billing/invoices/:id/transfer
export const reportTransfer = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const input = req.body as z.infer<typeof FiscalValidator.reportTransfer.body>;
  const invoice = await SchoolInvoice.findOne({ where: { id: Number(req.params.id), schoolId: session.schoolId }, attributes: { exclude: ['lines'] } });
  if (!invoice || invoice.status === 'CANCELLED') throw notFound();
  if (invoice.status === 'PAID') throw conflict('Esa cuenta ya figura pagada.');
  if (await SchoolInvoicePayment.count({ where: { invoiceId: invoice.id, status: 'PENDING' } })) throw conflict('Ya informaste una transferencia por esa cuenta: Sentryx la está revisando.');
  const file = await billingFile(session.schoolId, session.userId, input.fileId);
  if (!file) throw badRequest('Subí el comprobante de la transferencia (foto o PDF) antes de enviar.');
  if (await SchoolInvoicePayment.count({ where: { fileId: file.id } })) throw conflict('Ese archivo ya se usó en otra transferencia.');
  const transfer = await SchoolInvoicePayment.create({
    schoolId: session.schoolId, invoiceId: invoice.id, amount: input.amount, paidOn: input.paidOn, operationNumber: input.operationNumber ?? null, fileId: file.id, note: input.note ?? null, reportedById: session.userId,
  });
  await audit({ schoolId: session.schoolId, userId: session.userId, entity: 'SchoolInvoicePayment', entityId: transfer.id, action: 'create', after: { invoiceId: invoice.id, amount: input.amount, paidOn: input.paidOn, operationNumber: input.operationNumber ?? null } });
  const [school, who, team] = await Promise.all([
    School.findByPk(session.schoolId, { attributes: ['name'] }),
    User.findByPk(session.userId, { attributes: ['firstName', 'lastName'] }),
    UserRole.findAll({ where: { role: RoleCode.SUPERADMIN, active: true }, attributes: ['userId'], raw: true }),
  ]);
  notify({
    userIds: team.map((r) => r.userId as number),
    title: `Transferencia informada: ${school?.name ?? 'un colegio'}`,
    message: `${who ? `${who.firstName} ${who.lastName}` : 'El colegio'} informó $${Math.round(input.amount).toLocaleString('es-AR')} por la cuenta de ${monthName(invoice.cycle)}. Revisá que haya entrado y confirmala.`,
    type: 'payment',
    link: '/plataforma/facturacion',
    email: 'fallback',
  });
  res.status(201).json(transferView(transfer));
});
