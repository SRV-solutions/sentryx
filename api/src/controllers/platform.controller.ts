/**
 * CONSOLA DE LA PLATAFORMA SENTRYX (solo superadmin).
 * Cada colegio es un espacio aislado con sus niveles, personas y datos; desde acá se dan de alta,
 * se suspenden y se ve la facturación de todos.
 */
import { z } from 'zod';
import { deletionSummary, deleteSchoolPermanently } from '../services/schoolDeletion';
import { deleteUser, userDeletionSummary } from '../services/userDeletion';
import { PLAN_CATALOG, DEFAULT_PLAN } from '../constants/plans';
import { QueryTypes } from 'sequelize';
import { Op } from 'sequelize';
import { School, UserRole, SchoolContract, AccessPeriod, Student, sequelize } from '../models';
import { priceContract } from '../services/contracts';
import bcrypt from 'bcrypt';
import { asyncHandler, notFound, conflict, badRequest } from '../lib/http';
import { createSizedDemoSchool, demoRoleAccounts, planDemoSchool, DEMO_DEFAULTS, DEMO_LIMITS, SizedDemoConfig } from '../services/demoSchoolSized';
import { demoDomain, isUndeliverableEmail } from '../lib/emails';
import { createSchool } from '../services/schoolSetup';
import { findOrCreatePerson, sendWelcome, isTechEmail, loginLink, tempPassword as newTempPassword, resetToTemporaryPassword } from '../services/accounts';
import { billingFor, cycleOf, reconcileAccess } from '../services/billing';
import { publicSchool } from '../services/branding';
import { invalidateSchoolSession } from '../services/schoolSession';
import { audit } from '../services/audit';
import { ensureInvoice } from '../services/schoolInvoices';
import { env } from '../config/env';
import { schoolBody, contractBody } from '../validators/platform.validator';
import { RoleCode } from '../constants/roles';
import { grantPlatformRole } from '../services/rbac';
import { User } from '../models';
import { invalidateAccountCache } from '../middlewares/authenticate';
import { sendMail } from '../config/mailer';
import { isOutboundPaused } from '../services/outbound';
import { brandEmail } from '../lib/emailTemplate';


/** Colegios con sus indicadores principales. */
// GET /schools
export const listSchools = asyncHandler(async (_req, res) => {
    const rows = (await sequelize.query(
      `SELECT s.id, s.name, s.slug, s.cue, s.active, s."isDemo", s."outboundPaused", s."createdAt",
              (SELECT json_agg(l.name ORDER BY l.id) FROM "Level" l WHERE l."schoolId" = s.id) AS levels,
              (SELECT COUNT(*)::int FROM "AccessPeriod" p WHERE p."schoolId" = s.id AND p."endedAt" IS NULL) AS "activeUsers",
              (SELECT COALESCE(SUM(CASE COALESCE(pa.plan, :defaultPlan) ${PLAN_CATALOG.map((p) => `WHEN '${p.code}' THEN ${p.price}`).join(' ')} END), 0)::int
                 FROM "AccessPeriod" p
                 LEFT JOIN "PlanAssignment" pa ON pa."schoolId" = p."schoolId" AND pa."userId" = p."userId" AND pa."endedAt" IS NULL
                WHERE p."schoolId" = s.id AND p."endedAt" IS NULL) AS "estimatedMonthly",
              (SELECT COUNT(*)::int FROM "Student" st WHERE st."schoolId" = s.id AND st.active) AS students,
              (SELECT json_agg(json_build_object('id', u.id, 'name', u."firstName" || ' ' || u."lastName", 'email', u.email, 'lastLogin', u."lastLogin"))
                 FROM "UserRole" m JOIN "User" u ON u.id = m."userId"
                WHERE m."schoolId" = s.id AND m.role = 'REPRESENTANTE_LEGAL' AND m.active) AS "legalReps"
         FROM "School" s ORDER BY s.name`,
      { type: QueryTypes.SELECT, replacements: { defaultPlan: DEFAULT_PLAN } }
    )) as Array<Record<string, unknown> & { id: number; activeUsers: number; students: number; estimatedMonthly: number }>;
    // Con un acuerdo vigente, el estimado es el precio pactado (no la suma de los planes a precio de lista).
    const now = cycleOf();
    const contracts = new Map((await SchoolContract.findAll({ where: { startCycle: { [Op.lte]: now }, endCycle: { [Op.gte]: now } } })).map((c) => [c.schoolId, c]));
    res.json(
      rows.map((r) => {
        const c = contracts.get(r.id);
        const charge = c ? priceContract(c, { people: r.activeUsers, students: r.students }) : null;
        return {
        ...r,
        estimatedMonthly: charge ? charge.total : r.estimatedMonthly,
        contract: charge,
        legalReps: ((r.legalReps as Array<{ email: string }> | null) ?? []).map((x) => ({ ...x, email: isTechEmail(x.email) ? null : x.email })),
        };
      })
    );
  });

