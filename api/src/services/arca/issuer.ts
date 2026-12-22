/**
 * Emisores de ARCA (models/school/fiscal.ts → ArcaIssuer): validar y guardar el certificado, conseguir el ticket de
 * acceso (se guarda cifrado hasta que vence) y probar la conexión. La clave privada nunca sale de acá.
 */
import crypto from 'node:crypto';
import { ArcaIssuer, sequelize } from '../../models';
import { env } from '../../config/env';
import { badRequest } from '../../lib/http';
import { ENDPOINTS, ISSUER_IVA_LABEL, voucherLabel } from './catalog';
import { open, seal, secretConfigured } from './secret';
import { ArcaError } from './soap';
import { loginCms } from './wsaa';
import { dummy, lastAuthorized, type Auth } from './wsfe';
import type { IssuerSnapshot } from '../../models/school/fiscal';

/** Direcciones de ARCA del emisor. Las pruebas automáticas las reemplazan (nunca en producción). */
export const endpointsFor = (issuer: Pick<ArcaIssuer, 'environment'>) => {
  const real = ENDPOINTS[issuer.environment];
  if (env.isProd) return real;
  return { wsaa: env.ARCA_WSAA_URL_OVERRIDE ?? real.wsaa, wsfe: env.ARCA_WSFE_URL_OVERRIDE ?? real.wsfe };
};

/** Lee el certificado y verifica que la clave sea la suya. Tira un error claro si algo no cierra. */
export const inspectCertificate = (certPem: string, keyPem: string) => {
  let cert: crypto.X509Certificate;
  try {
    cert = new crypto.X509Certificate(certPem);
  } catch {
    throw badRequest('El certificado no se pudo leer. Tiene que ser el archivo .crt (o .pem) que se descarga de ARCA.');
  }
  let key: crypto.KeyObject;
  try {
    key = crypto.createPrivateKey(keyPem);
  } catch {
    throw badRequest('La clave privada no se pudo leer. Tiene que ser el archivo .key con el que se generó el pedido de certificado, sin contraseña.');
  }
  if (!cert.checkPrivateKey(key)) throw badRequest('La clave privada no corresponde a ese certificado: revisá que sean los dos archivos del mismo pedido.');
  const notAfter = new Date(cert.validTo);
  if (notAfter.getTime() < Date.now()) throw badRequest(`Ese certificado venció el ${notAfter.toISOString().slice(0, 10)}. Hay que generar uno nuevo en ARCA.`);
  const cuit = /CUIT\s*(\d{11})/i.exec(cert.subject)?.[1] ?? null;
  return { fingerprint: cert.fingerprint256, subject: cert.subject.replace(/\n/g, ', ').slice(0, 300), notAfter, cuit };
};

export const issuerReady = (issuer: ArcaIssuer | null): issuer is ArcaIssuer => !!issuer && issuer.enabled && !!issuer.certPem && !!issuer.keySealed && secretConfigured();

/** Por qué no se puede emitir con este emisor (null = se puede). */
export const issuerBlocker = (issuer: ArcaIssuer | null) =>
  !issuer ? 'Todavía no se cargaron los datos de facturación de ARCA.'
  : !issuer.certPem || !issuer.keySealed ? 'Falta cargar el certificado de ARCA.'
  : !secretConfigured() ? 'Falta configurar ARCA_SECRET en el servidor.'
  : !issuer.enabled ? 'La facturación por ARCA está apagada.'
  : null;

export const issuerSnapshot = (issuer: ArcaIssuer): IssuerSnapshot => ({
  cuit: issuer.cuit,
  legalName: issuer.legalName,
  address: issuer.address,
  ivaCondition: issuer.ivaCondition,
  grossIncome: issuer.grossIncome ?? null,
  activityStart: issuer.activityStart ?? null,
});

/** Lo que se muestra del emisor: nunca el certificado ni la clave, solo si están, la huella y el vencimiento. */
export const issuerView = (issuer: ArcaIssuer) => ({
  id: issuer.id,
  schoolId: issuer.schoolId,
  cuit: issuer.cuit,
  legalName: issuer.legalName,
  address: issuer.address,
  ivaCondition: issuer.ivaCondition,
  ivaConditionLabel: ISSUER_IVA_LABEL[issuer.ivaCondition] ?? issuer.ivaCondition,
  grossIncome: issuer.grossIncome ?? null,
  activityStart: issuer.activityStart ?? null,
  pointOfSale: issuer.pointOfSale,
  voucherType: issuer.voucherType,
  voucherLabel: voucherLabel(issuer.voucherType),
  environment: issuer.environment,
  enabled: issuer.enabled,
  invoiceFrom: issuer.invoiceFrom ?? null,
  certificate: issuer.certPem ? { loadedAt: issuer.certLoadedAt, fingerprint: issuer.certFingerprint, subject: issuer.certSubject, notAfter: issuer.certNotAfter } : null,
  blocker: issuerBlocker(issuer),
  lastTest: issuer.lastTestAt ? { at: issuer.lastTestAt, ok: !!issuer.lastTestOk, message: issuer.lastTestMessage } : null,
});

