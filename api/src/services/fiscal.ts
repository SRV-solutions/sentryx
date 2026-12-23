/**
 * COMPROBANTES DE ARCA (models/school/fiscal.ts).
 *
 * Dos circuitos con el mismo motor:
 *  - PLATFORM: SRV le factura a cada colegio su cuenta mensual (sale sola al emitirse la cuenta).
 *  - FAMILY: cada colegio, con su propio CUIT y certificado, les factura a las familias los cobros ya pagados.
 *
 * Reglas del motor (processInvoice):
 *  - Una operación por emisor a la vez (candado), porque la numeración es correlativa.
 *  - Antes de llamar a ARCA se guarda el número que se pide (último autorizado + 1). Si la llamada se corta, el
 *    comprobante queda "en duda" (ERROR) y antes de cualquier otro pedido se le pregunta a ARCA si llegó a
 *    autorizarlo: así nunca se factura dos veces lo mismo ni se pierde un CAE.
 *  - Un comprobante con CAE no se borra ni se modifica (solo se anula con una nota de crédito, que no se emite desde acá).
 */
import { Op, QueryTypes } from 'sequelize';
import { ArcaIssuer, FeeCharge, FiscalInvoice, School, SchoolInvoice, Student, StudentGuardian, User, UserRole, sequelize } from '../models';
import type { FiscalItem } from '../models/school/fiscal';
import type { SchoolFiscalData } from '../models/school/structure';
import { RoleCode } from '../constants/roles';
import { conflict, notFound } from '../lib/http';
import { cycleOf, todayLocal } from '../lib/cycles';
import { notify } from './notifications';
import { DOC, DOC_LABEL, ISSUER_IVA_LABEL, RECEIVER_IVA, RECEIVER_IVA_LABEL, VOUCHER_LETTER, cuitLabel, validCuit, voucherLabel, voucherNumber, type ReceiverIva } from './arca/catalog';
import { endpointsFor, issuerBlocker, issuerSnapshot, ticketFor, withIssuerLock } from './arca/issuer';
import { ArcaError } from './arca/soap';
import { consult, lastAuthorized, notesText, requestCae, type ExistingVoucher } from './arca/wsfe';

