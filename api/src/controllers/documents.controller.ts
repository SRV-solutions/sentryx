/**
 * Documentos del colegio:
 *  - Constancia de alumno regular: la descargan las familias (de sus hijos), el estudiante con cuenta (la propia) y
 *    el personal con users:update. Cada una tiene un código para verificarla sin cuenta (QR → /verificar/CODIGO).
 *  - Conformidades: la conducción, secretaría o administración pide que las familias acepten (o autoricen) algo;
 *    se sigue quién respondió por alumno y se puede recordar a quienes faltan.
 */
import { randomBytes } from 'crypto';
import { Op, QueryTypes } from 'sequelize';
import { z } from 'zod';
import {
  AcademicYear, ConsentForm, ConsentResponse, Division, Enrollment, EnrollmentCertificate, Level, School, Student, StudentGuardian, User, sequelize,
} from '../models';
import type { CertificateIssuer, CertificateSnapshot } from '../models/school/documents';
import { asyncHandler, badRequest, conflict, forbidden, notFound } from '../lib/http';
import { audit } from '../services/audit';
import { notify } from '../services/notifications';
import { resolveLogo } from '../services/branding';
import { SchoolSession, assertStudentAccess } from '../services/schoolSession';
import { audienceLabel, audienceStudents } from '../services/studentAudience';
import { signAttachments, toAttachments } from './announcements.controller';
import { Entity, Action } from '../constants/permissions';
import * as V from '../validators/documents.validator';

const query = <T>(sql: string, replacements: Record<string, unknown>) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT }) as Promise<T[]>;
const dayLabel = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('es-AR', { day: 'numeric', month: 'long' });

// ======================= Constancia de alumno regular =======================

/** Sin 0/O ni 1/I (se leen igual impresos). 32 símbolos: cada byte da uno sin sesgo. */
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from(randomBytes(10), (b) => CODE_CHARS[b % 32]).join('');
const formatCode = (code: string) => `${code.slice(0, 5)}-${code.slice(5)}`;
/** Tope diario por alumno (evita que se generen cientos por error o abuso). */
const DAILY_LIMIT = 20;

const certificateView = async (c: EnrollmentCertificate) => ({
  code: formatCode(c.code),
  issuedAt: c.createdAt,
  presentedTo: c.presentedTo,
  issuedAs: c.issuedAs,
  ...c.snapshot,
  school: { ...c.snapshot.school, logoUrl: await resolveLogo({ logoUrl: c.snapshot.school.logoUrl }) },
  verifyPath: `/verificar/${formatCode(c.code)}`,
});

/** Quién la pide: el propio estudiante, la familia o el personal (con users:update y alcance sobre el alumno). */
const issuerFor = async (session: SchoolSession, studentId: number): Promise<CertificateIssuer> => {
  if (session.self?.studentId === studentId) return 'ESTUDIANTE';
  if (session.childIds.includes(studentId)) return 'FAMILIA';
  if (session.isStaff && session.can(Entity.USERS, Action.UPDATE)) {
    await assertStudentAccess(session, studentId);
    return 'PERSONAL';
  }
  throw forbidden('No podés emitir constancias de este alumno.');
};

