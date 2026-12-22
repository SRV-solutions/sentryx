/**
 * Consola de Sentryx: factura electrónica de ARCA y cobro a los colegios.
 *  - Emisores: SRV y cada colegio. Solo el equipo de Sentryx carga certificados y configuración.
 *  - Datos fiscales de cada colegio (a nombre de quién sale la factura de SRV) y cuenta bancaria de SRV.
 *  - Factura de una cuenta mensual (emitir o reintentar) y transferencias informadas por los colegios.
 */
import { z } from 'zod';
import { ArcaIssuer, FileAsset, FiscalInvoice, PlatformSetting, School, SchoolInvoice, SchoolInvoicePayment, User, UserRole } from '../models';
import { asyncHandler, badRequest, conflict, notFound } from '../lib/http';
import { audit } from '../services/audit';
import { notify } from '../services/notifications';
import { signFiles } from '../services/files';
import { RoleCode } from '../constants/roles';
import { cuitLabel } from '../services/arca/catalog';
import { inspectCertificate, issuerView, testConnection } from '../services/arca/issuer';
import { seal, secretConfigured } from '../services/arca/secret';
import { fiscalDataBlocker, fiscalDocument, fiscalSummary, issueSchoolInvoiceFiscal } from '../services/fiscal';
import { invoiceView, lateInterest, monthName, payInvoice } from '../services/schoolInvoices';
import * as V from '../validators/fiscal.validator';

export const SRV_ACCOUNT_KEY = 'srvAccount';
export interface SrvAccount { holder: string; cuit: string; bank: string; cbu: string | null; alias: string | null; instructions: string | null }

/** Cuenta bancaria de SRV donde transfieren los colegios (null si todavía no se cargó). */
export const srvAccount = async () => ((await PlatformSetting.findByPk(SRV_ACCOUNT_KEY))?.value as SrvAccount | undefined) ?? null;

const money = (n: number) => `$${Math.round(n).toLocaleString('es-AR')}`;
const schoolIdOf = (scope: 'srv' | number) => (scope === 'srv' ? null : scope);

// GET /arca
export const getArca = asyncHandler(async (_req, res) => {
  const [issuers, schools, account] = await Promise.all([
    ArcaIssuer.findAll(),
    School.findAll({ attributes: ['id', 'name', 'isDemo', 'active', 'fiscalData'], order: [['name', 'ASC']] }),
    srvAccount(),
  ]);
  const bySchool = new Map(issuers.map((i) => [i.schoolId, i]));
  const srv = bySchool.get(null);
  res.json({
    secretConfigured: secretConfigured(),
    account,
    srv: srv ? issuerView(srv) : null,
    schools: schools.map((s) => ({
      id: s.id, name: s.name, demo: s.isDemo, active: s.active,
      fiscalData: s.fiscalData ?? null,
      fiscalDataBlocker: s.isDemo ? null : fiscalDataBlocker(s.fiscalData),
      issuer: bySchool.has(s.id) ? issuerView(bySchool.get(s.id)!) : null,
    })),
  });
});

// PUT /arca/account
export const putSrvAccount = asyncHandler(async (req, res) => {
  const input = req.body as z.infer<typeof V.putSrvAccount.body>;
  const value: SrvAccount = { holder: input.holder, cuit: input.cuit, bank: input.bank, cbu: input.cbu ?? null, alias: input.alias ?? null, instructions: input.instructions ?? null };
  const existing = await PlatformSetting.findByPk(SRV_ACCOUNT_KEY);
  const before = (existing?.value as SrvAccount | undefined) ?? null;
  if (existing) await existing.update({ value, updatedById: req.user!.id });
  else await PlatformSetting.create({ key: SRV_ACCOUNT_KEY, value, updatedById: req.user!.id });
  await audit({ schoolId: null, userId: req.user!.id, entity: 'PlatformSetting', action: existing ? 'update' : 'create', before, after: value });
  // Cambiar el destino de las transferencias es el fraude típico: se avisa al resto del equipo.
  if (!before || before.cbu !== value.cbu || before.alias !== value.alias) {
    const team = (await UserRole.findAll({ where: { role: RoleCode.SUPERADMIN, active: true }, attributes: ['userId'], raw: true })).map((r) => r.userId as number).filter((id) => id !== req.user!.id);
    if (team.length) notify({ userIds: team, title: 'Cambió la cuenta donde transfieren los colegios', message: `Ahora es ${value.alias ?? ''}${value.alias && value.cbu ? ' · ' : ''}${value.cbu ? `CBU …${value.cbu.slice(-6)}` : ''}. Si no lo reconocés, revisalo en Plataforma → ARCA y cobro.`, type: 'payment', link: '/plataforma/arca', email: 'always' });
  }
  res.json(value);
});