/** Alta de colegio: crea niveles, ciclo lectivo, períodos, reglas de alertas y su Representante Legal. */
// POST /schools
export const registerSchool = asyncHandler(async (req, res) => {
    const input = req.body as z.infer<typeof schoolBody>;
    if (await School.count({ where: { slug: input.slug } })) throw conflict(`Ya existe un colegio con el identificador "${input.slug}".`);
    const school = await createSchool({ name: input.name, slug: input.slug, cue: input.cue ?? null, levels: input.levels, year: input.year, outboundPaused: true });
    const { user, tempPassword } = await sequelize.transaction(async (transaction) => {
      const r = await findOrCreatePerson(input.admin, transaction);
      await UserRole.create({ userId: r.user.id, schoolId: school.id, role: RoleCode.REPRESENTANTE_LEGAL, levelId: null, title: null }, { transaction });
      return r;
    });
    // Nace con los envíos pausados: el acceso se entrega a mano o con "Dar acceso" cuando se activen.
    invalidateSchoolSession(user.id);
    await reconcileAccess(school.id);
    await audit({ schoolId: school.id, userId: req.user!.id, entity: 'School', entityId: school.id, action: 'create', after: { name: school.name, slug: school.slug } });
    res.status(201).json({
      school: await publicSchool(school),
      loginUrl: `${env.FRONTEND_URL}/c/${school.slug}`,
      legalRep: { name: `${user.firstName} ${user.lastName}`, login: user.dni ?? user.email, tempPassword, email: null },
    });
  });

/** Renombrar o suspender un colegio (baja lógica: nada se borra; sus usuarios dejan de poder entrar). */
// PATCH /schools/:id
export const updateSchool = asyncHandler(async (req, res) => {
    const school = await School.findByPk(Number(req.params.id));
    if (!school) throw notFound();
    const before = { name: school.name, active: school.active, outboundPaused: school.outboundPaused };
    await school.update(req.body);
    await audit({ schoolId: school.id, userId: req.user!.id, entity: 'School', entityId: school.id, action: 'update', before, after: req.body });
    invalidateSchoolSession();
    if (req.body.active !== undefined) await reconcileAccess(school.id);
    res.json(await publicSchool(school));
  });

/** Facturación de todos los colegios para un ciclo. */
// GET /billing
export const getPlatformBilling = asyncHandler(async (req, res) => {
    const cycle = (req.query as { cycle?: string }).cycle ?? cycleOf();
    const schools = await School.findAll({ attributes: ['id', 'name', 'active', 'isDemo'], order: [['name', 'ASC']] });
    const rows = [];
    for (const s of schools) {
      const b = await billingFor(s.id, cycle);
      rows.push({ schoolId: s.id, name: s.name, active: s.active, demo: s.isDemo, status: b.status, billableUsers: b.billableUsers, activeNow: b.activeNow, byCategory: b.byCategory, byPlan: b.byPlan, total: b.total, contract: b.contract && { name: b.contract.name, listTotal: b.contract.listTotal } });
    }
    // Los colegios de demostración se listan, pero no suman: no se facturan.
    const billed = rows.filter((r) => !r.demo);
    res.json({ cycle, currentCycle: cycleOf(), unitPrice: env.BILLING_PRICE_ARS, schools: rows, billableUsers: billed.reduce((t, r) => t + r.billableUsers, 0), total: billed.reduce((t, r) => t + r.total, 0) });
  });

