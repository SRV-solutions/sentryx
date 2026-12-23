/**
 * CUENTA MENSUAL DE CADA COLEGIO (lo que le paga a Sentryx)
 *
 * Si el acuerdo vigente tiene la cuenta mensual activada (SchoolContract.invoicing), al empezar cada mes
 * que se factura se emite la cuenta de ese mes:
 *  - se paga a mes iniciado: la cuenta de marzo se emite el 1 de marzo;
 *  - se calcula con las personas que tuvieron acceso el mes anterior, al precio del acuerdo del mes que se cobra;
 *  - vence el día pactado (por defecto, el 15). Si se emite tarde, nunca vence antes de MIN_DAYS_TO_PAY días;
 *  - pasado el vencimiento suma un interés simple, en % mensual, proporcional a los días de atraso.
 * Sin acuerdo, o con la cuenta mensual apagada, no se emite nada.
 * La cuenta queda congelada al emitirse. No es el comprobante fiscal: la factura la emite SRV por ARCA
 * (services/fiscal.ts): sale sola al emitirse la cuenta si el emisor de SRV está activo; si no, se anota a mano.
 */
import { Op } from 'sequelize';
import { School, SchoolContract, SchoolInvoice, UserRole } from '../models';
import { RoleCode } from '../constants/roles';
import { Category, CATEGORIES } from '../constants/school';
import { cycleOf, todayLocal } from '../lib/cycles';
import { contractFor } from './contracts';
import { BillingLine, priceCycleWith } from './billing';
import { notify } from './notifications';
import { autoIssuePlatformFiscal, issueSchoolInvoiceFiscal, platformBlocker, platformIssuer } from './fiscal';

/** Si la cuenta se emite con el mes avanzado, el colegio tiene al menos estos días para pagarla. */
export const MIN_DAYS_TO_PAY = 7;
/** Días antes del vencimiento en que se manda el recordatorio. */
const REMINDER_DAYS = 3;

const round = (n: number) => Math.round(n * 100) / 100;
const pad = (n: number) => String(n).padStart(2, '0');
const DAY = 86_400_000;