const configOf = (i: ArcaIssuer) => ({ cuit: i.cuit, legalName: i.legalName, address: i.address, ivaCondition: i.ivaCondition, pointOfSale: i.pointOfSale, voucherType: i.voucherType, environment: i.environment, enabled: i.enabled, invoiceFrom: i.invoiceFrom ?? null, certFingerprint: i.certFingerprint ?? null, certNotAfter: i.certNotAfter ?? null });

/** Alta o cambio de un emisor. El certificado y la clave se validan entre sí y contra el CUIT; la clave se guarda cifrada. */
// PUT /arca/issuers/:scope
export const putIssuer = asyncHandler(async (req, res) => {
  const { scope } = req.params as unknown as z.infer<typeof V.putIssuer.params>;
  const input = req.body as z.infer<typeof V.putIssuer.body>;
  const schoolId = schoolIdOf(scope);
  if (schoolId !== null) {
    const school = await School.findByPk(schoolId, { attributes: ['id', 'isDemo'] });
    if (!school) throw notFound('Ese colegio no existe.');
    if (school.isDemo && input.environment === 'PRODUCCION') throw badRequest('Un colegio de demostración solo puede usar el entorno de homologación.');
  }
  const existing = await ArcaIssuer.findOne({ where: { schoolId } });
  const before = existing ? configOf(existing) : null;
  let certificate: Partial<Pick<ArcaIssuer, 'certPem' | 'keySealed' | 'certFingerprint' | 'certSubject' | 'certNotAfter' | 'certLoadedAt'>> = {};
  if (input.certPem && input.keyPem) {
    const info = inspectCertificate(input.certPem, input.keyPem);
    if (info.cuit && info.cuit !== input.cuit) throw badRequest(`Ese certificado es del CUIT ${cuitLabel(info.cuit)} y el emisor que estás cargando es ${cuitLabel(input.cuit)}.`);
    certificate = { certPem: input.certPem, keySealed: seal(input.keyPem), certFingerprint: info.fingerprint, certSubject: info.subject, certNotAfter: info.notAfter, certLoadedAt: new Date() };
  } else if (existing?.certSubject) {
    const certCuit = /CUIT\s*(\d{11})/i.exec(existing.certSubject)?.[1];
    if (certCuit && certCuit !== input.cuit) throw badRequest(`El certificado cargado es del CUIT ${cuitLabel(certCuit)}: para cambiar el CUIT hay que cargar el certificado de ese CUIT.`);
  }
  if (input.enabled) {
    if (!secretConfigured()) throw badRequest('Falta configurar ARCA_SECRET en el servidor: sin eso no se puede activar la facturación.');
    if (!certificate.certPem && !existing?.certPem) throw badRequest('Para activar la facturación primero cargá el certificado y la clave privada.');
  }
  const data = {
    cuit: input.cuit, legalName: input.legalName, address: input.address, ivaCondition: input.ivaCondition, grossIncome: input.grossIncome ?? null, activityStart: input.activityStart ?? null,
    pointOfSale: input.pointOfSale, voucherType: input.voucherType, environment: input.environment, enabled: input.enabled, invoiceFrom: input.invoiceFrom ?? null, updatedById: req.user!.id, ...certificate,
  };
  // Con otro certificado, otro CUIT u otro entorno, el ticket de acceso guardado ya no sirve.
  const resetTicket = !!certificate.certPem || (existing && (existing.environment !== input.environment || existing.cuit !== input.cuit));
  const issuer = existing ? await existing.update({ ...data, ...(resetTicket ? { ticketSealed: null, ticketExpiresAt: null, lastTestAt: null, lastTestOk: null, lastTestMessage: null } : {}) }) : await ArcaIssuer.create({ schoolId, ...data });
  // En la auditoría va la huella del certificado, nunca el certificado ni la clave.
  await audit({ schoolId, userId: req.user!.id, entity: 'ArcaIssuer', entityId: issuer.id, action: existing ? 'update' : 'create', before, after: configOf(issuer) });
  res.json(issuerView(issuer));
});