// POST /certificates
export const createCertificate = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const { studentId, presentedTo } = req.body as z.infer<typeof V.createCertificate.body>;
  const issuedAs = await issuerFor(session, studentId);
  const school = (await School.findByPk(session.schoolId))!;
  const settings = school.documentSettings ?? {};
  if (issuedAs !== 'PERSONAL' && settings.familiesCanIssue === false) throw forbidden('Tu colegio entrega las constancias desde secretaría: pedila ahí.');
  if (!session.academicYearId) throw badRequest('No hay un ciclo lectivo vigente.');

  const student = await Student.findOne({ where: { id: studentId, schoolId: session.schoolId } });
  if (!student) throw notFound('Alumno inexistente.');
  const enrollment = await Enrollment.findOne({
    where: { studentId, academicYearId: session.academicYearId, status: 'ACTIVE' },
    include: [{ model: Division, where: { schoolId: session.schoolId }, include: [{ model: Level, attributes: ['name'] }] }],
  });
  const division = (enrollment as unknown as { Division?: Division & { Level?: Level } } | null)?.Division;
  if (!student.active || !enrollment || !division) throw badRequest(`${student.firstName} no figura como alumno/a regular en el ciclo vigente, así que no se puede emitir la constancia.`);

  const since = new Date();
  since.setHours(0, 0, 0, 0);
  if ((await EnrollmentCertificate.count({ where: { studentId, createdAt: { [Op.gte]: since } } })) >= DAILY_LIMIT) {
    throw conflict('Ya se emitieron muchas constancias de este alumno hoy. Usá alguna de las anteriores o probá mañana.');
  }
  const year = await AcademicYear.findByPk(session.academicYearId, { attributes: ['year'] });
  const snapshot: CertificateSnapshot = {
    school: { name: school.name, cue: school.cue, address: school.address, logoUrl: school.logoUrl },
    student: { firstName: student.firstName, lastName: student.lastName, dni: student.dni },
    level: division.Level?.name ?? '',
    division: division.name,
    year: year?.year ?? new Date().getFullYear(),
    city: settings.city?.trim() || null,
    signer: { name: settings.signerName?.trim() || null, role: settings.signerRole?.trim() || null },
  };
  let cert: EnrollmentCertificate | null = null;
  for (let attempt = 0; !cert && attempt < 5; attempt++) {
    try {
      cert = await EnrollmentCertificate.create({
        schoolId: session.schoolId, studentId, academicYearId: session.academicYearId, divisionId: division.id, code: newCode(),
        presentedTo: presentedTo ?? null, issuedById: session.userId, issuedAs, snapshot,
      });
    } catch (err) {
      if ((err as { name?: string }).name !== 'SequelizeUniqueConstraintError') throw err;
    }
  }
  if (!cert) throw conflict('No pudimos generar el código. Probá de nuevo.');
  await audit({ schoolId: session.schoolId, userId: session.userId, entity: 'EnrollmentCertificate', entityId: cert.id, action: 'create', after: { studentId, code: cert.code, issuedAs, presentedTo } });
  res.status(201).json(await certificateView(cert));
});

// GET /certificates/:code — para imprimirla otra vez (quien la emitió, la familia, el alumno o el personal).
export const getCertificate = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const cert = await EnrollmentCertificate.findOne({ where: { code: (req.params as { code: string }).code, schoolId: session.schoolId } });
  if (!cert) throw notFound('No existe esa constancia.');
  if (cert.issuedById !== session.userId) await issuerFor(session, cert.studentId);
  res.json(await certificateView(cert));
});

/**
 * Verificación pública (sin cuenta): quien recibe la constancia comprueba que es auténtica. Muestra lo justo
 * para cotejar con el papel: nombre, últimos dígitos del DNI, curso, ciclo y si hoy sigue siendo alumno regular.
 */
// GET /public/certificates/:code
export const verifyCertificate = asyncHandler(async (req, res) => {
  const cert = await EnrollmentCertificate.findOne({ where: { code: (req.params as { code: string }).code } });
  if (!cert) throw notFound('No existe una constancia con ese código. Revisá que esté bien escrito.');
  const s = cert.snapshot;
  const [current] = await query<{ ok: number }>(
    `SELECT 1 AS ok FROM "Enrollment" e JOIN "Student" st ON st.id = e."studentId" AND st.active
      WHERE e."studentId" = :st AND e."academicYearId" = :yid AND e.status = 'ACTIVE'`,
    { st: cert.studentId, yid: cert.academicYearId }
  );
  res.json({
    valid: true,
    code: formatCode(cert.code),
    issuedAt: cert.createdAt,
    presentedTo: cert.presentedTo,
    school: { name: s.school.name, cue: s.school.cue },
    student: { name: `${s.student.firstName} ${s.student.lastName}`, dniEnd: s.student.dni ? s.student.dni.replace(/\D/g, '').slice(-3) : null },
    level: s.level,
    division: s.division,
    year: s.year,
    stillRegular: !!current,
  });
});

// ======================= Conformidades =======================

/** Familiares que reciben avisos de esos alumnos. */
const guardiansOf = async (studentIds: number[]) =>
  studentIds.length
    ? [...new Set((await StudentGuardian.findAll({ where: { studentId: studentIds, active: true, receivesCommunications: true }, attributes: ['userId'], raw: true })).map((g) => g.userId as number))]
    : [];

/** Respuestas que ve quien sigue la conformidad: todas, o solo las de sus cursos. */
const scopeSql = (session: SchoolSession, alias = 'r') => (session.scope.all ? '' : `AND ${alias}."divisionId" IN (:scopeDivs)`);
const scopeParam = (session: SchoolSession) => ({ scopeDivs: session.scope.divisionIds.length ? session.scope.divisionIds : [0] });

// POST /consents/preview
export const previewConsent = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const { audience } = req.body as z.infer<typeof V.previewConsent.body>;
  const rows = await audienceStudents(session, audience);
  const families = await guardiansOf(rows.map((r) => r.studentId));
  res.json({ students: rows.length, divisions: new Set(rows.map((r) => r.divisionId)).size, families: families.length, label: await audienceLabel(session.schoolId, audience) });
});