// ---------- Colegios de demostración ----------

/** Contraseña compartida de las cuentas demo: fácil de dictar y de escribir en una tablet. */
const demoPassword = () => `Demo-${newTempPassword().slice(0, 6)}`;

/** Cuentas de relleno de un colegio demo: las que siguen con el email @example.com de ese colegio. */
const demoAccountsWhere = (schoolId: number) => ({ email: { [Op.like]: `%@${demoDomain(schoolId)}` } });

/** Lo que el formulario muestra antes de crear: cursos, docentes, familias y el monto mensual de lista. */
// POST /demo-schools/preview
export const previewDemoSchool = asyncHandler(async (req, res) => {
  const { config, contract } = req.body as { config: SizedDemoConfig; contract?: ContractInput };
  const plan = planDemoSchool(config);
  // Con acuerdo: lo que pagaría por mes mientras rige (mismo cálculo que la facturación).
  const charge = contract ? priceContract({ id: 0, ...contractFields(contract) }, { people: plan.totals.people, students: plan.totals.students }) : null;
  res.json({ config: plan.config, totals: plan.totals, charge, defaults: DEMO_DEFAULTS, limits: DEMO_LIMITS });
});

/**
 * Crea un colegio de demostración a medida (services/demoSchoolSized.ts): los niveles, años y cursos que se
 * elijan, con sus materias, docentes, alumnos y familias. Las cuentas usan emails @d<id>.example.com (no reciben
 * correo) y DNIs de 9 dígitos (no existen). Después, con "Dar acceso", la Representante Legal de relleno pasa a
 * ser la persona real del colegio visitado.
 */
// POST /demo-schools
export const createDemoSchoolHandler = asyncHandler(async (req, res) => {
  const { name, slug, config, contract } = req.body as { name: string; slug: string; config?: SizedDemoConfig; contract?: ContractInput };
  if (await School.count({ where: { slug } })) throw conflict(`Ya existe un colegio con el identificador "${slug}".`);
  // Valida el tamaño antes de crear nada (ej: demasiados alumnos).
  planDemoSchool(config);
  const password = demoPassword();
  let demo: Awaited<ReturnType<typeof createSizedDemoSchool>>;
  try {
    demo = await createSizedDemoSchool({ name, slug, password, config });
  } catch (err) {
    // Si quedó a medio armar, se suspende para poder eliminarlo desde la consola.
    await School.update({ active: false }, { where: { slug } });
    throw err;
  }
  if (contract) {
    const agreement = await SchoolContract.create({ schoolId: demo.school.id, ...contractFields(contract), createdById: req.user!.id });
    await audit({ schoolId: demo.school.id, userId: req.user!.id, entity: 'SchoolContract', entityId: agreement.id, action: 'create', after: contractFields(contract) });
  }
  invalidateSchoolSession();
  await audit({ schoolId: demo.school.id, userId: req.user!.id, entity: 'School', entityId: demo.school.id, action: 'create-demo', after: { name, slug, ...demo.plan.totals, byLevel: undefined, unscheduled: demo.plan.unscheduled } });
  const billing = await billingFor(demo.school.id, cycleOf());
  res.status(201).json({
    school: await publicSchool(demo.school),
    loginUrl: `${env.FRONTEND_URL}/c/${slug}`,
    password,
    accounts: await demoRoleAccounts(demo.school.id),
    totals: demo.plan.totals,
    /** Lo que muestra la Facturación del demo: personas con acceso y total del mes. */
    billing: { people: billing.billableUsers, total: billing.total, contract: billing.contract },
    /** El acuerdo cargado, aunque empiece en un mes que todavía no llegó. */
    contract: contract ? priceContract({ id: 0, ...contractFields(contract) }, { people: demo.plan.totals.people, students: demo.plan.totals.students }) : null,
  });
});