// POST /arca/issuers/:scope/test
export const testIssuer = asyncHandler(async (req, res) => {
  const { scope } = req.params as unknown as z.infer<typeof V.testIssuer.params>;
  const issuer = await ArcaIssuer.findOne({ where: { schoolId: schoolIdOf(scope) } });
  if (!issuer) throw notFound('Primero guardá los datos del emisor.');
  if (!issuer.certPem || !issuer.keySealed) throw conflict('Primero cargá el certificado y la clave privada.');
  const result = await testConnection(issuer);
  res.json({ ...result, issuer: issuerView(issuer) });
});

// PUT /schools/:id/fiscal-data
export const putSchoolFiscalData = asyncHandler(async (req, res) => {
  const school = await School.findByPk(Number(req.params.id));
  if (!school) throw notFound();
  const input = req.body as z.infer<typeof V.putSchoolFiscalData.body>;
  const before = school.fiscalData ?? null;
  await school.update({ fiscalData: { cuit: input.cuit, legalName: input.legalName, ivaCondition: input.ivaCondition, address: input.address } });
  await audit({ schoolId: school.id, userId: req.user!.id, entity: 'School', entityId: school.id, action: 'fiscal-data', before, after: school.fiscalData });
  res.json({ fiscalData: school.fiscalData, fiscalDataBlocker: fiscalDataBlocker(school.fiscalData) });
});

/** Emite (o reintenta) la factura de ARCA de una cuenta mensual. Si ARCA la rechaza, el motivo queda en la cuenta. */
// POST /invoices/:id/fiscal
export const issueInvoiceFiscal = asyncHandler(async (req, res) => {
  const fiscal = await issueSchoolInvoiceFiscal(Number(req.params.id), req.user!.id);
  await audit({ schoolId: fiscal.schoolId, userId: req.user!.id, entity: 'FiscalInvoice', entityId: fiscal.id, action: 'issue', after: { status: fiscal.status, number: fiscal.number, cae: fiscal.cae, environment: fiscal.environment, amount: fiscal.amount } });
  res.json(fiscalSummary(fiscal));
});

// GET /fiscal-invoices/:id — el comprobante completo, para verlo e imprimirlo desde la consola
export const getFiscalInvoice = asyncHandler(async (req, res) => {
  const fiscal = await FiscalInvoice.findByPk(Number(req.params.id));
  if (!fiscal) throw notFound();
  res.json(await fiscalDocument(fiscal));
});

// ======================= Transferencias informadas por los colegios =======================

export const transferView = (p: SchoolInvoicePayment, extra: { reportedBy?: string | null; file?: { name: string; mimeType: string } | null } = {}) => ({
  id: p.id, invoiceId: p.invoiceId, amount: p.amount, paidOn: p.paidOn, operationNumber: p.operationNumber, note: p.note, status: p.status,
  rejectReason: p.rejectReason ?? null, reviewedAt: p.reviewedAt ?? null, createdAt: p.createdAt, hasFile: !!p.fileId, ...extra,
});

/** La última transferencia informada de cada cuenta, con quién la informó (para la consola). */
export const transfersFor = async (invoiceIds: number[]) => {
  const out = new Map<number, ReturnType<typeof transferView>>();
  if (!invoiceIds.length) return out;
  const rows = await SchoolInvoicePayment.findAll({ where: { invoiceId: invoiceIds }, order: [['id', 'ASC']] });
  const users = new Map((await User.findAll({ where: { id: [...new Set(rows.map((r) => r.reportedById))] }, attributes: ['id', 'firstName', 'lastName'] })).map((u) => [u.id, `${u.firstName} ${u.lastName}`]));
  for (const r of rows) out.set(r.invoiceId, transferView(r, { reportedBy: users.get(r.reportedById) ?? null }));
  return out;
};