const round = (n: number) => Math.round(n * 100) / 100;
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const monthName = (cycle: string) => `${MONTHS[Number(cycle.slice(5, 7)) - 1]} de ${cycle.slice(0, 4)}`;
const monthStart = (day: string) => `${day.slice(0, 7)}-01`;
const monthEnd = (day: string) => {
  const [y, m] = day.split('-').map(Number);
  return `${day.slice(0, 7)}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};
const money = (n: number) => `$${n.toLocaleString('es-AR', { maximumFractionDigits: 2 })}`;

export const platformIssuer = () => ArcaIssuer.findOne({ where: { schoolId: null } });
export const schoolIssuer = (schoolId: number) => ArcaIssuer.findOne({ where: { schoolId } });

// ======================= Motor =======================

const sameVoucher = (found: ExistingVoucher, inv: FiscalInvoice) =>
  found.approved && !!found.cae && Math.abs(found.amount - inv.amount) < 0.005 && (found.docNumber.replace(/^0+/, '') || '0') === (inv.docNumber.replace(/^0+/, '') || '0') &&
  (!found.issueDate || !inv.issueDate || found.issueDate === inv.issueDate);

const markAuthorized = (inv: FiscalInvoice, cae: string, caeDueDate: string | null, message: string | null) =>
  inv.update({ status: 'AUTHORIZED', cae, caeDueDate, message: message ? message.slice(0, 800) : null, authorizedAt: new Date() });

/**
 * Comprobantes "en duda" del emisor (se pidió un número y no se supo la respuesta): se le pregunta a ARCA.
 * Si lo autorizó, se guarda el CAE; si no, se libera el número para que otro comprobante lo pueda usar.
 */
const reconcilePending = async (issuer: ArcaIssuer, url: string, auth: Awaited<ReturnType<typeof ticketFor>>, exceptId: number) => {
  const doubtful = await FiscalInvoice.findAll({ where: { issuerId: issuer.id, environment: issuer.environment, status: { [Op.in]: ['PENDING', 'ERROR'] }, number: { [Op.ne]: null }, id: { [Op.ne]: exceptId } }, order: [['number', 'ASC']] });
  for (const other of doubtful) {
    const found = await consult(url, auth, other.pointOfSale, other.voucherType, other.number!);
    if (found && sameVoucher(found, other)) {
      await markAuthorized(other, found.cae!, found.caeDueDate, 'ARCA ya lo había autorizado: se recuperó el CAE.');
      await afterAuthorized(other);
    } else await other.update({ status: 'ERROR', number: null, message: 'La comunicación con ARCA se cortó y el comprobante no llegó a emitirse. Se puede reintentar.' });
  }
};

/**
 * Pide (o recupera) el CAE de un comprobante. No tira errores por fallas de ARCA: el resultado queda en el
 * comprobante (AUTHORIZED, REJECTED o ERROR, con el mensaje de ARCA tal cual).
 */
export const processInvoice = async (id: number): Promise<FiscalInvoice> => {
  const first = await FiscalInvoice.findByPk(id);
  if (!first) throw notFound();
  return withIssuerLock(first.issuerId, async () => {
    const inv = (await FiscalInvoice.findByPk(id))!;
    if (inv.status === 'AUTHORIZED') return inv;
    const issuer = await ArcaIssuer.findByPk(inv.issuerId);
    const blocker = issuerBlocker(issuer);
    if (!issuer || blocker) {
      await inv.update({ status: inv.number ? 'ERROR' : 'REJECTED', message: blocker ?? 'El emisor ya no existe.' });
      return inv;
    }
    if (inv.environment !== issuer.environment) {
      // El emisor cambió de entorno (homologación → producción): lo pedido en el otro entorno no cuenta.
      await inv.update({ status: 'REJECTED', number: null, message: 'El emisor cambió de entorno: este comprobante de prueba quedó sin efecto.' });
      return inv;
    }
    const url = endpointsFor(issuer).wsfe;
    try {
      const auth = await ticketFor(issuer);
      // ¿Quedó en duda este mismo comprobante en un intento anterior?
      if (inv.number !== null && inv.number !== undefined) {
        const found = await consult(url, auth, inv.pointOfSale, inv.voucherType, inv.number);
        if (found && sameVoucher(found, inv)) {
          await markAuthorized(inv, found.cae!, found.caeDueDate, 'ARCA ya lo había autorizado: se recuperó el CAE.');
          await afterAuthorized(inv);
          return inv;
        }
        await inv.update({ number: null });
      }
      await reconcilePending(issuer, url, auth, inv.id);
      const number = (await lastAuthorized(url, auth, inv.pointOfSale, inv.voucherType)) + 1;
      const issueDate = todayLocal();
      const paymentDue = inv.paymentDue >= issueDate ? inv.paymentDue : issueDate;
      // Se guarda el intento ANTES de llamar: si se corta, se sabe qué número consultar.
      await inv.update({ number, issueDate, paymentDue, status: 'PENDING', requestedAt: new Date(), attempts: inv.attempts + 1, message: null });
      const result = await requestCae(url, auth, {
        pointOfSale: inv.pointOfSale, voucherType: inv.voucherType, number, docType: inv.docType, docNumber: inv.docNumber, issueDate, amount: inv.amount,
        serviceFrom: inv.serviceFrom, serviceTo: inv.serviceTo, paymentDue, receiverIva: inv.receiverIva,
      });
      if (result.approved) {
        await markAuthorized(inv, result.cae!, result.caeDueDate, result.observations.length ? `Observaciones de ARCA: ${notesText(result.observations)}` : null);
        await afterAuthorized(inv);
      } else {
        await inv.update({ status: 'REJECTED', number: null, message: (notesText([...result.errors, ...result.observations]) || 'ARCA rechazó el comprobante sin detallar el motivo.').slice(0, 800) });
        await afterRejected(inv);
      }
    } catch (err) {
      const message = err instanceof ArcaError ? err.message : `Error inesperado: ${(err as Error).message}`;
      if (!(err instanceof ArcaError)) console.error('[arca] comprobante', inv.id, err);
      // Con número guardado puede haber llegado a ARCA: queda en duda y se reconcilia en el próximo intento.
      await inv.update({ status: 'ERROR', message: message.slice(0, 800) });
    }
    return inv;
  });
};

const schoolPayers = async (schoolId: number) => (await UserRole.findAll({ where: { schoolId, role: RoleCode.REPRESENTANTE_LEGAL, active: true }, attributes: ['userId'], raw: true })).map((r) => r.userId as number);
const platformTeam = async () => (await UserRole.findAll({ where: { role: RoleCode.SUPERADMIN, active: true }, attributes: ['userId'], raw: true })).map((r) => r.userId as number);

const afterAuthorized = async (inv: FiscalInvoice) => {
  if (inv.environment !== 'PRODUCCION') return; // un comprobante de homologación no vale: no se le avisa a nadie
  const label = voucherNumber(inv.voucherType, inv.pointOfSale, inv.number!);
  if (inv.kind === 'PLATFORM' && inv.schoolInvoiceId) {
    const account = await SchoolInvoice.findByPk(inv.schoolInvoiceId, { attributes: ['id', 'cycle'] });
    await SchoolInvoice.update({ fiscalNumber: label }, { where: { id: inv.schoolInvoiceId } });
    notify({ schoolId: inv.schoolId, userIds: await schoolPayers(inv.schoolId), title: `Factura de Sentryx${account ? ` de ${monthName(account.cycle)}` : ''}`, message: `Ya está disponible la factura ${label} por ${money(inv.amount)}. La podés ver e imprimir en Facturación.`, type: 'payment', link: '/facturacion', email: 'fallback' });
  }
  if (inv.kind === 'FAMILY' && inv.studentId) {
    const guardians = (await StudentGuardian.findAll({ where: { studentId: inv.studentId, receivesCommunications: true }, attributes: ['userId'], raw: true })).map((g) => g.userId as number);
    notify({ schoolId: inv.schoolId, userIds: [...new Set(guardians)], title: 'Ya está tu factura', message: `Factura ${label} por ${money(inv.amount)}. La encontrás en Pagos.`, type: 'payment', link: '/pagos', email: 'fallback' });
  }
};

const afterRejected = async (inv: FiscalInvoice) => {
  if (inv.kind !== 'PLATFORM') return;
  const school = await School.findByPk(inv.schoolId, { attributes: ['name'] });
  notify({ userIds: await platformTeam(), title: `ARCA rechazó la factura de ${school?.name ?? 'un colegio'}`, message: `${inv.message ?? ''}`.slice(0, 300), type: 'payment', link: '/plataforma/facturacion', email: 'fallback' });
};

// ======================= Vistas =======================

/** Resumen de un comprobante para las listas. */
export const fiscalSummary = (inv: FiscalInvoice) => ({
  id: inv.id,
  kind: inv.kind,
  status: inv.status,
  environment: inv.environment,
  label: voucherLabel(inv.voucherType),
  number: inv.number ? voucherNumber(inv.voucherType, inv.pointOfSale, inv.number) : null,
  amount: inv.amount,
  issueDate: inv.issueDate ?? null,
  cae: inv.cae ?? null,
  caeDueDate: inv.caeDueDate ?? null,
  message: inv.message ?? null,
  receiverName: inv.receiverName,
  receiverDoc: `${DOC_LABEL[inv.docType] ?? inv.docType}${inv.docType === DOC.CONSUMIDOR_FINAL ? '' : ` ${inv.docNumber}`}`,
  studentId: inv.studentId ?? null,
  chargeIds: inv.chargeIds,
  items: inv.items,
  /** ¿Se llegó a pedir un número a ARCA y no se sabe qué pasó? Entonces no se puede descartar. */
  inDoubt: inv.status !== 'AUTHORIZED' && inv.number !== null && inv.number !== undefined,
  createdAt: inv.createdAt,
});

/** Código QR reglamentario del comprobante (RG 4892): lleva a la constatación de ARCA. */
export const qrUrl = (inv: FiscalInvoice) => {
  if (inv.status !== 'AUTHORIZED' || !inv.number || !inv.cae || !inv.issueDate) return null;
  const payload = {
    ver: 1, fecha: inv.issueDate, cuit: Number(inv.issuer.cuit), ptoVta: inv.pointOfSale, tipoCmp: inv.voucherType, nroCmp: inv.number, importe: inv.amount,
    moneda: 'PES', ctz: 1, tipoDocRec: inv.docType, nroDocRec: Number(inv.docNumber) || 0, tipoCodAut: 'E', codAut: Number(inv.cae),
  };
  return `https://www.afip.gob.ar/fe/qr/?p=${Buffer.from(JSON.stringify(payload), 'utf8').toString('base64')}`;
};