/** Genera una contraseña nueva para todas las cuentas de relleno del colegio demo (si se perdió la anterior). */
// POST /schools/:id/demo-password
export const resetDemoPassword = asyncHandler(async (req, res) => {
  const school = await School.findByPk(Number(req.params.id));
  if (!school) throw notFound();
  if (!school.isDemo) throw badRequest('Solo los colegios de demostración tienen una contraseña compartida.');
  const password = demoPassword();
  const accounts = await User.findAll({ where: demoAccountsWhere(school.id), attributes: ['id', 'tokenVersion'] });
  const hash = await bcrypt.hash(password, 10);
  // Sube tokenVersion: cierra las sesiones abiertas con la contraseña anterior.
  await sequelize.query(`UPDATE "User" SET password = :hash, "mustChangePassword" = false, "tokenVersion" = "tokenVersion" + 1 WHERE id IN (:ids)`, { replacements: { hash, ids: accounts.length ? accounts.map((u) => u.id) : [0] } });
  for (const u of accounts) invalidateAccountCache(u.id);
  await audit({ schoolId: school.id, userId: req.user!.id, entity: 'School', entityId: school.id, action: 'reset-demo-password', after: { accounts: accounts.length } });
  res.json({ password, accounts: await demoRoleAccounts(school.id) });
});

/**
 * Le da acceso de Representante Legal a una persona real y le manda sus datos de ingreso por mail.
 *  - Colegio con Representante Legal de relleno (demo): esa cuenta pasa a ser la de la persona.
 *  - El email ya es de alguien con cuenta: se le suma el rol (conserva su contraseña).
 *  - Ya es Representante Legal de este colegio y nunca ingresó: se le reenvía el acceso con una contraseña nueva.
 */
