/**
 * Facturas del colegio a las familias (ARCA), con el CUIT y el certificado del propio colegio.
 * Quien cobra (payments:update) emite la factura de los cobros ya pagados, de a una o todas las pendientes;
 * la familia ve y descarga las suyas en "Pagos". El certificado lo carga el equipo de Sentryx: acá no se toca.
 */
import { Op, QueryTypes } from 'sequelize';
import { z } from 'zod';
import { FiscalInvoice, sequelize } from '../models';
import { asyncHandler, conflict, forbidden, notFound } from '../lib/http';
import { audit } from '../services/audit';
import { SchoolSession } from '../services/schoolSession';
import { Entity, Action } from '../constants/permissions';
import { issuerBlocker, issuerView } from '../services/arca/issuer';
import { createFamilyInvoice, fiscalDocument, fiscalSummary, retryFamilyInvoice, schoolIssuer, unbilledGroups, type Scope } from '../services/fiscal';
import * as V from '../validators/fiscal.validator';

const round = (n: number) => Math.round(n * 100) / 100;
const scopeOf = (session: SchoolSession): Scope => ({ all: session.scope.all, divisionIds: session.scope.divisionIds, academicYearId: session.academicYearId ?? null });

/** Alumnos que la persona puede ver (null = todos). */
const scopedStudentIds = async (session: SchoolSession) => {
  if (session.scope.all) return null;
  const rows = (await sequelize.query(`SELECT e."studentId" FROM "Enrollment" e WHERE e."academicYearId" = :yid AND e.status = 'ACTIVE' AND e."divisionId" IN (:divs)`, {
    replacements: { yid: session.academicYearId ?? 0, divs: session.scope.divisionIds.length ? session.scope.divisionIds : [0] },
    type: QueryTypes.SELECT,
  })) as Array<{ studentId: number }>;
  return rows.map((r) => r.studentId);
};

const logIssue = (session: SchoolSession, inv: FiscalInvoice, action: string) =>
  audit({ schoolId: session.schoolId, userId: session.userId, entity: 'FiscalInvoice', entityId: inv.id, action, after: { status: inv.status, number: inv.number, cae: inv.cae, environment: inv.environment, amount: inv.amount, chargeIds: inv.chargeIds } });

// GET /fiscal/status — si el colegio factura por ARCA y con qué datos (solo lectura)
export const getStatus = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const issuer = await schoolIssuer(session.schoolId);
  if (!issuer) return res.json({ active: false, blocker: 'El colegio todavía no tiene cargada la facturación de ARCA. La configura el equipo de Sentryx con el certificado del colegio.', issuer: null });
  const view = issuerView(issuer);
  // Sin la prueba de conexión ni el asunto del certificado: al colegio le alcanza con saber qué está cargado y hasta cuándo.
  res.json({
    active: !view.blocker,
    blocker: view.blocker,
    issuer: {
      cuit: view.cuit, legalName: view.legalName, address: view.address, ivaConditionLabel: view.ivaConditionLabel, pointOfSale: view.pointOfSale, voucherLabel: view.voucherLabel,
      voucherType: view.voucherType, environment: view.environment, enabled: view.enabled, invoiceFrom: view.invoiceFrom, certificateExpiresAt: view.certificate?.notAfter ?? null,
    },
  });
});

// GET /fiscal/pending — pagos sin facturar, agrupados como saldrían las facturas
export const getPending = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const issuer = await schoolIssuer(session.schoolId);
  if (issuerBlocker(issuer) || !issuer) return res.json({ count: 0, total: 0, groups: [] });
  const groups = await unbilledGroups(session.schoolId, issuer, scopeOf(session));
  res.json({ count: groups.length, total: round(groups.reduce((t, g) => t + g.amount, 0)), groups: groups.slice(0, 200) });
});