/** El comprobante completo, para mostrar e imprimir. */
export const fiscalDocument = async (inv: FiscalInvoice) => {
  const student = inv.studentId ? await Student.findByPk(inv.studentId, { attributes: ['firstName', 'lastName'] }) : null;
  return {
    ...fiscalSummary(inv),
    letter: VOUCHER_LETTER[inv.voucherType] ?? '',
    voucherCode: String(inv.voucherType).padStart(3, '0'),
    pointOfSale: inv.pointOfSale,
    voucherNumber: inv.number ?? null,
    issuer: { ...inv.issuer, cuitLabel: cuitLabel(inv.issuer.cuit), ivaConditionLabel: ISSUER_IVA_LABEL[inv.issuer.ivaCondition] ?? inv.issuer.ivaCondition },
    receiver: {
      name: inv.receiverName,
      docLabel: DOC_LABEL[inv.docType] ?? String(inv.docType),
      docNumber: inv.docType === DOC.CONSUMIDOR_FINAL ? null : inv.docType === DOC.CUIT ? cuitLabel(inv.docNumber) : inv.docNumber,
      ivaLabel: RECEIVER_IVA_LABEL[inv.receiverIva] ?? String(inv.receiverIva),
      address: inv.receiverAddress ?? null,
    },
    serviceFrom: inv.serviceFrom,
    serviceTo: inv.serviceTo,
    paymentDue: inv.paymentDue,
    student: student ? `${student.firstName} ${student.lastName}` : null,
    qrUrl: qrUrl(inv),
  };
};