// POST /consents
export const createConsent = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const input = req.body as z.infer<typeof V.createConsent.body>;
  const targets = await audienceStudents(session, input.audience);
  if (!targets.length) throw badRequest('No hay alumnos activos en ese destino.');
  if (input.dueDate && input.dueDate < new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)) throw badRequest('La fecha límite ya pasó.');
  const attachments = await toAttachments(session, input.attachments);
  const form = await sequelize.transaction(async (transaction) => {
    const f = await ConsentForm.create(
      {
        schoolId: session.schoolId, academicYearId: session.academicYearId!, title: input.title, body: input.body, attachments, audience: input.audience,
        mode: input.mode, dueDate: input.dueDate ?? null, students: targets.length, closedAt: null, lastRemindedAt: null, createdById: session.userId,
      },
      { transaction }
    );
    for (let i = 0; i < targets.length; i += 1000) {
      await ConsentResponse.bulkCreate(
        targets.slice(i, i + 1000).map((t) => ({
          formId: f.id, schoolId: session.schoolId, studentId: t.studentId, divisionId: t.divisionId,
          status: 'PENDING' as const, respondedById: null, respondedAt: null, comment: null, ip: null, userAgent: null,
        })),
        { transaction }
      );
    }
    await audit({ schoolId: session.schoolId, userId: session.userId, entity: 'ConsentForm', entityId: f.id, action: 'create', after: { title: input.title, mode: input.mode, audience: input.audience, students: targets.length } }, transaction);
    return f;
  });
  if (input.notifyFamilies) {
    notify({
      userIds: await guardiansOf(targets.map((t) => t.studentId)),
      title: input.mode === 'CHOICE' ? `Autorización para responder: ${input.title}` : `Conformidad para firmar: ${input.title}`,
      message: `${input.dueDate ? `Hasta el ${dayLabel(input.dueDate)}. ` : ''}Entrá a "Conformidades" para leerla y responder.`,
      type: 'consent',
      link: '/conformidades',
      email: 'fallback',
    });
  }
  res.status(201).json({ id: form.id, students: targets.length });
});

// GET /consents
export const listConsents = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const rows = await query<Record<string, unknown> & { audience: ConsentForm['audience'] }>(
    `SELECT f.id, f.title, f.mode, f."dueDate", f."closedAt", f."createdAt", f.audience, f."lastRemindedAt",
            u."firstName" || ' ' || u."lastName" AS "createdBy",
            COUNT(r.id)::int AS total,
            COUNT(r.id) FILTER (WHERE r.status = 'ACCEPTED')::int AS accepted,
            COUNT(r.id) FILTER (WHERE r.status = 'DECLINED')::int AS declined,
            COUNT(r.id) FILTER (WHERE r.status = 'PENDING')::int AS pending
       FROM "ConsentForm" f
       LEFT JOIN "ConsentResponse" r ON r."formId" = f.id ${scopeSql(session)}
       LEFT JOIN "User" u ON u.id = f."createdById"
      WHERE f."schoolId" = :sid
      GROUP BY f.id, u.id
     HAVING COUNT(r.id) > 0 OR f."createdById" = :me
      ORDER BY f."createdAt" DESC
      LIMIT 100`,
    { sid: session.schoolId, me: session.userId, ...scopeParam(session) }
  );
  res.json(await Promise.all(rows.map(async (r) => ({ ...r, audienceLabel: await audienceLabel(session.schoolId, r.audience) }))));
});

/** La conformidad, si la persona la puede seguir (tiene alumnos de sus cursos o la creó). */
const formInScope = async (session: SchoolSession, id: number) => {
  const form = await ConsentForm.findOne({ where: { id, schoolId: session.schoolId } });
  if (!form) throw notFound('Conformidad inexistente.');
  if (!session.scope.all && form.createdById !== session.userId) {
    const visible = await ConsentResponse.count({ where: { formId: form.id, divisionId: session.scope.divisionIds } });
    if (!visible) throw forbidden('Esa conformidad no es de tus cursos.');
  }
  return form;
};