const findTransfer = async (id: number) => {
  const transfer = await SchoolInvoicePayment.findByPk(id);
  if (!transfer) throw notFound();
  return transfer;
};

// GET /invoice-payments/:id/file
export const getTransferFile = asyncHandler(async (req, res) => {
  const transfer = await findTransfer(Number(req.params.id));
  const signed = transfer.fileId ? (await signFiles([transfer.fileId])).get(transfer.fileId) : null;
  if (!signed) throw notFound('No encontramos el archivo del comprobante.');
  res.json(signed);
});

const schoolPayers = async (schoolId: number) => (await UserRole.findAll({ where: { schoolId, role: RoleCode.REPRESENTANTE_LEGAL, active: true }, attributes: ['userId'], raw: true })).map((r) => r.userId as number);

/** Confirma la transferencia: la cuenta pasa a pagada con la fecha en que el colegio transfirió. */
// POST /invoice-payments/:id/approve
export const approveTransfer = asyncHandler(async (req, res) => {
  const transfer = await findTransfer(Number(req.params.id));
  if (transfer.status !== 'PENDING') throw conflict(transfer.status === 'APPROVED' ? 'Esa transferencia ya estaba confirmada.' : 'Esa transferencia ya fue rechazada.');
  const invoice = await SchoolInvoice.findByPk(transfer.invoiceId, { attributes: { exclude: ['lines'] } });
  if (!invoice) throw notFound();
  if (invoice.status !== 'PENDING') throw conflict(invoice.status === 'PAID' ? 'Esa cuenta ya figura pagada.' : 'Esa cuenta está anulada.');
  const { interestAmount } = req.body as z.infer<typeof V.approveTransfer.body>;
  const interest = interestAmount ?? lateInterest(invoice.amount, invoice.lateRateMonthly, invoice.dueDate, transfer.paidOn).interest;
  await transfer.update({ status: 'APPROVED', reviewedById: req.user!.id, reviewedAt: new Date() });
  await payInvoice(invoice, { paidAt: transfer.paidOn, interestAmount: interest }, req.user!.id);
  await audit({ schoolId: invoice.schoolId, userId: req.user!.id, entity: 'SchoolInvoicePayment', entityId: transfer.id, action: 'approve', after: { amount: transfer.amount, paidOn: transfer.paidOn, interest, operationNumber: transfer.operationNumber } });
  res.json({ ...invoiceView(invoice), note: invoice.note });
});

// POST /invoice-payments/:id/reject
export const rejectTransfer = asyncHandler(async (req, res) => {
  const transfer = await findTransfer(Number(req.params.id));
  if (transfer.status !== 'PENDING') throw conflict(transfer.status === 'APPROVED' ? 'Esa transferencia ya fue confirmada.' : 'Esa transferencia ya estaba rechazada.');
  const { reason } = req.body as z.infer<typeof V.rejectTransfer.body>;
  await transfer.update({ status: 'REJECTED', rejectReason: reason, reviewedById: req.user!.id, reviewedAt: new Date() });
  const invoice = await SchoolInvoice.findByPk(transfer.invoiceId, { attributes: ['id', 'schoolId', 'cycle'] });
  await audit({ schoolId: transfer.schoolId, userId: req.user!.id, entity: 'SchoolInvoicePayment', entityId: transfer.id, action: 'reject', after: { reason, amount: transfer.amount } });
  notify({
    userIds: await schoolPayers(transfer.schoolId),
    title: 'Revisá la transferencia que informaste',
    message: `No pudimos confirmar el pago de ${money(transfer.amount)}${invoice ? ` de la cuenta de ${monthName(invoice.cycle)}` : ''}: ${reason}`,
    type: 'payment', link: '/facturacion', email: 'always',
  });
  res.json({ ok: true });
});

/** Archivo listo del colegio para respaldar una transferencia (lo usa el controlador del colegio). */
export const billingFile = (schoolId: number, userId: number, fileId: number) => FileAsset.findOne({ where: { id: fileId, schoolId, uploaderId: userId, purpose: 'BILLING', status: 'READY' } });