// ======================= SRV → colegio =======================

const receiverIvaOf = (code: string) => RECEIVER_IVA[code as ReceiverIva] ?? null;

/** ¿Están completos los datos fiscales del colegio? Devuelve qué falta (null = completos). */
export const fiscalDataBlocker = (data: SchoolFiscalData | null | undefined) =>
  !data ? 'Faltan los datos fiscales del colegio (CUIT, razón social y condición frente al IVA).'
  : !validCuit(data.cuit ?? '') ? 'El CUIT del colegio no es válido.'
  : !data.legalName?.trim() ? 'Falta la razón social del colegio.'
  : receiverIvaOf(data.ivaCondition) === null ? 'Falta la condición frente al IVA del colegio.'
  : null;

/** Por qué una cuenta mensual todavía no tiene factura de ARCA (null = se puede emitir). */
export const platformBlocker = (issuer: ArcaIssuer | null, school: Pick<School, 'isDemo' | 'fiscalData'> | null) =>
  !school ? 'El colegio ya no existe.' : school.isDemo ? 'Los colegios de demostración no se facturan.' : issuerBlocker(issuer) ?? fiscalDataBlocker(school.fiscalData);

const platformFields = (invoice: SchoolInvoice, data: SchoolFiscalData) => ({
  docType: DOC.CUIT,
  docNumber: data.cuit,
  receiverName: data.legalName.trim().slice(0, 160),
  receiverAddress: data.address?.trim().slice(0, 200) || null,
  receiverIva: receiverIvaOf(data.ivaCondition)!,
  amount: invoice.amount,
  items: [{ description: `Servicio de plataforma Sentryx · ${monthName(invoice.cycle)} · ${invoice.people} ${invoice.people === 1 ? 'persona' : 'personas'} con acceso`, amount: invoice.amount }] as FiscalItem[],
  serviceFrom: `${invoice.cycle}-01`,
  serviceTo: monthEnd(`${invoice.cycle}-01`),
  paymentDue: invoice.dueDate,
});