export const previousCycle = (cycle: string) => {
  const [y, m] = cycle.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`;
};

const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
/** '2027-03' → 'marzo de 2027' */
export const monthName = (cycle: string) => `${MONTHS[Number(cycle.slice(5)) - 1]} de ${cycle.slice(0, 4)}`;
/** '2027-03-15' → '15/03/2027' */
const shortDate = (date: string) => `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)}`;
const money = (n: number) => `$${Math.round(n).toLocaleString('es-AR')}`;

/** Días de `from` a `to` (fechas 'YYYY-MM-DD'). */
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);

/** Interés por mora: simple y proporcional a los días (un mes = 30 días). Con 4% mensual, 30 días de atraso = 4%. */
export const lateInterest = (amount: number, ratePct: number, dueDate: string, onDate: string) => {
  const daysLate = Math.max(0, daysBetween(dueDate, onDate));
  return { daysLate, interest: round((amount * ratePct * daysLate) / 100 / 30) };
};

/** Vencimiento: el día pactado del mes que se cobra; si la cuenta salió tarde, MIN_DAYS_TO_PAY días después de emitida. */
export const dueDateFor = (cycle: string, dueDay: number, issuedOn: string) => {
  const agreed = `${cycle}-${pad(Math.min(28, Math.max(1, dueDay)))}`;
  const floor = addDays(issuedOn, MIN_DAYS_TO_PAY);
  return agreed >= floor ? agreed : floor;
};

/** ¿El acuerdo factura ese mes? (ej: de marzo a diciembre; enero y febrero no). */
export const billsCycle = (contract: Pick<SchoolContract, 'invoicing' | 'billedMonths'>, cycle: string) =>
  !!contract.invoicing && (!contract.billedMonths?.length || contract.billedMonths.includes(Number(cycle.slice(5))));

/** Importe de un mes: personas con acceso del mes anterior, al precio del acuerdo. */
const buildInvoice = async (contract: SchoolContract, cycle: string) => {
  const basisCycle = previousCycle(cycle);
  const { lines, charge } = await priceCycleWith(contract.schoolId, basisCycle, contract);
  const byCategory = Object.fromEntries(CATEGORIES.map((c) => [c, 0])) as Record<Category, number>;
  for (const l of lines) byCategory[l.category]++;
  return { basisCycle, people: lines.length, amount: charge.total, detail: { charge, byCategory }, lines };
};

/** A quién se le avisa en el colegio: quien ve la facturación (Representante Legal). */
const schoolPayers = async (schoolId: number) =>
  (await UserRole.findAll({ where: { schoolId, role: RoleCode.REPRESENTANTE_LEGAL, active: true }, attributes: ['userId'], raw: true })).map((r) => r.userId);

const platformTeam = async () =>
  (await UserRole.findAll({ where: { role: RoleCode.SUPERADMIN, active: true }, attributes: ['userId'], raw: true })).map((r) => r.userId);

/**
 * Emite la cuenta del mes en curso de un colegio, si corresponde y todavía no existe. Idempotente.
 * Solo el mes en curso: no se emiten cuentas de meses pasados.
 */
export const ensureInvoice = async (schoolId: number) => {
  const cycle = cycleOf();
  const existing = await SchoolInvoice.findOne({ where: { schoolId, cycle }, attributes: { exclude: ['lines'] } });
  if (existing) return existing;
  const contract = await contractFor(schoolId, cycle);
  if (!contract || !billsCycle(contract, cycle)) return null;
  const school = await School.findByPk(schoolId, { attributes: ['id', 'name', 'active'] });
  if (!school?.active) return null;
  const built = await buildInvoice(contract, cycle);
  if (built.amount <= 0) return null;
  const issuedAt = new Date();
  let invoice: SchoolInvoice;
  let created: boolean;
  try {
    [invoice, created] = await SchoolInvoice.findOrCreate({
      where: { schoolId, cycle },
      defaults: {
        schoolId,
        contractId: contract.id,
        cycle,
        ...built,
        issuedAt,
        dueDate: dueDateFor(cycle, contract.dueDay, todayLocal(issuedAt)),
        lateRateMonthly: contract.lateRateMonthly,
        paymentInfo: contract.paymentInfo ?? null,
      },
    });
  } catch (err) {
    // Dos procesos a la vez: la que ganó ya está guardada.
    const saved = await SchoolInvoice.findOne({ where: { schoolId, cycle } });
    if (!saved) throw err;
    return saved;
  }
  if (created) {
    // Factura de ARCA: si el emisor de SRV está activo y el colegio tiene sus datos fiscales, se pide sola (sin
    // demorar la cuenta). Si falla, queda pendiente con el motivo y se reintenta desde Facturación global.
    const fiscalBlocker = platformBlocker(await platformIssuer(), await School.findByPk(schoolId, { attributes: ['isDemo', 'fiscalData'] }));
    if (!fiscalBlocker) issueSchoolInvoiceFiscal(invoice.id, null).catch((err) => console.error('[arca] cuenta', invoice.id, (err as Error).message));
    notify({
      schoolId, userIds: await schoolPayers(schoolId),
      title: `Cuenta de Sentryx de ${monthName(cycle)}`,
      message: `Total a pagar: ${money(invoice.amount)}. Vence el ${shortDate(invoice.dueDate)}. En Facturación están el detalle y los datos para transferir.`,
      type: 'payment',
      link: '/facturacion',
      email: 'always',
    });
    notify({
      userIds: await platformTeam(),
      title: `Cuenta emitida: ${school.name}`,
      message: `${monthName(cycle)}: ${money(invoice.amount)} por ${invoice.people} personas. Vence el ${shortDate(invoice.dueDate)}. ${fiscalBlocker ? `La factura de ARCA no sale sola: ${fiscalBlocker}` : 'La factura de ARCA se está emitiendo sola.'}`,
      type: 'payment',
      link: '/plataforma/facturacion',
      email: 'fallback',
    });
  }
  return invoice;
};

/** Recordatorio antes del vencimiento y aviso de mora al día siguiente. Cada uno se manda una sola vez. */
export const sendInvoiceReminders = async () => {
  const today = todayLocal();
  const pending = await SchoolInvoice.findAll({
    where: { status: 'PENDING', [Op.or]: [{ reminderSentAt: null, dueDate: { [Op.between]: [today, addDays(today, REMINDER_DAYS)] } }, { overdueNoticeAt: null, dueDate: { [Op.lt]: today } }] },
    attributes: { exclude: ['lines'] },
  });
  for (const inv of pending) {
    const overdue = inv.dueDate < today;
    const field = overdue ? 'overdueNoticeAt' : 'reminderSentAt';
    // Marca primero: si dos procesos corren juntos, avisa uno solo.
    const [claimed] = await SchoolInvoice.update({ [field]: new Date() }, { where: { id: inv.id, status: 'PENDING', [field]: null } });
    if (!claimed) continue;
    const payers = await schoolPayers(inv.schoolId);
    if (!overdue) {
      const left = daysBetween(today, inv.dueDate);
      notify({
        schoolId: inv.schoolId, userIds: payers,
        title: `La cuenta de Sentryx de ${monthName(inv.cycle)} vence ${left === 0 ? 'hoy' : left === 1 ? 'mañana' : `el ${shortDate(inv.dueDate)}`}`,
        message: `Total a pagar: ${money(inv.amount)}. Después del vencimiento suma un interés del ${inv.lateRateMonthly}% mensual, proporcional a los días de atraso.`,
        type: 'payment',
        link: '/facturacion',
        email: 'always',
      });
      continue;
    }
    const { daysLate, interest } = lateInterest(inv.amount, inv.lateRateMonthly, inv.dueDate, today);
    notify({
      schoolId: inv.schoolId, userIds: payers,
      title: `La cuenta de Sentryx de ${monthName(inv.cycle)} está vencida`,
      message: `Venció el ${shortDate(inv.dueDate)}. Suma un interés del ${inv.lateRateMonthly}% mensual, proporcional a los días de atraso: a hoy son ${money(inv.amount + interest)}.`,
      type: 'payment',
      link: '/facturacion',
      email: 'always',
    });
    const school = await School.findByPk(inv.schoolId, { attributes: ['name'] });
    notify({
      userIds: await platformTeam(),
      title: `Cuenta vencida: ${school?.name ?? 'colegio'}`,
      message: `${monthName(inv.cycle)}: ${money(inv.amount)}, ${daysLate} ${daysLate === 1 ? 'día' : 'días'} de atraso.`,
      type: 'payment',
      link: '/plataforma/facturacion',
      email: 'fallback',
    });
  }
};

/** Tarea periódica: emite las cuentas del mes de los colegios con la cuenta mensual activada y manda los avisos. */
export const runInvoicing = async () => {
  const cycle = cycleOf();
  const contracts = await SchoolContract.findAll({ where: { invoicing: true, startCycle: { [Op.lte]: cycle }, endCycle: { [Op.gte]: cycle } }, attributes: ['schoolId'] });
  for (const c of contracts) {
    try {
      await ensureInvoice(c.schoolId);
    } catch (err) {
      console.error('[invoices] colegio', c.schoolId, err);
    }
  }
  // Facturas de ARCA de las cuentas del mes que todavía no la tienen (o quedaron en duda).
  await autoIssuePlatformFiscal().catch((err) => console.error('[arca] tarea', err));
  await sendInvoiceReminders();
};

export type InvoiceState = 'PENDING' | 'OVERDUE' | 'PAID' | 'CANCELLED';

/** La cuenta como se muestra: con su estado a hoy, los días de atraso, el interés y el total actualizado. */
export const invoiceView = (inv: SchoolInvoice, today = todayLocal()) => {
  const pending = inv.status === 'PENDING';
  const late = pending
    ? lateInterest(inv.amount, inv.lateRateMonthly, inv.dueDate, today)
    : { daysLate: inv.status === 'PAID' && inv.paidAt ? Math.max(0, daysBetween(inv.dueDate, inv.paidAt)) : 0, interest: inv.interestAmount ?? 0 };
  const state: InvoiceState = pending ? (late.daysLate > 0 ? 'OVERDUE' : 'PENDING') : inv.status;
  return {
    id: inv.id,
    schoolId: inv.schoolId,
    cycle: inv.cycle,
    basisCycle: inv.basisCycle,
    people: inv.people,
    amount: inv.amount,
    detail: inv.detail,
    issuedAt: inv.issuedAt,
    dueDate: inv.dueDate,
    lateRateMonthly: inv.lateRateMonthly,
    paymentInfo: inv.paymentInfo,
    state,
    daysToDue: pending ? daysBetween(today, inv.dueDate) : null,
    daysLate: late.daysLate,
    interest: late.interest,
    /** Lo que hay que pagar hoy (o lo que se pagó). */
    totalDue: inv.status === 'PAID' ? inv.paidAmount ?? inv.amount : round(inv.amount + late.interest),
    paidAt: inv.paidAt,
    fiscalNumber: inv.fiscalNumber,
  };
};

/** Marca la cuenta como pagada. El interés es el que corresponde a la fecha de pago, salvo que se indique otro (0 = condonado). */
export const payInvoice = async (inv: SchoolInvoice, input: { paidAt?: string; interestAmount?: number; fiscalNumber?: string | null; note?: string | null }, userId: number) => {
  const paidAt = input.paidAt ?? todayLocal();
  const interest = input.interestAmount ?? lateInterest(inv.amount, inv.lateRateMonthly, inv.dueDate, paidAt).interest;
  await inv.update({
    status: 'PAID',
    paidAt,
    interestAmount: round(interest),
    paidAmount: round(inv.amount + interest),
    ...(input.fiscalNumber !== undefined ? { fiscalNumber: input.fiscalNumber || null } : {}),
    ...(input.note !== undefined ? { note: input.note || null } : {}),
    closedById: userId,
  });
  notify({
    schoolId: inv.schoolId, userIds: await schoolPayers(inv.schoolId),
    title: `Pago registrado: cuenta de Sentryx de ${monthName(inv.cycle)}`,
    message: `Registramos el pago de ${money(inv.paidAmount ?? inv.amount)}. Gracias.`,
    type: 'payment',
    link: '/facturacion',
    email: 'fallback',
  });
  return inv;
};

/** Vuelve a calcular una cuenta pendiente con el acuerdo y las personas como están hoy (por si el acuerdo se corrigió). */
export const recalculateInvoice = async (inv: SchoolInvoice) => {
  const contract = await contractFor(inv.schoolId, inv.cycle);
  if (!contract) return null;
  const built = await buildInvoice(contract, inv.cycle);
  if (built.amount <= 0) return null;
  await inv.update({
    ...built,
    contractId: contract.id,
    dueDate: dueDateFor(inv.cycle, contract.dueDay, todayLocal(inv.issuedAt)),
    lateRateMonthly: contract.lateRateMonthly,
    paymentInfo: contract.paymentInfo ?? null,
  });
  return inv;
};

export type InvoiceLine = BillingLine;