// GET /consents/:id
export const getConsent = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const { status, divisionId } = req.query as unknown as z.infer<typeof V.getConsent.query>;
  const form = await formInScope(session, Number(req.params.id));
  const params = { fid: form.id, status, divisionId, ...scopeParam(session) };
  const byDivision = await query<{ divisionId: number; name: string; total: number; accepted: number; declined: number; pending: number }>(
    `SELECT d.id AS "divisionId", d.name, COUNT(r.id)::int AS total,
            COUNT(r.id) FILTER (WHERE r.status = 'ACCEPTED')::int AS accepted,
            COUNT(r.id) FILTER (WHERE r.status = 'DECLINED')::int AS declined,
            COUNT(r.id) FILTER (WHERE r.status = 'PENDING')::int AS pending
       FROM "ConsentResponse" r JOIN "Division" d ON d.id = r."divisionId"
      WHERE r."formId" = :fid ${scopeSql(session)}
      GROUP BY d.id ORDER BY d."levelId", d."gradeYear", d.name`,
    params
  );
  const responses = await query<Record<string, unknown>>(
    `SELECT r.id, r."studentId", s."firstName", s."lastName", d.name AS division, r."divisionId", r.status, r."respondedAt", r.comment,
            u."firstName" || ' ' || u."lastName" AS "respondedBy", g.relationship
       FROM "ConsentResponse" r
       JOIN "Student" s ON s.id = r."studentId"
       JOIN "Division" d ON d.id = r."divisionId"
       LEFT JOIN "User" u ON u.id = r."respondedById"
       LEFT JOIN "StudentGuardian" g ON g."studentId" = r."studentId" AND g."userId" = r."respondedById"
      WHERE r."formId" = :fid ${scopeSql(session)}
        ${status === 'ALL' ? '' : 'AND r.status = :status'} ${divisionId ? 'AND r."divisionId" = :divisionId' : ''}
      ORDER BY d."levelId", d."gradeYear", d.name, s."lastName", s."firstName"
      LIMIT 3000`,
    params
  );
  const author = await User.findByPk(form.createdById, { attributes: ['firstName', 'lastName'] });
  const totals = byDivision.reduce((t, d) => ({ total: t.total + d.total, accepted: t.accepted + d.accepted, declined: t.declined + d.declined, pending: t.pending + d.pending }), { total: 0, accepted: 0, declined: 0, pending: 0 });
  res.json({
    id: form.id, title: form.title, body: form.body, mode: form.mode, dueDate: form.dueDate, closedAt: form.closedAt, createdAt: form.createdAt, lastRemindedAt: form.lastRemindedAt,
    attachments: await signAttachments(form.attachments), audienceLabel: await audienceLabel(session.schoolId, form.audience),
    createdBy: author ? `${author.firstName} ${author.lastName}` : null,
    totals, byDivision, responses,
  });
});

// POST /consents/:id/remind — avisa de nuevo a las familias que no respondieron (una vez cada 12 horas).
export const remindConsent = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const form = await formInScope(session, Number(req.params.id));
  if (form.closedAt) throw conflict('La conformidad está cerrada.');
  if (form.lastRemindedAt && Date.now() - new Date(form.lastRemindedAt).getTime() < 12 * 3_600_000) throw conflict('Ya se mandó un recordatorio hace menos de 12 horas.');
  const pending = await ConsentResponse.findAll({ where: { formId: form.id, status: 'PENDING', ...(session.scope.all ? {} : { divisionId: session.scope.divisionIds }) }, attributes: ['studentId'], raw: true });
  if (!pending.length) throw conflict('Ya respondieron todos.');
  const families = await guardiansOf(pending.map((p) => p.studentId));
  await form.update({ lastRemindedAt: new Date() });
  notify({
    userIds: families,
    title: `Recordatorio: ${form.title}`,
    message: `Todavía falta tu respuesta${form.dueDate ? ` (hasta el ${dayLabel(form.dueDate)})` : ''}. Entrá a "Conformidades" para leerla y responder.`,
    type: 'consent',
    link: '/conformidades',
    email: 'always',
  });
  await audit({ schoolId: session.schoolId, userId: session.userId, entity: 'ConsentForm', entityId: form.id, action: 'remind', after: { students: pending.length, families: families.length } });
  res.json({ students: pending.length, families: families.length });
});

// POST /consents/:id/close — no se aceptan más respuestas.
export const closeConsent = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const form = await formInScope(session, Number(req.params.id));
  if (form.closedAt) throw conflict('Ya estaba cerrada.');
  await form.update({ closedAt: new Date() });
  await audit({ schoolId: session.schoolId, userId: session.userId, entity: 'ConsentForm', entityId: form.id, action: 'close' });
  res.json({ ok: true });
});