/** Emite (o reintenta) la factura de ARCA de una cuenta mensual. Tira conflict si todavía no se puede. */
export const issueSchoolInvoiceFiscal = async (schoolInvoiceId: number, userId: number | null) => {
  const invoice = await SchoolInvoice.findByPk(schoolInvoiceId, { attributes: { exclude: ['lines'] } });
  if (!invoice) throw notFound();
  if (invoice.status === 'CANCELLED') throw conflict('Esa cuenta está anulada: no se factura.');
  const [issuer, school] = await Promise.all([platformIssuer(), School.findByPk(invoice.schoolId, { attributes: ['id', 'name', 'isDemo', 'fiscalData'] })]);
  const blocker = platformBlocker(issuer, school);
  if (blocker || !issuer || !school) throw conflict(blocker ?? 'No se puede facturar.');
  const fields = platformFields(invoice, school.fiscalData!);
  let fiscal = await FiscalInvoice.findOne({ where: { schoolInvoiceId: invoice.id, environment: issuer.environment } });
  if (fiscal?.status === 'AUTHORIZED') return fiscal;
  if (!fiscal) {
    try {
      fiscal = await FiscalInvoice.create({
        issuerId: issuer.id, schoolId: invoice.schoolId, kind: 'PLATFORM', environment: issuer.environment, schoolInvoiceId: invoice.id,
        voucherType: issuer.voucherType, pointOfSale: issuer.pointOfSale, ...fields, issuer: issuerSnapshot(issuer), createdById: userId,
      });
    } catch (err) {
      // Dos procesos a la vez: el que ganó ya lo guardó.
      fiscal = await FiscalInvoice.findOne({ where: { schoolInvoiceId: invoice.id, environment: issuer.environment } });
      if (!fiscal) throw err;
    }
  } else if (fiscal.number === null || fiscal.number === undefined) {
    // Nunca llegó a ARCA (rechazado o sin pedir): se rearma con los datos de hoy, por si se corrigieron.
    await fiscal.update({ ...fields, voucherType: issuer.voucherType, pointOfSale: issuer.pointOfSale, issuer: issuerSnapshot(issuer) });
  }
  return processInvoice(fiscal.id);
};

/** Tarea periódica: factura las cuentas del mes en curso que todavía no tienen comprobante y reintenta las que quedaron en duda. */
export const autoIssuePlatformFiscal = async () => {
  const issuer = await platformIssuer();
  if (issuerBlocker(issuer) || !issuer) return;
  const accounts = await SchoolInvoice.findAll({ where: { cycle: cycleOf(), status: { [Op.in]: ['PENDING', 'PAID'] }, fiscalNumber: null }, attributes: ['id', 'schoolId'] });
  if (!accounts.length) return;
  const schools = new Map((await School.findAll({ where: { id: accounts.map((a) => a.schoolId) }, attributes: ['id', 'isDemo', 'fiscalData'] })).map((s) => [s.id, s]));
  const existing = new Map((await FiscalInvoice.findAll({ where: { schoolInvoiceId: accounts.map((a) => a.id), environment: issuer.environment } })).map((f) => [f.schoolInvoiceId, f]));
  for (const account of accounts) {
    if (platformBlocker(issuer, schools.get(account.schoolId) ?? null)) continue;
    const fiscal = existing.get(account.id);
    // Rechazada: necesita que alguien corrija algo. Con muchos intentos fallidos: se deja para el botón de reintento.
    if (fiscal && (fiscal.status === 'AUTHORIZED' || fiscal.status === 'REJECTED' || fiscal.attempts >= 6)) continue;
    if (fiscal?.status === 'PENDING' && fiscal.requestedAt && Date.now() - fiscal.requestedAt.getTime() < 600_000) continue;
    await issueSchoolInvoiceFiscal(account.id, null).catch((err) => console.error('[arca] cuenta', account.id, (err as Error).message));
  }
};

/** Estado fiscal de varias cuentas mensuales, para las listas (la del colegio y la de la consola). */
export const platformFiscalStates = async (invoices: Array<Pick<SchoolInvoice, 'id' | 'schoolId' | 'status' | 'fiscalNumber'>>) => {
  const issuer = await platformIssuer();
  const out = new Map<number, { fiscal: ReturnType<typeof fiscalSummary> | null; blocker: string | null }>();
  if (!invoices.length) return { issuer, states: out };
  const records = issuer ? await FiscalInvoice.findAll({ where: { schoolInvoiceId: invoices.map((i) => i.id), environment: issuer.environment } }) : [];
  const byAccount = new Map(records.map((f) => [f.schoolInvoiceId, f]));
  const schools = new Map((await School.findAll({ where: { id: [...new Set(invoices.map((i) => i.schoolId))] }, attributes: ['id', 'isDemo', 'fiscalData'] })).map((s) => [s.id, s]));
  for (const inv of invoices) {
    const fiscal = byAccount.get(inv.id);
    out.set(inv.id, { fiscal: fiscal ? fiscalSummary(fiscal) : null, blocker: fiscal?.status === 'AUTHORIZED' ? null : platformBlocker(issuer, schools.get(inv.schoolId) ?? null) });
  }
  return { issuer, states: out };
};

