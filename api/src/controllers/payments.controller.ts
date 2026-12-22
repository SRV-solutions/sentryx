/**
 * COBRO DE CUOTAS POR TRANSFERENCIA (models/school/payments.ts).
 *
 * Flujo: Administración emite las cuotas → la familia ve lo que debe y los datos de la cuenta del colegio →
 * transfiere y sube el comprobante (las cuotas pasan a "En revisión") → Administración o la Representante Legal
 * lo comparan con el extracto del banco y lo aprueban (cuotas pagadas) o lo rechazan con un motivo (vuelven a
 * pendientes). La plata va directo a la cuenta del colegio: Sentryx no la toca.
 */
import { Op, QueryTypes } from 'sequelize';
import { z } from 'zod';
import { FeeBatch, FeeCharge, FileAsset, PaymentAccount, PaymentProof, StudentGuardian, Student, User, UserRole, sequelize } from '../models';
import { asyncHandler, badRequest, conflict, forbidden, notFound } from '../lib/http';
import { audit } from '../services/audit';
import { notify } from '../services/notifications';
import { signFiles } from '../services/files';
import { SchoolSession } from '../services/schoolSession';
import { permissionsForRoles } from '../services/rbac';
import { staffRoleCodes } from '../services/roleRegistry';
import { Entity, Action, permissionKey } from '../constants/permissions';
import { RoleCode } from '../constants/roles';
import { todayLocal, cycleOf, cycleBounds } from '../lib/cycles';
import { FEE_KINDS } from '../models/school/payments';
import type { FeeAudience, FeeKind } from '../models/school/payments';
import * as V from '../validators/payments.validator';
import { audienceStudents, audienceLabel } from '../services/studentAudience';