/**
 * Una operación por emisor a la vez, también entre procesos: numerar comprobantes y pedir el ticket no admiten
 * carreras. Se usa un candado de Postgres atado a una transacción que solo existe para sostenerlo.
 */
export const withIssuerLock = <T>(issuerId: number, fn: () => Promise<T>): Promise<T> =>
  sequelize.transaction(async (transaction) => {
    await sequelize.query('SELECT pg_advisory_xact_lock(72310, :id)', { replacements: { id: issuerId }, transaction });
    return fn();
  });

/** Ticket de acceso vigente del emisor (lo pide a WSAA solo si no hay uno guardado que sirva). Llamar con el candado tomado. */
export const ticketFor = async (issuer: ArcaIssuer): Promise<Auth> => {
  if (!issuer.certPem || !issuer.keySealed) throw new ArcaError('Falta cargar el certificado de ARCA.', 'CONFIG');
  if (issuer.ticketSealed && issuer.ticketExpiresAt && issuer.ticketExpiresAt.getTime() > Date.now() + 120_000) {
    try {
      const saved = JSON.parse(open(issuer.ticketSealed)) as { token: string; sign: string };
      return { ...saved, cuit: issuer.cuit };
    } catch {
      /* ticket ilegible (cambió el secreto): se pide otro */
    }
  }
  const ticket = await loginCms(endpointsFor(issuer).wsaa, issuer.certPem, open(issuer.keySealed));
  await issuer.update({ ticketSealed: seal(JSON.stringify({ token: ticket.token, sign: ticket.sign })), ticketExpiresAt: ticket.expiresAt });
  return { token: ticket.token, sign: ticket.sign, cuit: issuer.cuit };
};

export interface TestStep { step: string; ok: boolean; detail: string }

/** Prueba de punta a punta sin emitir nada: servidores de ARCA, ingreso con el certificado y último comprobante. */
export const testConnection = async (issuer: ArcaIssuer): Promise<{ ok: boolean; steps: TestStep[] }> => {
  const steps: TestStep[] = [];
  const attempt = async (step: string, run: () => Promise<string>) => {
    try {
      steps.push({ step, ok: true, detail: await run() });
      return true;
    } catch (err) {
      steps.push({ step, ok: false, detail: (err as Error).message });
      return false;
    }
  };
  const urls = endpointsFor(issuer);
  await withIssuerLock(issuer.id, async () => {
    const up = await attempt('Servidores de ARCA', async () => {
      const s = await dummy(urls.wsfe);
      if (s.app !== 'OK' || s.db !== 'OK' || s.auth !== 'OK') throw new Error(`ARCA informa: aplicación ${s.app}, base ${s.db}, autenticación ${s.auth}.`);
      return 'Responden bien.';
    });
    if (!up) return;
    let auth: Auth | null = null;
    const logged = await attempt('Ingreso con el certificado', async () => {
      auth = await ticketFor(issuer);
      return `Ticket de acceso vigente hasta ${issuer.ticketExpiresAt?.toISOString().slice(0, 16).replace('T', ' ')} UTC.`;
    });
    if (!logged || !auth) return;
    await attempt('Punto de venta y tipo de comprobante', async () => {
      const last = await lastAuthorized(urls.wsfe, auth!, issuer.pointOfSale, issuer.voucherType);
      return `Último comprobante autorizado: ${last}${last === 0 ? ' (todavía no se emitió ninguno)' : ''}.`;
    });
  });
  const ok = steps.length === 3 && steps.every((s) => s.ok);
  const failed = steps.find((s) => !s.ok);
  await issuer.update({ lastTestAt: new Date(), lastTestOk: ok, lastTestMessage: (failed ? `${failed.step}: ${failed.detail}` : 'Conexión correcta.').slice(0, 600) });
  return { ok, steps };
};