// ======================= Colegio → familias =======================

interface PaidCharge { id: number; studentId: number; concept: string; amount: number; dueDate: string; paidAt: Date; paidVia: string | null; proofId: number | null; firstName: string; lastName: string }
export interface Scope { all: boolean; divisionIds: number[]; academicYearId: number | null }

const scopeSql = (scope: Scope, column: string) =>
  scope.all ? '' : `AND ${column} IN (SELECT e."studentId" FROM "Enrollment" e WHERE e."academicYearId" = :yid AND e.status = 'ACTIVE' AND e."divisionId" IN (:scopeDivs))`;
const scopeParams = (scope: Scope) => ({ yid: scope.academicYearId ?? 0, scopeDivs: scope.divisionIds.length ? scope.divisionIds : [0] });

/** Cobros pagados que todavía no tienen comprobante (en el entorno del emisor), desde la fecha de inicio de la facturación. */
const unbilledCharges = (schoolId: number, issuer: ArcaIssuer, scope: Scope, onlyIds?: number[]) =>
  sequelize.query<PaidCharge>(
    `SELECT c.id, c."studentId", c.concept, c.amount::float AS amount, c."dueDate", c."paidAt", c."paidVia", c."proofId", s."firstName", s."lastName"
       FROM "FeeCharge" c JOIN "Student" s ON s.id = c."studentId"
      WHERE c."schoolId" = :sid AND c.status = 'PAID' AND c."paidAt" IS NOT NULL
        ${issuer.invoiceFrom ? `AND c."paidAt" >= :from` : ''} ${onlyIds ? 'AND c.id IN (:ids)' : ''} ${scopeSql(scope, 'c."studentId"')}
        AND NOT EXISTS (SELECT 1 FROM "FiscalInvoice" f WHERE f."schoolId" = :sid AND f.kind = 'FAMILY' AND f.environment = :env AND f."chargeIds" @> ARRAY[c.id])
      ORDER BY c."paidAt", c.id`,
    { replacements: { sid: schoolId, env: issuer.environment, from: issuer.invoiceFrom ? new Date(`${issuer.invoiceFrom}T00:00:00-03:00`) : null, ids: onlyIds?.length ? onlyIds : [0], ...scopeParams(scope) }, type: QueryTypes.SELECT }
  );

export interface BillingGroup { key: string; studentId: number; student: string; chargeIds: number[]; concepts: string[]; amount: number; paidOn: string }

/** Una factura por alumno y por pago: los cobros que entraron con el mismo comprobante, o el mismo día por el mismo medio. */
export const unbilledGroups = async (schoolId: number, issuer: ArcaIssuer, scope: Scope): Promise<BillingGroup[]> => {
  const groups = new Map<string, BillingGroup>();
  for (const c of await unbilledCharges(schoolId, issuer, scope)) {
    const paidOn = todayLocal(new Date(c.paidAt));
    const key = `${c.studentId}|${c.proofId ? `p${c.proofId}` : `d${paidOn}|${c.paidVia ?? ''}`}`;
    const g = groups.get(key) ?? { key, studentId: c.studentId, student: `${c.lastName}, ${c.firstName}`, chargeIds: [], concepts: [], amount: 0, paidOn };
    g.chargeIds.push(c.id);
    g.concepts.push(c.concept);
    g.amount = round(g.amount + c.amount);
    groups.set(key, g);
  }
  return [...groups.values()];
};

/** A nombre de quién sale: el familiar principal (o el primero activo). Con DNI, identificado; sin DNI, consumidor final. */
const receiverFor = async (studentId: number) => {
  const links = await StudentGuardian.findAll({ where: { studentId }, attributes: ['userId', 'isPrimary', 'id'], order: [['isPrimary', 'DESC'], ['id', 'ASC']], raw: true });
  const user = links.length ? await User.findByPk(links[0].userId as number, { attributes: ['id', 'firstName', 'lastName', 'dni'] }) : null;
  const dni = (user?.dni ?? '').replace(/\D/g, '');
  const identified = dni.length >= 7 && dni.length <= 8;
  return {
    receiverUserId: user?.id ?? null,
    receiverName: user ? `${user.firstName} ${user.lastName}`.trim().slice(0, 160) : 'Consumidor final',
    docType: identified ? DOC.DNI : DOC.CONSUMIDOR_FINAL,
    docNumber: identified ? dni : '0',
    receiverIva: RECEIVER_IVA.CONSUMIDOR_FINAL,
  };
};