// GET /fiscal/invoices
export const listInvoices = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const { status, q, page, limit } = req.query as unknown as z.infer<typeof V.listInvoices.query>;
  const students = await scopedStudentIds(session);
  const where: Record<string | symbol, unknown> = { schoolId: session.schoolId, kind: 'FAMILY' };
  if (status === 'AUTHORIZED') where.status = 'AUTHORIZED';
  if (status === 'PROBLEM') where.status = { [Op.ne]: 'AUTHORIZED' };
  if (students) where.studentId = students.length ? students : [0];
  if (q) where[Op.or] = [{ receiverName: { [Op.iLike]: `%${q}%` } }, { docNumber: { [Op.like]: `${q.replace(/\D/g, '') || '-'}%` } }, sequelize.where(sequelize.cast(sequelize.col('items'), 'text'), { [Op.iLike]: `%${q}%` })];
  const { rows, count } = await FiscalInvoice.findAndCountAll({ where, order: [['id', 'DESC']], limit, offset: (page - 1) * limit });
  const [totals] = (await sequelize.query(
    `SELECT COUNT(*) FILTER (WHERE status = 'AUTHORIZED' AND environment = 'PRODUCCION')::int AS authorized,
            COALESCE(SUM(amount) FILTER (WHERE status = 'AUTHORIZED' AND environment = 'PRODUCCION'), 0)::float AS "authorizedAmount",
            COUNT(*) FILTER (WHERE status = 'AUTHORIZED' AND environment <> 'PRODUCCION')::int AS test,
            COUNT(*) FILTER (WHERE status <> 'AUTHORIZED')::int AS problems
       FROM "FiscalInvoice" WHERE "schoolId" = :sid AND kind = 'FAMILY' ${students ? 'AND "studentId" IN (:students)' : ''}`,
    { replacements: { sid: session.schoolId, students: students?.length ? students : [0] }, type: QueryTypes.SELECT }
  )) as Array<{ authorized: number; authorizedAmount: number; test: number; problems: number }>;
  res.json({ data: rows.map(fiscalSummary), totals, pagination: { totalItems: count, currentPage: page, totalPages: Math.max(1, Math.ceil(count / limit)) } });
});

// POST /fiscal/invoices — factura de cobros pagados de un alumno
export const createInvoice = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const { chargeIds } = req.body as z.infer<typeof V.createInvoice.body>;
  const inv = await createFamilyInvoice(session.schoolId, session.userId, chargeIds, scopeOf(session));
  await logIssue(session, inv, 'issue');
  res.status(201).json(fiscalSummary(inv));
});

/**
 * Emite una tanda de las facturas pendientes. La pantalla llama varias veces hasta terminar, mostrando el avance.
 * Si la cantidad o el total ya no son los de la vista previa, no emite nada; si ARCA no responde, corta la tanda.
 */
// POST /fiscal/invoices/batch
export const batchInvoices = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const { expectedCount, expectedTotal, limit } = req.body as z.infer<typeof V.batchInvoices.body>;
  const issuer = await schoolIssuer(session.schoolId);
  const blocker = issuerBlocker(issuer);
  if (blocker || !issuer) throw conflict(blocker ?? 'No se puede facturar.');
  const groups = await unbilledGroups(session.schoolId, issuer, scopeOf(session));
  const total = round(groups.reduce((t, g) => t + g.amount, 0));
  if (groups.length !== expectedCount || Math.abs(total - expectedTotal) >= 0.01) throw conflict('Los pagos sin facturar cambiaron desde que abriste la vista previa. Volvé a mirarla antes de emitir.');
  let issued = 0;
  let failed = 0;
  let issuedAmount = 0;
  let stopped: string | null = null;
  for (const group of groups.slice(0, limit)) {
    let inv: FiscalInvoice;
    try {
      inv = await createFamilyInvoice(session.schoolId, session.userId, group.chargeIds, scopeOf(session));
    } catch {
      // Otra persona facturó ese pago recién, o dejó de estar pagado: se saltea.
      continue;
    }
    await logIssue(session, inv, 'issue-batch');
    if (inv.status === 'AUTHORIZED') {
      issued++;
      issuedAmount = round(issuedAmount + inv.amount);
      continue;
    }
    // Al primer comprobante que ARCA no autoriza se corta: casi siempre es un problema que se repite en todos.
    failed++;
    stopped = inv.message ?? 'ARCA no autorizó el comprobante.';
    break;
  }
  const left = await unbilledGroups(session.schoolId, issuer, scopeOf(session));
  res.json({ issued, failed, issuedAmount, stopped, remaining: left.length, remainingTotal: round(left.reduce((t, g) => t + g.amount, 0)) });
});