// POST /schools/:id/legal-rep-access
export const grantLegalRepAccess = asyncHandler(async (req, res) => {
  const school = await School.findByPk(Number(req.params.id));
  if (!school) throw notFound();
  const paused = await isOutboundPaused(school.id);
  const input = req.body as { firstName: string; lastName: string; email: string };
  if (isUndeliverableEmail(input.email)) throw badRequest('Cargá el email real de la persona: a esa dirección no le llega correo.');

  const reps = (await UserRole.findAll({ where: { schoolId: school.id, role: RoleCode.REPRESENTANTE_LEGAL, active: true }, include: [{ model: User }] })) as Array<UserRole & { User?: User }>;
  const placeholder = reps.map((r) => r.User).find((u): u is User => !!u && isUndeliverableEmail(u.email));
  const existing = await User.findOne({ where: { email: input.email } });
  const name = `${input.firstName} ${input.lastName}`;
  let user: User;
  let password: string | null = null;
  let mode: 'new' | 'resent' | 'existing';

  if (existing && reps.some((r) => r.userId === existing.id)) {
    // Ya tiene el rol: reenvío del acceso.
    if (existing.lastLogin) throw conflict(`${existing.firstName} ya ingresó a Sentryx con ese email. Si no recuerda su contraseña, puede usar "Olvidé mi contraseña" en la pantalla de ingreso.`);
    password = (await resetToTemporaryPassword(existing, school.name)).tempPassword;
    user = existing;
    mode = 'resent';
  } else if (existing) {
    // La persona ya tiene cuenta en Sentryx (otro colegio o familia): se le suma el rol.
    const [role, created] = await UserRole.findOrCreate({
      where: { userId: existing.id, schoolId: school.id, role: RoleCode.REPRESENTANTE_LEGAL },
      defaults: { userId: existing.id, schoolId: school.id, role: RoleCode.REPRESENTANTE_LEGAL, levelId: null, title: null },
    });
    if (!created && !role.active) await role.update({ active: true });
    if (placeholder) await UserRole.update({ active: false }, { where: { userId: placeholder.id, schoolId: school.id, role: RoleCode.REPRESENTANTE_LEGAL } });
    user = existing;
    mode = 'existing';
    sendMail({
      to: existing.email,
      subject: `Tu acceso a ${school.name} en Sentryx`,
      html: brandEmail({
        title: `¡Hola ${existing.firstName}!`,
        paragraphs: [`Te dimos acceso a ${school.name} en Sentryx como Representante Legal.`, 'Entrá con tu email y tu contraseña de siempre.'],
        box: [`Usuario: ${existing.email}`],
        cta: { label: 'Ingresar', url: `${env.FRONTEND_URL}/c/${school.slug}` },
      }),
    });
  } else if (placeholder) {
    // Colegio demo: la Representante Legal de relleno pasa a ser esta persona.
    password = newTempPassword();
    await placeholder.update({ firstName: input.firstName, lastName: input.lastName, email: input.email });
    await User.update({ password: await bcrypt.hash(password, 10), mustChangePassword: true, tokenVersion: (placeholder.tokenVersion ?? 0) + 1 }, { where: { id: placeholder.id } });
    invalidateAccountCache(placeholder.id);
    user = (await User.findByPk(placeholder.id))!;
    sendWelcome(user, password, school.name);
    mode = 'new';
  } else {
    const r = await sequelize.transaction(async (transaction) => {
      const created = await findOrCreatePerson({ firstName: input.firstName, lastName: input.lastName, email: input.email, phone: null }, transaction);
      await UserRole.create({ userId: created.user.id, schoolId: school.id, role: RoleCode.REPRESENTANTE_LEGAL, levelId: null, title: null }, { transaction });
      return created;
    });
    user = r.user;
    password = r.tempPassword;
    if (password) sendWelcome(user, password, school.name);
    mode = 'new';
  }

  invalidateSchoolSession();
  await reconcileAccess(school.id);
  await audit({ schoolId: school.id, userId: req.user!.id, entity: 'UserRole', entityId: user.id, action: 'legal-rep-access', after: { email: input.email, mode } });
  res.json({
    mode,
    name,
    emailed: env.mailEnabled && !paused,
    loginUrl: `${env.FRONTEND_URL}/c/${school.slug}`,
    credentials: password ? [{ name, login: user.dni ?? user.email, tempPassword: password, email: paused ? null : user.email }] : [],
  });
});

// ---------- Acuerdos comerciales (plan incluido, precio pactado y topes por período) ----------

type ContractInput = z.infer<typeof contractBody>;

/** Deja solo los campos que corresponden a la modalidad y a los topes elegidos. */
const contractFields = (input: ContractInput) => ({
  name: input.name,
  startCycle: input.startCycle,
  endCycle: input.endCycle,
  includedPlan: input.includedPlan,
  pricingMode: input.pricingMode,
  pricePerPerson: input.pricingMode === 'PER_PERSON' ? input.pricePerPerson ?? null : null,
  monthlyAmount: input.pricingMode === 'FLAT' ? input.monthlyAmount ?? null : null,
  maxPeople: input.maxPeople ?? null,
  extraPersonPrice: input.maxPeople ? input.extraPersonPrice ?? null : null,
  maxStudents: input.maxStudents ?? null,
  extraStudentPrice: input.maxStudents ? input.extraStudentPrice ?? null : null,
  notes: input.notes || null,
  invoicing: !!input.invoicing,
  billedMonths: input.billedMonths?.length && input.billedMonths.length < 12 ? [...new Set(input.billedMonths)].sort((a, b) => a - b) : null,
  dueDay: input.dueDay ?? 15,
  lateRateMonthly: input.lateRateMonthly ?? 4,
  paymentInfo: input.paymentInfo || null,
});