/**
 * Arma y emite la factura de cobros pagados de UN alumno. Dentro de una transacción con los cobros bloqueados se
 * verifica que estén pagados y que ninguno tenga ya un comprobante: dos personas a la vez no facturan lo mismo.
 */
export const createFamilyInvoice = async (schoolId: number, userId: number, chargeIds: number[], scope: Scope) => {
  const issuer = await schoolIssuer(schoolId);
  const blocker = issuerBlocker(issuer);
  if (blocker || !issuer) throw conflict(blocker ?? 'No se puede facturar.');
  const ids = [...new Set(chargeIds)];
  const created = await sequelize.transaction(async (transaction) => {
    const locked = await FeeCharge.findAll({ where: { id: ids, schoolId }, lock: transaction.LOCK.UPDATE, transaction });
    if (locked.length !== ids.length) throw notFound('Alguno de esos cobros no existe.');
    if (new Set(locked.map((c) => c.studentId)).size !== 1) throw conflict('Una factura lleva los cobros de un solo alumno.');
    const notPaid = locked.find((c) => c.status !== 'PAID');
    if (notPaid) throw conflict(`"${notPaid.concept}" todavía no está pagado: se facturan los cobros ya pagados.`);
    const charges = (await unbilledCharges(schoolId, issuer, scope, ids)).filter((c) => ids.includes(c.id));
    if (charges.length !== ids.length) {
      const billed = await FiscalInvoice.count({ where: { schoolId, kind: 'FAMILY', environment: issuer.environment, chargeIds: { [Op.overlap]: ids } }, transaction });
      throw conflict(billed ? 'Alguno de esos cobros ya tiene una factura (o una en trámite).' : `Alguno de esos cobros queda fuera de lo que se factura${issuer.invoiceFrom ? ` (pagos desde el ${issuer.invoiceFrom.slice(8, 10)}/${issuer.invoiceFrom.slice(5, 7)}/${issuer.invoiceFrom.slice(0, 4)})` : ''} o de tu alcance.`);
    }
    const again = await FiscalInvoice.count({ where: { schoolId, kind: 'FAMILY', environment: issuer.environment, chargeIds: { [Op.overlap]: ids } }, transaction });
    if (again) throw conflict('Alguno de esos cobros ya tiene una factura (o una en trámite).');
    const student = `${charges[0].firstName} ${charges[0].lastName}`;
    const due = charges.map((c) => c.dueDate).sort();
    return FiscalInvoice.create(
      {
        issuerId: issuer.id, schoolId, kind: 'FAMILY', environment: issuer.environment, studentId: charges[0].studentId, chargeIds: ids,
        voucherType: issuer.voucherType, pointOfSale: issuer.pointOfSale, ...(await receiverFor(charges[0].studentId)),
        amount: round(charges.reduce((t, c) => t + c.amount, 0)),
        items: charges.map((c) => ({ description: `${c.concept} · ${student}`.slice(0, 200), amount: c.amount })),
        serviceFrom: monthStart(due[0]), serviceTo: monthEnd(due[due.length - 1]), paymentDue: todayLocal(),
        issuer: issuerSnapshot(issuer), createdById: userId,
      },
      { transaction }
    );
  });
  return processInvoice(created.id);
};

/** Reintenta un comprobante de familia. Si nunca llegó a ARCA, se rearma el receptor con los datos de hoy (por si se corrigió el DNI). */
export const retryFamilyInvoice = async (inv: FiscalInvoice) => {
  if (inv.status === 'AUTHORIZED') return inv;
  if ((inv.number === null || inv.number === undefined) && inv.studentId) {
    const issuer = await ArcaIssuer.findByPk(inv.issuerId);
    await inv.update({ ...(await receiverFor(inv.studentId)), ...(issuer ? { voucherType: issuer.voucherType, pointOfSale: issuer.pointOfSale, issuer: issuerSnapshot(issuer) } : {}) });
  }
  return processInvoice(inv.id);
};