const ars = (n: number) => n.toLocaleString('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 2 }).replace(/,00$/, '');
const dayLabel = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
export const FEE_KIND_LABELS: Record<FeeKind, string> = { CUOTA: 'Cuota', MATRICULA: 'Matrícula', SALIDA: 'Salida o campamento', EXTRAPROGRAMATICA: 'Extraprogramática', OTRO: 'Otro concepto' };

/** Suma meses a una fecha 'AAAA-MM-DD' sin pasarse de mes (31 de enero más un mes es 28 o 29 de febrero). */
export const addMonths = (iso: string, n: number) => {
  const [y, m, d] = iso.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return `${first.getUTCFullYear()}-${String(first.getUTCMonth() + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
};

/** Divide un total en n cuotas, al centavo: todas iguales y la última absorbe la diferencia. */
export const splitAmount = (total: number, n: number) => {
  const cents = Math.round(total * 100);
  const each = Math.floor(cents / n);
  return Array.from({ length: n }, (_, i) => (i === n - 1 ? cents - each * (n - 1) : each) / 100);
};

/** Nombre de las dos mitades de un cobro pagado en parte: "Cuota de marzo (pago parcial)" y "Cuota de marzo (saldo)". */
export const splitLabel = (concept: string, suffix: 'pago parcial' | 'saldo') => {
  const base = concept.replace(/ \((saldo|pago parcial)\)$/, '');
  return `${base.slice(0, 120 - suffix.length - 3).trimEnd()} (${suffix})`;
};

const query = <T>(sql: string, replacements: Record<string, unknown>) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT }) as Promise<T[]>;

// Búsqueda sin tildes ni mayúsculas, sin depender de la extensión unaccent (como en services/audience.ts).
const ACCENTS = ['áàäâãéèëêíìïîóòöôõúùüûñçÁÀÄÂÃÉÈËÊÍÌÏÎÓÒÖÔÕÚÙÜÛÑÇ', 'aaaaaeeeeiiiiooooouuuuncAAAAAEEEEIIIIOOOOOUUUUNC'];
const fold = (sqlExpr: string) => `lower(translate(${sqlExpr}, '${ACCENTS[0]}', '${ACCENTS[1]}'))`;
const foldJs = (v: string) => v.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

/** Clave para comparar números de operación: los dígitos sin ceros adelante (si tiene al menos 4); si no, el texto tal cual. */
const opKey = (v: string) => {
  const digits = v.replace(/[^0-9]/g, '');
  return digits.length >= 4 ? digits.replace(/^0+/, '') || '0' : v;
};
const OP_DIGITS = `regexp_replace(p."operationNumber", '[^0-9]', '', 'g')`;
const OP_KEY_SQL = `(CASE WHEN length(${OP_DIGITS}) >= 4 THEN COALESCE(NULLIF(ltrim(${OP_DIGITS}, '0'), ''), '0') ELSE p."operationNumber" END)`;

/** Si la persona mira un nivel (selector) o tiene alcance parcial, solo los alumnos de esos cursos. */
const scopeSql = (session: SchoolSession, alias = 'c') =>
  session.scope.all
    ? ''
    : `AND ${alias}."studentId" IN (SELECT e."studentId" FROM "Enrollment" e WHERE e."academicYearId" = :yid AND e.status = 'ACTIVE' AND e."divisionId" IN (:scopeDivs))`;
const scopeParams = (session: SchoolSession) => ({ yid: session.academicYearId ?? 0, scopeDivs: session.scope.divisionIds.length ? session.scope.divisionIds : [0] });

/** Quienes revisan comprobantes: los roles del colegio con payments:update (Administración y Representante Legal por defecto). */
const approverIds = async (schoolId: number, exceptUserId?: number) => {
  const key = permissionKey(Entity.PAYMENTS, Action.UPDATE);
  const codes: string[] = [];
  for (const code of staffRoleCodes(schoolId)) if ((await permissionsForRoles([code as RoleCode])).has(key)) codes.push(code);
  if (!codes.length) return [];
  const rows = await UserRole.findAll({ where: { schoolId, active: true, role: codes }, attributes: ['userId'], raw: true });
  return [...new Set(rows.map((r) => r.userId as number))].filter((id) => id !== exceptUserId);
};

/** Familiares que reciben avisos de esos alumnos. */
const guardiansOf = async (studentIds: number[]) =>
  studentIds.length
    ? [...new Set((await StudentGuardian.findAll({ where: { studentId: studentIds, active: true, receivesCommunications: true }, attributes: ['userId'], raw: true })).map((g) => g.userId as number))]
    : [];

// ======================= Cuenta del colegio =======================

// GET /payments/account
export const getAccount = asyncHandler(async (req, res) => {
  const account = await PaymentAccount.findOne({ where: { schoolId: req.schoolSession!.schoolId } });
  res.json(account ? { holder: account.holder, cuit: account.cuit, bank: account.bank, cbu: account.cbu, alias: account.alias, instructions: account.instructions, updatedAt: account.updatedAt } : null);
});

/** Cambiar los datos de la cuenta: queda auditado y se avisa a la Representante Legal (cambiar un CBU es el fraude típico). */
// PUT /payments/account
export const putAccount = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const input = req.body as z.infer<typeof V.putAccount.body>;
  const data = { holder: input.holder, cuit: input.cuit, bank: input.bank, cbu: input.cbu ?? null, alias: input.alias ?? null, instructions: input.instructions ?? null, updatedById: session.userId };
  const existing = await PaymentAccount.findOne({ where: { schoolId: session.schoolId } });
  const before = existing ? { holder: existing.holder, cuit: existing.cuit, bank: existing.bank, cbu: existing.cbu, alias: existing.alias } : null;
  const account = existing ? await existing.update(data) : await PaymentAccount.create({ schoolId: session.schoolId, ...data });
  await audit({ schoolId: session.schoolId, userId: session.userId, entity: 'PaymentAccount', entityId: account.id, action: existing ? 'update' : 'create', before, after: { holder: data.holder, cuit: data.cuit, bank: data.bank, cbu: data.cbu, alias: data.alias } });
  const changedDestination = !before || before.cbu !== data.cbu || before.alias !== data.alias;
  if (changedDestination) {
    const legalReps = (await UserRole.findAll({ where: { schoolId: session.schoolId, role: RoleCode.REPRESENTANTE_LEGAL, active: true }, attributes: ['userId'], raw: true }))
      .map((r) => r.userId as number)
      .filter((id) => id !== session.userId);
    if (legalReps.length) {
      notify({
        userIds: legalReps,
        title: 'Cambiaron los datos de la cuenta para cobrar',
        message: `Ahora las familias transfieren a ${data.alias ?? ''}${data.alias && data.cbu ? ' · ' : ''}${data.cbu ? `CBU …${data.cbu.slice(-6)}` : ''}. Si no lo reconocés, revisalo en Cobros.`,
        type: 'payment',
        link: '/cobros?tab=cuenta',
        email: 'always',
      });
    }
  }
  res.json({ holder: account.holder, cuit: account.cuit, bank: account.bank, cbu: account.cbu, alias: account.alias, instructions: account.instructions, updatedAt: account.updatedAt });
});

// ======================= Resumen y cuotas =======================

// GET /payments/summary
export const getSummary = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const today = todayLocal();
  const monthStart = cycleBounds(cycleOf()).start;
  const [row] = await query<Record<string, string | number | null>>(
    `SELECT COUNT(*) FILTER (WHERE status = 'PENDING')::int AS pending,
            COALESCE(SUM(amount) FILTER (WHERE status = 'PENDING'), 0)::float AS "pendingAmount",
            COUNT(*) FILTER (WHERE status = 'PENDING' AND "dueDate" < :today)::int AS overdue,
            COALESCE(SUM(amount) FILTER (WHERE status = 'PENDING' AND "dueDate" < :today), 0)::float AS "overdueAmount",
            COUNT(*) FILTER (WHERE status = 'IN_REVIEW')::int AS "inReview",
            COALESCE(SUM(amount) FILTER (WHERE status = 'IN_REVIEW'), 0)::float AS "inReviewAmount",
            COUNT(*) FILTER (WHERE status = 'PAID' AND "paidAt" >= :monthStart)::int AS "paidThisMonth",
            COALESCE(SUM(amount) FILTER (WHERE status = 'PAID' AND "paidAt" >= :monthStart), 0)::float AS "paidThisMonthAmount"
       FROM "FeeCharge" c WHERE c."schoolId" = :sid ${scopeSql(session)}`,
    { sid: session.schoolId, today, monthStart, ...scopeParams(session) }
  );
  // Por tipo de cobro (cuota, matrícula, salidas…): lo que falta cobrar y lo cobrado en el año calendario.
  const yearStart = cycleBounds(`${today.slice(0, 4)}-01`).start;
  const kinds = await query<{ kind: FeeKind; open: number; openAmount: number; overdueAmount: number; paid: number; paidAmount: number }>(
    `SELECT c.kind,
            COUNT(*) FILTER (WHERE c.status IN ('PENDING', 'IN_REVIEW'))::int AS open,
            COALESCE(SUM(c.amount) FILTER (WHERE c.status IN ('PENDING', 'IN_REVIEW')), 0)::float AS "openAmount",
            COALESCE(SUM(c.amount) FILTER (WHERE c.status = 'PENDING' AND c."dueDate" < :today), 0)::float AS "overdueAmount",
            COUNT(*) FILTER (WHERE c.status = 'PAID' AND c."paidAt" >= :yearStart)::int AS paid,
            COALESCE(SUM(c.amount) FILTER (WHERE c.status = 'PAID' AND c."paidAt" >= :yearStart), 0)::float AS "paidAmount"
       FROM "FeeCharge" c WHERE c."schoolId" = :sid AND c.status <> 'CANCELLED' ${scopeSql(session)} GROUP BY c.kind`,
    { sid: session.schoolId, today, yearStart, ...scopeParams(session) }
  );
  const byKind = FEE_KINDS.flatMap((k) => kinds.filter((r) => r.kind === k && (r.open || r.paid)));
  const pendingProofs = await PaymentProof.count({ where: { schoolId: session.schoolId, status: 'PENDING' } });
  const account = await PaymentAccount.count({ where: { schoolId: session.schoolId } });
  res.json({ ...row, byKind, year: Number(today.slice(0, 4)), pendingProofs, hasAccount: account > 0, today });
});

// GET /payments/charges
export const listCharges = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const { status, divisionId, batchId, kind, q, page, limit } = req.query as unknown as z.infer<typeof V.listCharges.query>;
  const today = todayLocal();
  const where: string[] = [`c."schoolId" = :sid`];
  if (status === 'OPEN') where.push(`c.status IN ('PENDING', 'IN_REVIEW')`);
  else if (status === 'OVERDUE') where.push(`c.status = 'PENDING' AND c."dueDate" < :today`);
  else if (status !== 'ALL') where.push(`c.status = :status`);
  if (divisionId) where.push(`e."divisionId" = :divisionId`);
  if (batchId) where.push(`c."batchId" = :batchId`);
  if (kind) where.push(`c.kind = :kind`);
  if (q) where.push(`(${fold(`s."firstName" || ' ' || s."lastName"`)} LIKE :q OR ${fold(`s."lastName" || ' ' || s."firstName"`)} LIKE :q OR ${fold('c.concept')} LIKE :q OR s.dni LIKE :qRaw)`);
  const params = { sid: session.schoolId, today, status, divisionId, batchId, kind, q: `%${foldJs(q ?? '')}%`, qRaw: `${(q ?? '').replace(/\D/g, '') || '-'}%`, ...scopeParams(session) };
  const from = `FROM "FeeCharge" c JOIN "Student" s ON s.id = c."studentId"
     LEFT JOIN "Enrollment" e ON e."studentId" = s.id AND e."academicYearId" = :yid AND e.status = 'ACTIVE'
     LEFT JOIN "Division" d ON d.id = e."divisionId"
     WHERE ${where.join(' AND ')} ${scopeSql(session)}`;
  const [totals] = await query<{ count: number; amount: number }>(`SELECT COUNT(*)::int AS count, COALESCE(SUM(c.amount), 0)::float AS amount ${from}`, params);
  const rows = await query<Record<string, unknown>>(
    `SELECT c.id, c.concept, c.kind, c.amount::float AS amount, c."dueDate", c.status, c."paidAt", c."paidVia", c.note, c."batchId", c."proofId",
            s.id AS "studentId", s."firstName", s."lastName", d.id AS "divisionId", d.name AS division,
            (SELECT string_agg(u."firstName" || ' ' || u."lastName", ', ' ORDER BY g."isPrimary" DESC, u."lastName")
               FROM "StudentGuardian" g JOIN "User" u ON u.id = g."userId" WHERE g."studentId" = s.id AND g.active) AS family
       ${from}
      ORDER BY (c.status = 'IN_REVIEW') DESC, c."dueDate" DESC, s."lastName", s."firstName", c.id
      LIMIT :limit OFFSET :offset`,
    { ...params, limit, offset: (page - 1) * limit }
  );
  const result = { totals, rows };
  res.json({
    data: result.rows.map((r) => ({ ...r, overdue: r.status === 'PENDING' && (r.dueDate as string) < today })),
    totals: result.totals,
    pagination: { totalItems: result.totals.count, currentPage: page, totalPages: Math.max(1, Math.ceil(result.totals.count / limit)) },
  });
});

/** Carga una cuota del colegio con su alumno, si la persona la puede ver (alcance). */
const chargeInScope = async (session: SchoolSession, id: number) => {
  const charge = await FeeCharge.findOne({ where: { id, schoolId: session.schoolId }, include: [{ model: Student, attributes: ['id', 'firstName', 'lastName'] }] });
  if (!charge) throw notFound('Cuota inexistente.');
  if (!session.scope.all) {
    const [ok] = await query(`SELECT 1 FROM "Enrollment" WHERE "studentId" = :st AND "academicYearId" = :yid AND status = 'ACTIVE' AND "divisionId" IN (:scopeDivs)`, { st: charge.studentId, ...scopeParams(session) });
    if (!ok) throw forbidden('Ese alumno está fuera de tu alcance.');
  }
  return charge as FeeCharge & { Student?: Student };
};

/** Pago en efectivo o por otro medio: se registra a mano. */
// POST /payments/charges/:id/mark-paid
export const markPaid = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const { via, note } = req.body as z.infer<typeof V.markPaid.body>;
  const charge = await chargeInScope(session, Number(req.params.id));
  if (charge.status === 'IN_REVIEW') throw conflict('Esa cuota tiene un comprobante en revisión: aprobalo o rechazalo en "Comprobantes".');
  if (charge.status !== 'PENDING') throw conflict(charge.status === 'PAID' ? 'Esa cuota ya figura pagada.' : 'Esa cuota está anulada.');
  await charge.update({ status: 'PAID', paidAt: new Date(), paidVia: via, note: note ?? null });
  await audit({ schoolId: session.schoolId, userId: session.userId, entity: 'FeeCharge', entityId: charge.id, action: 'mark-paid', after: { via, note, amount: charge.amount, concept: charge.concept } });
  const student = charge.Student!;
  notify({
    userIds: await guardiansOf([charge.studentId]),
    title: `Registramos el pago: ${charge.concept}`,
    message: `${student.firstName} ${student.lastName} · ${ars(charge.amount)}${via === 'CASH' ? ' en efectivo' : ''}.`,
    type: 'payment',
    link: '/pagos',
    email: 'fallback',
  });
  res.json({ ok: true });
});

/** Anular una cuota (beca, error, baja). Queda en el historial con el motivo. */
// POST /payments/charges/:id/cancel
export const cancelCharge = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const { reason } = req.body as z.infer<typeof V.cancelCharge.body>;
  const charge = await chargeInScope(session, Number(req.params.id));
  if (charge.status === 'IN_REVIEW') throw conflict('Esa cuota tiene un comprobante en revisión: resolvelo antes de anularla.');
  if (charge.status !== 'PENDING') throw conflict(charge.status === 'PAID' ? 'Esa cuota ya está pagada: no se puede anular.' : 'Esa cuota ya estaba anulada.');
  await charge.update({ status: 'CANCELLED', note: reason });
  await audit({ schoolId: session.schoolId, userId: session.userId, entity: 'FeeCharge', entityId: charge.id, action: 'cancel', after: { reason, amount: charge.amount, concept: charge.concept } });
  const student = charge.Student!;
  notify({
    userIds: await guardiansOf([charge.studentId]),
    title: `Ya no tenés que pagar: ${charge.concept}`,
    message: `El colegio anuló esa cuota de ${student.firstName} ${student.lastName}.`,
    type: 'payment',
    link: '/pagos',
    email: 'never',
  });
  res.json({ ok: true });
});

// ======================= Deuda por alumno =======================

/**
 * Deuda por alumno: lo facturado, lo pagado y lo que debe cada uno. Con `only=ALL` entran también los alumnos del
 * ciclo que no deben nada (para buscar a cualquiera) y los que ya no cursan pero tienen cobros.
 */
// GET /payments/debtors
export const listDebtors = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const { only, divisionId, q, page, limit } = req.query as unknown as z.infer<typeof V.listDebtors.query>;
  const today = todayLocal();
  const where: string[] = [`s."schoolId" = :sid`, `((e.id IS NOT NULL AND s.active) OR t."studentId" IS NOT NULL)`];
  if (only === 'DEBT') where.push(`COALESCE(t.pending, 0) > 0`);
  if (only === 'OVERDUE') where.push(`COALESCE(t.overdue, 0) > 0`);
  if (divisionId) where.push(`e."divisionId" = :divisionId`);
  if (!session.scope.all) where.push(`e."divisionId" IN (:scopeDivs)`);
  if (q) where.push(`(${fold(`s."firstName" || ' ' || s."lastName"`)} LIKE :q OR ${fold(`s."lastName" || ' ' || s."firstName"`)} LIKE :q OR s.dni LIKE :qRaw)`);
  const params = { sid: session.schoolId, today, divisionId, q: `%${foldJs(q ?? '')}%`, qRaw: `${(q ?? '').replace(/\D/g, '') || '-'}%`, ...scopeParams(session) };
  const from = `FROM "Student" s
     LEFT JOIN "Enrollment" e ON e."studentId" = s.id AND e."academicYearId" = :yid AND e.status = 'ACTIVE'
     LEFT JOIN "Division" d ON d.id = e."divisionId"
     LEFT JOIN (
       SELECT c."studentId",
              COALESCE(SUM(c.amount) FILTER (WHERE c.status <> 'CANCELLED'), 0)::float AS billed,
              COALESCE(SUM(c.amount) FILTER (WHERE c.status = 'PAID'), 0)::float AS paid,
              COALESCE(SUM(c.amount) FILTER (WHERE c.status = 'IN_REVIEW'), 0)::float AS "inReview",
              COALESCE(SUM(c.amount) FILTER (WHERE c.status = 'PENDING'), 0)::float AS pending,
              COALESCE(SUM(c.amount) FILTER (WHERE c.status = 'PENDING' AND c."dueDate" < :today), 0)::float AS overdue,
              COUNT(*) FILTER (WHERE c.status = 'PENDING')::int AS "pendingCount",
              MIN(c."dueDate") FILTER (WHERE c.status = 'PENDING') AS "oldestDue"
         FROM "FeeCharge" c WHERE c."schoolId" = :sid GROUP BY c."studentId"
     ) t ON t."studentId" = s.id
     WHERE ${where.join(' AND ')}`;
  const [totals] = await query<{ count: number; pending: number; overdue: number }>(
    `SELECT COUNT(*)::int AS count, COALESCE(SUM(t.pending), 0)::float AS pending, COALESCE(SUM(t.overdue), 0)::float AS overdue ${from}`,
    params
  );
  const rows = await query<Record<string, unknown>>(
    `SELECT s.id AS "studentId", s."firstName", s."lastName", s.active, d.id AS "divisionId", d.name AS division,
            COALESCE(t.billed, 0) AS billed, COALESCE(t.paid, 0) AS paid, COALESCE(t."inReview", 0) AS "inReview",
            COALESCE(t.pending, 0) AS pending, COALESCE(t.overdue, 0) AS overdue, COALESCE(t."pendingCount", 0) AS "pendingCount", t."oldestDue",
            (SELECT u."firstName" || ' ' || u."lastName" FROM "StudentGuardian" g JOIN "User" u ON u.id = g."userId"
              WHERE g."studentId" = s.id AND g.active ORDER BY g."isPrimary" DESC, g.id LIMIT 1) AS contact
       ${from}
      ORDER BY COALESCE(t.overdue, 0) DESC, COALESCE(t.pending, 0) DESC, s."lastName", s."firstName", s.id
      LIMIT :limit OFFSET :offset`,
    { ...params, limit, offset: (page - 1) * limit }
  );
  res.json({ data: rows, totals, today, pagination: { totalItems: totals.count, currentPage: page, totalPages: Math.max(1, Math.ceil(totals.count / limit)) } });
});

interface AccountStudent { id: number; firstName: string; lastName: string; active: boolean; divisionId: number | null; division: string | null; level: string | null }

/** El alumno con su curso del ciclo vigente, si la persona lo puede ver (alcance). */
const studentInScope = async (session: SchoolSession, id: number) => {
  const [student] = await query<AccountStudent>(
    `SELECT s.id, s."firstName", s."lastName", s.active, d.id AS "divisionId", d.name AS division, l.name AS level
       FROM "Student" s
       LEFT JOIN "Enrollment" e ON e."studentId" = s.id AND e."academicYearId" = :yid AND e.status = 'ACTIVE'
       LEFT JOIN "Division" d ON d.id = e."divisionId"
       LEFT JOIN "Level" l ON l.id = d."levelId"
      WHERE s.id = :id AND s."schoolId" = :sid`,
    { id, sid: session.schoolId, yid: session.academicYearId ?? 0 }
  );
  if (!student) throw notFound('Alumno inexistente.');
  if (!session.scope.all && !(student.divisionId && session.scope.divisionIds.includes(student.divisionId))) throw forbidden('Ese alumno está fuera de tu alcance.');
  return student;
};

/**
 * La cuenta de un alumno: todos sus cobros, los totales y a quién escribirle. El teléfono de la familia solo viaja
 * si la persona puede ver datos de contacto (contact_info:read), como en el resto de la plataforma.
 */
// GET /payments/students/:id/account
export const getStudentAccount = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const student = await studentInScope(session, Number(req.params.id));
  const today = todayLocal();
  const showPhones = session.can(Entity.CONTACT_INFO, Action.READ);
  const contacts = await query<{ userId: number; firstName: string; lastName: string; relationship: string; isPrimary: boolean; phone: string | null }>(
    `SELECT u.id AS "userId", u."firstName", u."lastName", g.relationship, g."isPrimary", ${showPhones ? 'u.phone' : 'NULL AS phone'}
       FROM "StudentGuardian" g JOIN "User" u ON u.id = g."userId"
      WHERE g."studentId" = :id AND g.active ORDER BY g."isPrimary" DESC, g.id`,
    { id: student.id }
  );
  const charges = (
    await FeeCharge.findAll({
      where: { schoolId: session.schoolId, studentId: student.id },
      order: [['dueDate', 'ASC'], ['id', 'ASC']],
      attributes: ['id', 'concept', 'kind', 'amount', 'dueDate', 'status', 'paidAt', 'paidVia', 'note', 'batchId'],
    })
  ).map((c) => ({ ...c.get({ plain: true }), amount: Number(c.amount), overdue: c.status === 'PENDING' && c.dueDate < today }));
  const sum = (rows: typeof charges) => Math.round(rows.reduce((s, c) => s + Math.round(c.amount * 100), 0)) / 100;
  res.json({
    student,
    contacts,
    phonesHidden: !showPhones,
    charges,
    totals: {
      billed: sum(charges.filter((c) => c.status !== 'CANCELLED')),
      paid: sum(charges.filter((c) => c.status === 'PAID')),
      inReview: sum(charges.filter((c) => c.status === 'IN_REVIEW')),
      pending: sum(charges.filter((c) => c.status === 'PENDING')),
      overdue: sum(charges.filter((c) => c.overdue)),
    },
    today,
  });
});

/**
 * Registra un pago del alumno (efectivo, transferencia vista en el banco u otro medio) sobre uno o varios cobros.
 * Si se recibió menos que la suma, la plata se aplica a los cobros más viejos: el que queda a medias se parte en
 * "… (pago parcial)", pagado por lo recibido, y "… (saldo)", pendiente por el resto, con el mismo vencimiento.
 * Así lo facturado no cambia y todo lo demás (resúmenes, vista de la familia, comprobantes) sigue sumando bien.
 */
// POST /payments/students/:id/mark-paid
export const payStudent = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const { chargeIds, amount, via, note } = req.body as z.infer<typeof V.payStudent.body>;
  const student = await studentInScope(session, Number(req.params.id));
  const ids = [...new Set(chargeIds)];
  const result = await sequelize.transaction(async (transaction) => {
    const charges = await FeeCharge.findAll({ where: { id: ids, schoolId: session.schoolId, studentId: student.id }, order: [['dueDate', 'ASC'], ['id', 'ASC']], lock: transaction.LOCK.UPDATE, transaction });
    if (charges.length !== ids.length) throw notFound('Alguno de esos cobros no es de este alumno.');
    const busy = charges.find((c) => c.status !== 'PENDING');
    if (busy) throw conflict(busy.status === 'IN_REVIEW' ? `"${busy.concept}" tiene un comprobante en revisión: aprobalo o rechazalo en "Comprobantes".` : busy.status === 'PAID' ? `"${busy.concept}" ya figura pagado.` : `"${busy.concept}" está anulado.`);
    const cents = (c: FeeCharge) => Math.round(Number(c.amount) * 100);
    const total = charges.reduce((s, c) => s + cents(c), 0);
    const received = amount === undefined ? total : Math.round(amount * 100);
    if (received > total) throw badRequest(`Los cobros elegidos suman ${ars(total / 100)}: no se puede registrar más que eso.`);
    const now = new Date();
    let left = received;
    const paid: number[] = [];
    let balance: { id: number; concept: string; amount: number } | null = null;
    for (const c of charges) {
      if (left <= 0) break;
      if (left >= cents(c)) {
        left -= cents(c);
        await c.update({ status: 'PAID', paidAt: now, paidVia: via, note: note ?? null }, { transaction });
      } else {
        const rest = (cents(c) - left) / 100;
        const saldo = await FeeCharge.create(
          { schoolId: session.schoolId, studentId: student.id, batchId: c.batchId, concept: splitLabel(c.concept, 'saldo'), kind: c.kind, amount: rest, dueDate: c.dueDate, status: 'PENDING', paidAt: null, paidVia: null, proofId: null, note: null, createdById: session.userId },
          { transaction }
        );
        // La emisión cuenta un cobro más: el saldo sigue siendo parte de ella (y se anula con ella).
        if (c.batchId) await FeeBatch.increment('charges', { by: 1, where: { id: c.batchId, schoolId: session.schoolId }, transaction });
        await c.update({ concept: splitLabel(c.concept, 'pago parcial'), amount: left / 100, status: 'PAID', paidAt: now, paidVia: via, note: note ?? null }, { transaction });
        balance = { id: saldo.id, concept: saldo.concept, amount: rest };
        left = 0;
      }
      paid.push(c.id);
    }
    await audit(
      { schoolId: session.schoolId, userId: session.userId, entity: 'Student', entityId: student.id, action: 'payment', after: { via, note, amount: received / 100, charges: paid, balance } },
      transaction
    );
    return { paid, balance, untouched: charges.length - paid.length, received: received / 100 };
  });
  notify({
    userIds: await guardiansOf([student.id]),
    title: result.balance ? 'Registramos un pago parcial' : 'Registramos tu pago',
    message:
      `${student.firstName} ${student.lastName} · ${ars(result.received)}${via === 'CASH' ? ' en efectivo' : ''}.` +
      (result.balance ? ` Queda un saldo de ${ars(result.balance.amount)}: "${result.balance.concept}".` : ''),
    type: 'payment',
    link: '/pagos',
    email: 'fallback',
  });
  res.json({ ok: true, paid: result.paid.length, amount: result.received, balance: result.balance, untouched: result.untouched });
});

// ======================= Emisiones =======================

/** Alumnos activos del ciclo actual a los que llega la emisión (dentro del alcance de quien emite). */
// POST /payments/batches/preview
export const previewBatch = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const { audience } = req.body as z.infer<typeof V.previewBatch.body>;
  const rows = await audienceStudents(session, audience);
  res.json({ students: rows.length, divisions: new Set(rows.map((r) => r.divisionId)).size, label: await audienceLabel(session.schoolId, audience) });
});

/** Alumnos activos de un curso, para elegir a quiénes se les emite un cobro (los que van a la salida o al campamento). */
// GET /payments/students?divisionId=
export const listDivisionStudents = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const { divisionId } = req.query as unknown as z.infer<typeof V.divisionStudents.query>;
  const rows = await audienceStudents(session, { type: 'DIVISION', ids: [divisionId] });
  if (!rows.length) return res.json([]);
  res.json(
    await Student.findAll({ where: { id: rows.map((r) => r.studentId), schoolId: session.schoolId }, attributes: ['id', 'firstName', 'lastName'], order: [['lastName', 'ASC'], ['firstName', 'ASC']], raw: true })
  );
});

// GET /payments/batches
export const listBatches = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const rows = await query<Record<string, unknown> & { audience: FeeAudience }>(
    `SELECT b.id, b.concept, b.kind, b.amount::float AS amount, b."dueDate", b.audience, b.charges, b."cancelledAt", b."createdAt",
            u."firstName" || ' ' || u."lastName" AS "createdBy",
            COUNT(c.id) FILTER (WHERE c.status = 'PAID')::int AS paid,
            COUNT(c.id) FILTER (WHERE c.status = 'PENDING')::int AS pending,
            COUNT(c.id) FILTER (WHERE c.status = 'IN_REVIEW')::int AS "inReview",
            COUNT(c.id) FILTER (WHERE c.status = 'CANCELLED')::int AS cancelled,
            COALESCE(SUM(c.amount) FILTER (WHERE c.status = 'PAID'), 0)::float AS "paidAmount"
       FROM "FeeBatch" b LEFT JOIN "FeeCharge" c ON c."batchId" = b.id LEFT JOIN "User" u ON u.id = b."createdById"
      WHERE b."schoolId" = :sid GROUP BY b.id, u.id ORDER BY b."createdAt" DESC LIMIT 100`,
    { sid: session.schoolId }
  );
  res.json(await Promise.all(rows.map(async (r) => ({ ...r, audienceLabel: await audienceLabel(session.schoolId, r.audience) }))));
});

/**
 * Emite un cobro (cuota, matrícula, salida, campamento u otro concepto) para los alumnos del destino: todo el
 * colegio, niveles, cursos o alumnos elegidos uno por uno. Con `installments` mayor a 1 el monto se divide en
 * cuotas mensuales: cada cuota es una emisión con su vencimiento y se llama "Concepto (cuota 1 de 3)".
 * No duplica: si un alumno ya tiene un cobro vigente con el mismo concepto (ej: un doble clic), se lo saltea.
 */
// POST /payments/batches
export const createBatch = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const input = req.body as z.infer<typeof V.createBatch.body>;
  const n = input.installments;
  if (n > 1 && input.concept.length > 100) throw badRequest('Para dividir en cuotas, el concepto puede tener hasta 100 letras.');
  const amounts = splitAmount(input.amount, n);
  if (amounts[0] <= 0) throw badRequest('El monto es muy chico para dividirlo en esa cantidad de cuotas.');
  const parts = amounts.map((amount, i) => ({ concept: n === 1 ? input.concept : `${input.concept} (cuota ${i + 1} de ${n})`, amount, dueDate: addMonths(input.dueDate, i) }));

  const targets = await audienceStudents(session, input.audience);
  if (!targets.length) throw badRequest(input.audience.type === 'STUDENTS' ? 'Ninguno de esos alumnos está activo en un curso que puedas ver.' : 'No hay alumnos activos en ese destino.');
  const studentIds = [...new Set(targets.map((t) => t.studentId))];
  // Alumnos elegidos que no entraron (dados de baja, sin curso este año o fuera del alcance de quien emite).
  const missing = input.audience.type === 'STUDENTS' ? new Set(input.audience.ids).size - studentIds.length : 0;
  const already = new Set(
    (
      await FeeCharge.findAll({
        where: { schoolId: session.schoolId, studentId: studentIds, status: { [Op.ne]: 'CANCELLED' }, [Op.or]: parts.flatMap((p) => [p.concept, splitLabel(p.concept, 'pago parcial'), splitLabel(p.concept, 'saldo')]).map((concept) => ({ concept: { [Op.iLike]: concept } })) },
        attributes: ['studentId'],
        raw: true,
      })
    ).map((c) => c.studentId)
  );
  const fresh = studentIds.filter((id) => !already.has(id));
  if (!fresh.length) throw conflict(`Todos esos alumnos ya tienen el cobro "${input.concept}". Si querés otro, cambiale el nombre (ej: "Cuota de abril").`);
  const batches = await sequelize.transaction(async (transaction) => {
    const created: FeeBatch[] = [];
    for (const part of parts) {
      const b = await FeeBatch.create(
        { schoolId: session.schoolId, concept: part.concept, kind: input.kind, amount: part.amount, dueDate: part.dueDate, audience: input.audience, charges: fresh.length, cancelledAt: null, createdById: session.userId },
        { transaction }
      );
      for (let i = 0; i < fresh.length; i += 1000) {
        await FeeCharge.bulkCreate(
          fresh.slice(i, i + 1000).map((studentId) => ({
            schoolId: session.schoolId, studentId, batchId: b.id, concept: part.concept, kind: input.kind, amount: part.amount, dueDate: part.dueDate,
            status: 'PENDING' as const, paidAt: null, paidVia: null, proofId: null, note: null, createdById: session.userId,
          })),
          { transaction }
        );
      }
      created.push(b);
    }
    await audit(
      { schoolId: session.schoolId, userId: session.userId, entity: 'FeeBatch', entityId: created[0].id, action: 'create', after: { ...input, batchIds: created.map((b) => b.id), charges: fresh.length, skipped: already.size, missing } },
      transaction
    );
    return created;
  });
  if (input.notifyFamilies) {
    const how =
      n === 1
        ? `${ars(input.amount)} por alumno · vence el ${dayLabel(input.dueDate)}`
        : `${ars(input.amount)} por alumno en ${n} cuotas de ${ars(amounts[0])} · la primera vence el ${dayLabel(input.dueDate)}`;
    notify({
      userIds: await guardiansOf(fresh),
      title: `${input.kind === 'CUOTA' ? 'Nueva cuota' : 'Nuevo cobro'}: ${input.concept}`,
      message: `${how}. En "Pagos" están los datos para transferir y para subir el comprobante.`,
      type: 'payment',
      link: '/pagos',
      email: 'fallback',
    });
  }
  res.status(201).json({ id: batches[0].id, ids: batches.map((b) => b.id), charges: fresh.length, skipped: already.size, missing, installments: n });
});

/** Anula una emisión: sus cuotas pendientes quedan anuladas; las pagadas o en revisión no se tocan. */
// POST /payments/batches/:id/cancel
export const cancelBatch = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const batch = await FeeBatch.findOne({ where: { id: Number(req.params.id), schoolId: session.schoolId } });
  if (!batch) throw notFound('Emisión inexistente.');
  if (batch.cancelledAt) throw conflict('Esa emisión ya estaba anulada.');
  const result = await sequelize.transaction(async (transaction) => {
    const [cancelled] = await FeeCharge.update({ status: 'CANCELLED', note: 'Emisión anulada' }, { where: { batchId: batch.id, schoolId: session.schoolId, status: 'PENDING' }, transaction });
    const kept = await FeeCharge.count({ where: { batchId: batch.id, status: { [Op.in]: ['PAID', 'IN_REVIEW'] } }, transaction });
    await batch.update({ cancelledAt: new Date() }, { transaction });
    await audit({ schoolId: session.schoolId, userId: session.userId, entity: 'FeeBatch', entityId: batch.id, action: 'cancel', after: { cancelled, kept } }, transaction);
    return { cancelled, kept };
  });
  res.json(result);
});

// ======================= Comprobantes =======================

interface ProofRow {
  id: number;
  payerId: number;
  chargeIds: number[];
  amount: number;
  paidOn: string;
  operationNumber: string | null;
  fileId: number;
  note: string | null;
  status: string;
  reviewedAt: Date | null;
  rejectReason: string | null;
  createdAt: Date;
}

/** Comprobantes con quien pagó, las cuotas que cubre, el archivo y los avisos para quien revisa. */
const describeProofs = async (schoolId: number, proofs: ProofRow[], forReview: boolean) => {
  const chargeIds = [...new Set(proofs.flatMap((p) => p.chargeIds))];
  const charges = chargeIds.length
    ? await query<{ id: number; concept: string; amount: number; dueDate: string; status: string; studentId: number; student: string }>(
        `SELECT c.id, c.concept, c.amount::float AS amount, c."dueDate", c.status, s.id AS "studentId", s."firstName" || ' ' || s."lastName" AS student
           FROM "FeeCharge" c JOIN "Student" s ON s.id = c."studentId" WHERE c.id IN (:ids) AND c."schoolId" = :sid`,
        { ids: chargeIds, sid: schoolId }
      )
    : [];
  const byId = new Map(charges.map((c) => [c.id, c]));
  const payers = new Map(
    (await User.findAll({ where: { id: [...new Set(proofs.map((p) => p.payerId))] }, attributes: ['id', 'firstName', 'lastName', 'dni', 'email'] })).map((u) => [u.id, u])
  );
  const reviewers = new Map(
    (await User.findAll({ where: { id: [...new Set(proofs.map((p) => (p as unknown as { reviewedById: number | null }).reviewedById).filter(Boolean) as number[])] }, attributes: ['id', 'firstName', 'lastName'] })).map((u) => [u.id, u])
  );
  const files = new Map((await FileAsset.findAll({ where: { id: proofs.map((p) => p.fileId) }, attributes: ['id', 'name', 'mimeType', 'size'] })).map((f) => [f.id, f]));
  // Mismo número de operación en otro comprobante (no rechazado): posible comprobante repetido. Se comparan los
  // dígitos sin ceros adelante ("OP 0042 77" = "4277"), porque cada familia lo copia del banco a su manera.
  const ops = [...new Set(proofs.map((p) => p.operationNumber && opKey(p.operationNumber)).filter(Boolean) as string[])];
  const dupRows = forReview && ops.length
    ? await query<{ id: number; operationNumber: string; key: string; status: string; createdAt: Date; payer: string }>(
        `SELECT p.id, p."operationNumber", ${OP_KEY_SQL} AS key, p.status, p."createdAt", u."firstName" || ' ' || u."lastName" AS payer
           FROM "PaymentProof" p JOIN "User" u ON u.id = p."payerId"
          WHERE p."schoolId" = :sid AND p."operationNumber" IS NOT NULL AND ${OP_KEY_SQL} IN (:ops) AND p.status <> 'REJECTED'`,
        { sid: schoolId, ops }
      )
    : [];
  return proofs.map((p) => {
    const items = p.chargeIds.map((id) => byId.get(id)).filter(Boolean) as typeof charges;
    const expected = Math.round(items.reduce((s, c) => s + c.amount, 0) * 100) / 100;
    const payer = payers.get(p.payerId);
    const reviewer = reviewers.get((p as unknown as { reviewedById: number | null }).reviewedById ?? 0);
    const file = files.get(p.fileId);
    return {
      id: p.id,
      status: p.status,
      amount: Number(p.amount),
      expected,
      difference: Math.round((Number(p.amount) - expected) * 100) / 100,
      paidOn: p.paidOn,
      operationNumber: p.operationNumber,
      note: p.note,
      createdAt: p.createdAt,
      reviewedAt: p.reviewedAt,
      reviewedBy: reviewer ? `${reviewer.firstName} ${reviewer.lastName}` : null,
      rejectReason: p.rejectReason,
      payer: payer ? { id: payer.id, name: `${payer.firstName} ${payer.lastName}`, dni: payer.dni } : null,
      charges: items,
      file: file ? { id: file.id, name: file.name, mimeType: file.mimeType, size: file.size } : null,
      duplicates: p.operationNumber ? dupRows.filter((d) => d.key === opKey(p.operationNumber!) && d.id !== p.id).map(({ key: _key, ...d }) => d) : [],
    };
  });
};

// GET /payments/proofs
export const listProofs = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const { status, page, limit } = req.query as unknown as z.infer<typeof V.listProofs.query>;
  const where = { schoolId: session.schoolId, ...(status === 'ALL' ? {} : { status }) };
  const { rows, count } = await PaymentProof.findAndCountAll({ where, order: status === 'PENDING' ? [['createdAt', 'ASC']] : [['updatedAt', 'DESC']], limit, offset: (page - 1) * limit });
  res.json({
    data: await describeProofs(session.schoolId, rows.map((r) => r.get({ plain: true }) as ProofRow), true),
    pagination: { totalItems: count, currentPage: page, totalPages: Math.max(1, Math.ceil(count / limit)) },
  });
});

/** El archivo del comprobante: quien lo subió, otra persona de la familia de esos alumnos, o quien cobra. */
// GET /payments/proofs/:id/file
export const getProofFile = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const proof = await PaymentProof.findOne({ where: { id: Number(req.params.id), schoolId: session.schoolId } });
  if (!proof) throw notFound();
  let allowed = proof.payerId === session.userId || session.can(Entity.PAYMENTS, Action.READ);
  if (!allowed && session.childIds.length) {
    allowed = (await FeeCharge.count({ where: { id: proof.chargeIds, studentId: session.childIds } })) > 0;
  }
  if (!allowed) throw forbidden();
  const signed = (await signFiles([proof.fileId])).get(proof.fileId);
  if (!signed) throw notFound('No encontramos el archivo del comprobante.');
  res.json(signed);
});

// POST /payments/proofs/:id/approve
export const approveProof = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const result = await sequelize.transaction(async (transaction) => {
    const proof = await PaymentProof.findOne({ where: { id: Number(req.params.id), schoolId: session.schoolId }, lock: transaction.LOCK.UPDATE, transaction });
    if (!proof) throw notFound();
    // Quien cobra y además es familia del colegio no aprueba su propio pago (lo revisa otra persona).
    if (proof.payerId === session.userId) throw forbidden('No podés aprobar tu propio comprobante: lo tiene que revisar otra persona.');
    if (proof.status !== 'PENDING') throw conflict(proof.status === 'APPROVED' ? 'Ese comprobante ya estaba aprobado.' : 'Ese comprobante ya fue rechazado.');
    const now = new Date();
    const [paid] = await FeeCharge.update({ status: 'PAID', paidAt: now, paidVia: 'TRANSFER', proofId: proof.id }, { where: { id: proof.chargeIds, schoolId: session.schoolId, status: 'IN_REVIEW' }, transaction });
    await proof.update({ status: 'APPROVED', reviewedById: session.userId, reviewedAt: now }, { transaction });
    await audit({ schoolId: session.schoolId, userId: session.userId, entity: 'PaymentProof', entityId: proof.id, action: 'approve', after: { amount: proof.amount, charges: paid, operationNumber: proof.operationNumber } }, transaction);
    return { proof, paid };
  });
  notify({
    userIds: [result.proof.payerId],
    title: 'Aprobamos tu pago',
    message: `${ars(result.proof.amount)} · ${plural(result.paid, 'cuota pagada', 'cuotas pagadas')}. ¡Gracias!`,
    type: 'payment',
    link: '/pagos',
    email: 'fallback',
  });
  res.json({ ok: true, paid: result.paid });
});

// POST /payments/proofs/:id/reject
export const rejectProof = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const { reason } = req.body as z.infer<typeof V.rejectProof.body>;
  const proof = await sequelize.transaction(async (transaction) => {
    const p = await PaymentProof.findOne({ where: { id: Number(req.params.id), schoolId: session.schoolId }, lock: transaction.LOCK.UPDATE, transaction });
    if (!p) throw notFound();
    if (p.payerId === session.userId) throw forbidden('No podés revisar tu propio comprobante: lo tiene que revisar otra persona.');
    if (p.status !== 'PENDING') throw conflict(p.status === 'APPROVED' ? 'Ese comprobante ya fue aprobado.' : 'Ese comprobante ya estaba rechazado.');
    await FeeCharge.update({ status: 'PENDING' }, { where: { id: p.chargeIds, schoolId: session.schoolId, status: 'IN_REVIEW' }, transaction });
    await p.update({ status: 'REJECTED', reviewedById: session.userId, reviewedAt: new Date(), rejectReason: reason }, { transaction });
    await audit({ schoolId: session.schoolId, userId: session.userId, entity: 'PaymentProof', entityId: p.id, action: 'reject', after: { reason, amount: p.amount } }, transaction);
    return p;
  });
  notify({
    userIds: [proof.payerId],
    title: 'Revisá tu comprobante de pago',
    message: `No pudimos aprobar el pago de ${ars(proof.amount)}: ${reason}`,
    type: 'payment',
    link: '/pagos',
    email: 'always',
  });
  res.json({ ok: true });
});

// ======================= Familias =======================

/** Lo que debe cada hijo, los datos para transferir y los comprobantes informados. */
// GET /payments/mine
export const getMine = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const account = await PaymentAccount.findOne({ where: { schoolId: session.schoolId } });
  if (!session.childIds.length) return res.json({ account: null, children: [], proofs: [], today: todayLocal() });
  const children = await query<{ id: number; firstName: string; lastName: string; division: string | null }>(
    `SELECT s.id, s."firstName", s."lastName", d.name AS division FROM "Student" s
       LEFT JOIN "Enrollment" e ON e."studentId" = s.id AND e."academicYearId" = :yid AND e.status = 'ACTIVE'
       LEFT JOIN "Division" d ON d.id = e."divisionId"
      WHERE s.id IN (:ids) AND s."schoolId" = :sid ORDER BY s."firstName"`,
    { ids: session.childIds, sid: session.schoolId, yid: session.academicYearId ?? 0 }
  );
  const charges = await FeeCharge.findAll({
    where: { schoolId: session.schoolId, studentId: session.childIds, status: { [Op.ne]: 'CANCELLED' } },
    order: [['dueDate', 'ASC'], ['id', 'ASC']],
    attributes: ['id', 'studentId', 'concept', 'kind', 'amount', 'dueDate', 'status', 'paidAt', 'paidVia'],
  });
  const chargeIds = charges.map((c) => c.id);
  const proofs = await PaymentProof.findAll({
    where: { schoolId: session.schoolId, [Op.or]: [{ payerId: session.userId }, ...(chargeIds.length ? [{ chargeIds: { [Op.overlap]: chargeIds } }] : [])] },
    order: [['createdAt', 'DESC']],
    limit: 60,
  });
  const today = todayLocal();
  res.json({
    account: account ? { holder: account.holder, cuit: account.cuit, bank: account.bank, cbu: account.cbu, alias: account.alias, instructions: account.instructions } : null,
    children: children.map((c) => ({
      ...c,
      charges: charges.filter((x) => x.studentId === c.id).map((x) => ({ ...x.get({ plain: true }), amount: Number(x.amount), overdue: x.status === 'PENDING' && x.dueDate < today })),
    })),
    proofs: (await describeProofs(session.schoolId, proofs.map((p) => p.get({ plain: true }) as ProofRow), false)).map((p) => ({ ...p, mine: p.payer?.id === session.userId })),
    today,
  });
});

/** La familia informa una transferencia: las cuotas pasan a "En revisión" y se avisa a quien cobra. */
// POST /payments/proofs
export const createProof = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  if (!session.isGuardian) throw forbidden('Solo las familias informan pagos de cuotas.');
  const input = req.body as z.infer<typeof V.createProof.body>;
  const ids = [...new Set(input.chargeIds)];
  const file = await FileAsset.findOne({ where: { id: input.fileId, schoolId: session.schoolId, uploaderId: session.userId, purpose: 'PAYMENT', status: 'READY' } });
  if (!file) throw badRequest('Subí el comprobante (foto o PDF) antes de enviar.');
  if (await PaymentProof.count({ where: { fileId: file.id } })) throw conflict('Ese archivo ya se usó en otro comprobante.');
  const proof = await sequelize.transaction(async (transaction) => {
    const charges = await FeeCharge.findAll({ where: { id: ids, schoolId: session.schoolId }, lock: transaction.LOCK.UPDATE, transaction });
    if (charges.length !== ids.length || charges.some((c) => !session.childIds.includes(c.studentId))) throw forbidden('Alguna de esas cuotas no es de tus hijos.');
    const busy = charges.find((c) => c.status !== 'PENDING');
    if (busy) throw conflict(busy.status === 'IN_REVIEW' ? `"${busy.concept}" ya tiene un comprobante en revisión.` : busy.status === 'PAID' ? `"${busy.concept}" ya figura pagada.` : `"${busy.concept}" está anulada.`);
    const p = await PaymentProof.create(
      { schoolId: session.schoolId, payerId: session.userId, chargeIds: ids, amount: input.amount, paidOn: input.paidOn, operationNumber: input.operationNumber ?? null, fileId: file.id, note: input.note ?? null, status: 'PENDING', reviewedById: null, reviewedAt: null, rejectReason: null },
      { transaction }
    );
    await FeeCharge.update({ status: 'IN_REVIEW' }, { where: { id: ids }, transaction });
    await audit({ schoolId: session.schoolId, userId: session.userId, entity: 'PaymentProof', entityId: p.id, action: 'create', after: { amount: input.amount, charges: ids, operationNumber: input.operationNumber } }, transaction);
    return p;
  });
  const payer = await User.findByPk(session.userId, { attributes: ['firstName', 'lastName'] });
  notify({
    userIds: await approverIds(session.schoolId, session.userId),
    title: 'Nuevo comprobante de pago para revisar',
    message: `${payer ? `${payer.firstName} ${payer.lastName}` : 'Una familia'} informó ${ars(input.amount)} por ${plural(ids.length, 'cuota', 'cuotas')}.`,
    type: 'payment',
    link: '/cobros',
    email: 'never',
  });
  res.status(201).json({ id: proof.id });
});