/** Si el acuerdo ya rige y factura este mes, la cuenta sale en el momento (sin esperar a la tarea de cada hora). */
const issueNow = (schoolId: number) => {
  ensureInvoice(schoolId).catch((err) => console.error('[invoices] emitir', err));
};

/** Un colegio no puede tener dos acuerdos en el mismo mes. */
const assertNoOverlap = async (schoolId: number, input: ContractInput, exceptId?: number) => {
  const other = await SchoolContract.findOne({
    where: { schoolId, startCycle: { [Op.lte]: input.endCycle }, endCycle: { [Op.gte]: input.startCycle }, ...(exceptId ? { id: { [Op.ne]: exceptId } } : {}) },
  });
  if (other) throw conflict(`Ese período se pisa con el acuerdo "${other.name}" (${other.startCycle} a ${other.endCycle}). Cambiá las fechas o editá ese acuerdo.`);
};

/** Personas con acceso y alumnos activos hoy: lo que se compara con los topes. */
const usageNow = async (schoolId: number) => {
  const [people, students] = await Promise.all([AccessPeriod.count({ where: { schoolId, endedAt: null } }), Student.count({ where: { schoolId, active: true } })]);
  return { people, students };
};

/** Acuerdos de un colegio, con lo que daría cada uno con las personas y los alumnos de hoy. */
// GET /schools/:id/contracts
export const listContracts = asyncHandler(async (req, res) => {
  const school = await School.findByPk(Number(req.params.id), { attributes: ['id', 'name'] });
  if (!school) throw notFound();
  const [contracts, usage] = await Promise.all([SchoolContract.findAll({ where: { schoolId: school.id }, order: [['startCycle', 'DESC']] }), usageNow(school.id)]);
  const now = cycleOf();
  res.json({
    currentCycle: now,
    usage,
    listPrices: Object.fromEntries(PLAN_CATALOG.map((p) => [p.code, p.price])),
    contracts: contracts.map((c) => ({
      ...c.toJSON(),
      status: c.endCycle < now ? 'ENDED' : c.startCycle > now ? 'UPCOMING' : 'ACTIVE',
      estimate: priceContract(c, usage),
    })),
  });
});

// POST /schools/:id/contracts
export const createContract = asyncHandler(async (req, res) => {
  const school = await School.findByPk(Number(req.params.id), { attributes: ['id'] });
  if (!school) throw notFound();
  const input = req.body as ContractInput;
  await assertNoOverlap(school.id, input);
  const contract = await SchoolContract.create({ schoolId: school.id, ...contractFields(input), createdById: req.user!.id });
  await audit({ schoolId: school.id, userId: req.user!.id, entity: 'SchoolContract', entityId: contract.id, action: 'create', after: contractFields(input) });
  // El plan incluido cambia las funciones de todo el colegio.
  invalidateSchoolSession();
  issueNow(school.id);
  res.status(201).json(contract);
});

// PATCH /contracts/:id
export const updateContract = asyncHandler(async (req, res) => {
  const contract = await SchoolContract.findByPk(Number(req.params.id));
  if (!contract) throw notFound();
  const input = req.body as ContractInput;
  await assertNoOverlap(contract.schoolId, input, contract.id);
  const before = contractFields(contract as unknown as ContractInput);
  await contract.update(contractFields(input));
  await audit({ schoolId: contract.schoolId, userId: req.user!.id, entity: 'SchoolContract', entityId: contract.id, action: 'update', before, after: contractFields(input) });
  invalidateSchoolSession();
  issueNow(contract.schoolId);
  res.json(contract);
});

/** Borra un acuerdo. Los meses ya cerrados conservan el suyo: quedó copiado en la liquidación. */
// DELETE /contracts/:id
export const deleteContract = asyncHandler(async (req, res) => {
  const contract = await SchoolContract.findByPk(Number(req.params.id));
  if (!contract) throw notFound();
  const before = contractFields(contract as unknown as ContractInput);
  await contract.destroy();
  await audit({ schoolId: contract.schoolId, userId: req.user!.id, entity: 'SchoolContract', entityId: contract.id, action: 'delete', before });
  invalidateSchoolSession();
  res.status(204).end();
});