const findInvoice = async (session: SchoolSession, id: number) => {
  const inv = await FiscalInvoice.findOne({ where: { id, schoolId: session.schoolId } });
  if (!inv) throw notFound();
  return inv;
};

const assertStaffScope = async (session: SchoolSession, inv: FiscalInvoice) => {
  const students = await scopedStudentIds(session);
  if (students && (!inv.studentId || !students.includes(inv.studentId))) throw forbidden('Ese alumno está fuera de tu alcance.');
};

// POST /fiscal/invoices/:id/retry
export const retryInvoice = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const inv = await findInvoice(session, Number(req.params.id));
  if (inv.kind !== 'FAMILY') throw notFound();
  await assertStaffScope(session, inv);
  if (inv.status === 'AUTHORIZED') throw conflict('Esa factura ya está autorizada.');
  const result = await retryFamilyInvoice(inv);
  await logIssue(session, result, 'retry');
  res.json(fiscalSummary(result));
});

/**
 * Descarta un comprobante que ARCA nunca autorizó (rechazado, o que no llegó a pedirse): los cobros vuelven a quedar
 * "sin facturar". Uno en duda (se pidió un número y no hubo respuesta) no se descarta: primero hay que reintentar.
 */
// DELETE /fiscal/invoices/:id
export const discardInvoice = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const inv = await findInvoice(session, Number(req.params.id));
  if (inv.kind !== 'FAMILY') throw notFound();
  await assertStaffScope(session, inv);
  if (inv.status === 'AUTHORIZED') throw conflict('Una factura autorizada por ARCA no se borra: solo se anula con una nota de crédito.');
  if (inv.number !== null && inv.number !== undefined) throw conflict('Ese comprobante quedó en duda: primero tocá Reintentar para saber si ARCA lo autorizó.');
  await audit({ schoolId: session.schoolId, userId: session.userId, entity: 'FiscalInvoice', entityId: inv.id, action: 'discard', before: { status: inv.status, message: inv.message, amount: inv.amount, chargeIds: inv.chargeIds } });
  await inv.destroy();
  res.status(204).end();
});

/**
 * El comprobante completo. Lo ven: quien cobra (facturas a las familias), quien ve la facturación del colegio
 * (la factura de Sentryx) y la familia del alumno (solo las autorizadas y reales, nunca las de prueba).
 */
// GET /fiscal/invoices/:id
export const getInvoice = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const inv = await findInvoice(session, Number(req.params.id));
  const real = inv.status === 'AUTHORIZED' && inv.environment === 'PRODUCCION';
  if (inv.kind === 'PLATFORM') {
    if (!session.can(Entity.BILLING, Action.READ) || !real) throw notFound();
  } else if (session.can(Entity.PAYMENTS, Action.READ)) {
    await assertStaffScope(session, inv);
  } else if (!(real && inv.studentId && session.childIds.includes(inv.studentId))) throw notFound();
  res.json(await fiscalDocument(inv));
});

// GET /fiscal/mine — facturas de mis hijos
export const getMine = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  if (!session.childIds.length) return res.json([]);
  const rows = await FiscalInvoice.findAll({ where: { schoolId: session.schoolId, kind: 'FAMILY', status: 'AUTHORIZED', environment: 'PRODUCCION', studentId: session.childIds }, order: [['id', 'DESC']], limit: 100 });
  res.json(rows.map((r) => {
    const s = fiscalSummary(r);
    return { id: s.id, label: s.label, number: s.number, amount: s.amount, issueDate: s.issueDate, items: s.items, studentId: s.studentId };
  }));
});