/** Conformidades de los hijos (familias): pendientes primero. */
// GET /consents/mine
export const getMyConsents = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  if (!session.childIds.length) return res.json([]);
  const rows = await query<{ id: number; formId: number; studentId: number; firstName: string; lastName: string; status: string; respondedAt: Date | null; comment: string | null; respondedBy: string | null; respondedById: number | null }>(
    `SELECT r.id, r."formId", r."studentId", s."firstName", s."lastName", r.status, r."respondedAt", r.comment, r."respondedById",
            u."firstName" || ' ' || u."lastName" AS "respondedBy"
       FROM "ConsentResponse" r JOIN "Student" s ON s.id = r."studentId" LEFT JOIN "User" u ON u.id = r."respondedById"
      WHERE r."schoolId" = :sid AND r."studentId" IN (:kids)
      ORDER BY s."firstName"`,
    { sid: session.schoolId, kids: session.childIds }
  );
  if (!rows.length) return res.json([]);
  const forms = await ConsentForm.findAll({ where: { id: [...new Set(rows.map((r) => r.formId))], schoolId: session.schoolId }, order: [['createdAt', 'DESC']] });
  const authors = new Map((await User.findAll({ where: { id: [...new Set(forms.map((f) => f.createdById))] }, attributes: ['id', 'firstName', 'lastName'] })).map((u) => [u.id, `${u.firstName} ${u.lastName}`]));
  const out = await Promise.all(
    forms.map(async (f) => {
      const children = rows.filter((r) => r.formId === f.id).map(({ formId: _f, respondedById, ...r }) => ({ ...r, byMe: respondedById === session.userId }));
      return {
        id: f.id, title: f.title, body: f.body, mode: f.mode, dueDate: f.dueDate, closedAt: f.closedAt, createdAt: f.createdAt,
        createdBy: authors.get(f.createdById) ?? null, attachments: await signAttachments(f.attachments), children,
        pending: !f.closedAt && children.some((c) => c.status === 'PENDING'),
      };
    })
  );
  res.json(out.sort((a, b) => Number(b.pending) - Number(a.pending)));
});

/** La familia responde por un hijo. Queda registrado quién, cuándo, desde qué IP y con qué dispositivo. */
// POST /consents/:id/respond
export const respondConsent = asyncHandler(async (req, res) => {
  const session = req.schoolSession!;
  const { studentId, decision, comment } = req.body as z.infer<typeof V.respondConsent.body>;
  if (!session.childIds.includes(studentId)) throw forbidden('Solo la familia del alumno puede responder.');
  const result = await sequelize.transaction(async (transaction) => {
    const form = await ConsentForm.findOne({ where: { id: Number(req.params.id), schoolId: session.schoolId }, transaction });
    if (!form) throw notFound('Conformidad inexistente.');
    if (form.closedAt) throw conflict('La escuela ya cerró esta conformidad. Si necesitás cambiar algo, escribile a la escuela.');
    if (form.mode === 'ACCEPT' && decision === 'DECLINED') throw badRequest('Esta conformidad solo se puede aceptar. Si tenés dudas, escribile a la escuela.');
    const response = await ConsentResponse.findOne({ where: { formId: form.id, studentId, schoolId: session.schoolId }, lock: transaction.LOCK.UPDATE, transaction });
    if (!response) throw forbidden('Esta conformidad no es para tu hijo/a.');
    if (form.mode === 'ACCEPT' && response.status === 'ACCEPTED') throw conflict('Ya estaba aceptada.');
    const before = response.status;
    await response.update(
      { status: decision, respondedById: session.userId, respondedAt: new Date(), comment: comment ?? null, ip: (req.ip ?? '').slice(0, 64) || null, userAgent: String(req.headers['user-agent'] ?? '').slice(0, 300) || null },
      { transaction }
    );
    await audit({ schoolId: session.schoolId, userId: session.userId, entity: 'ConsentResponse', entityId: response.id, action: 'respond', before: { status: before }, after: { status: decision, studentId, formId: form.id, comment } }, transaction);
    return response;
  });
  res.json({ ok: true, status: result.status });
});

/** Para la sesión de las familias: cuántas conformidades tienen y cuántas faltan responder. */
export const familyConsentCounts = async (session: SchoolSession) => {
  if (!session.childIds.length) return undefined;
  const [row] = await query<{ total: number; pending: number }>(
    `SELECT COUNT(DISTINCT r."formId")::int AS total,
            COUNT(DISTINCT r."formId") FILTER (WHERE r.status = 'PENDING' AND f."closedAt" IS NULL)::int AS pending
       FROM "ConsentResponse" r JOIN "ConsentForm" f ON f.id = r."formId"
      WHERE r."schoolId" = :sid AND r."studentId" IN (:kids)`,
    { sid: session.schoolId, kids: session.childIds }
  );
  return row?.total ? row : undefined;
};