/** Qué se borraría al eliminar un colegio (se muestra antes de confirmar). */
// GET /schools/:id/deletion
export const getDeletionSummary = asyncHandler(async (req, res) => {
  res.json(await deletionSummary(Number(req.params.id)));
});

/** Eliminación definitiva: el colegio tiene que estar suspendido y se confirma con su identificador. */
// DELETE /schools/:id
export const deleteSchool = asyncHandler(async (req, res) => {
  const result = await deleteSchoolPermanently({ schoolId: Number(req.params.id), confirmSlug: (req.body as { confirm: string }).confirm, deletedById: req.user!.id });
  res.json(result);
});

// GET /users/:id/deletion
export const getUserDeletion = asyncHandler(async (req, res) => {
  res.json(await userDeletionSummary(Number(req.params.id), req.user!.id));
});

// DELETE /users/:id
export const deleteUserAccount = asyncHandler(async (req, res) => {
  const { confirm, mode } = req.body as { confirm: string; mode: 'DELETE' | 'ANONYMIZE' };
  res.json(await deleteUser({ userId: Number(req.params.id), actorId: req.user!.id, confirm, expectedMode: mode }));
});

// ---------- Equipo Sentryx (superadmins) ----------

/** GET /platform/superadmins — quiénes tienen la consola. */
export const listSuperadmins = asyncHandler(async (_req, res) => {
  const rows = await UserRole.findAll({
    where: { role: RoleCode.SUPERADMIN, schoolId: null, active: true },
    include: [{ model: User, attributes: ['id', 'firstName', 'lastName', 'email', 'dni', 'lastLogin', 'isActive'] }],
    order: [[User, 'lastName', 'ASC']],
  });
  res.json(rows.map((r) => (r as UserRole & { User?: User }).User).filter(Boolean));
});

/**
 * POST /platform/superadmins — suma a alguien del equipo. Por diseño NO hay forma de quitar a un superadmin
 * desde la consola (ni a uno mismo ni a otro): solo por consola del servidor (`npm run superadmin -- --remove`).
 */
export const createSuperadmin = asyncHandler(async (req, res) => {
  const input = req.body as { firstName: string; lastName: string; email: string; dni?: string | null };
  const { user, tempPassword } = await sequelize.transaction(async (transaction) => findOrCreatePerson({ ...input, phone: null }, transaction));
  await grantPlatformRole(user.id, RoleCode.SUPERADMIN);
  invalidateAccountCache(user.id);
  await audit({ schoolId: null, userId: req.user!.id, entity: 'UserRole', entityId: user.id, action: 'grant-superadmin', after: { email: user.email } });
  if (!isTechEmail(user.email)) {
    sendMail({
      to: user.email,
      subject: 'Tu acceso a la consola de Sentryx',
      html: brandEmail({
        title: `¡Hola ${user.firstName}!`,
        paragraphs: ['Te sumaron al equipo de Sentryx: desde la consola podés dar de alta colegios, ver la facturación y atender los reportes de los usuarios.', tempPassword ? 'Entrá con tu email y la contraseña temporal; al ingresar te vamos a pedir que elijas una propia.' : 'Entrá con tu email y tu contraseña de siempre.'],
        box: tempPassword ? [`Usuario: ${user.email}`, `Contraseña temporal: ${tempPassword}`] : [`Usuario: ${user.email}`],
        cta: { label: tempPassword ? 'Ingresar ahora' : 'Ingresar', url: tempPassword ? loginLink(user, tempPassword) : `${env.FRONTEND_URL}/login` },
      }),
    });
  }
  res.status(201).json({ user: { id: user.id, firstName: user.firstName, lastName: user.lastName, email: user.email }, tempPassword });
});
