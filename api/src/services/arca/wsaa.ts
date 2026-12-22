/**
 * WSAA: el servicio de autenticación de ARCA. Se firma un pedido de acceso (TRA) con el certificado del emisor y
 * ARCA devuelve un ticket (token + sign) que dura unas 12 horas y sirve para llamar a la factura electrónica (wsfe).
 */
import { signCms } from './cms';
import { ArcaError, soapPost, text, throwIfFault, xmlEscape, xmlUnescape } from './soap';

export interface Ticket { token: string; sign: string; expiresAt: Date }

/** Fecha con el huso de Argentina, como la espera WSAA: 2026-12-21T10:00:00-03:00 */
const stamp = (d: Date) => `${new Date(d.getTime() - 3 * 3600_000).toISOString().slice(0, 19)}-03:00`;

/** Pedido de acceso: válido desde hace 10 minutos (por relojes desfasados) y por 10 minutos más. */
export const buildTra = (service: string, now = new Date()) =>
  `<?xml version="1.0" encoding="UTF-8"?><loginTicketRequest version="1.0"><header><uniqueId>${Math.floor(now.getTime() / 1000)}</uniqueId>` +
  `<generationTime>${stamp(new Date(now.getTime() - 600_000))}</generationTime><expirationTime>${stamp(new Date(now.getTime() + 600_000))}</expirationTime></header>` +
  `<service>${xmlEscape(service)}</service></loginTicketRequest>`;

export const parseLoginResponse = (xml: string): Ticket => {
  throwIfFault(xml);
  const inner = text(xml, 'loginCmsReturn');
  if (!inner) throw new ArcaError('WSAA devolvió una respuesta que no se pudo leer.');
  // El ticket viene como XML escapado adentro de loginCmsReturn (text() ya lo desescapó una vez).
  const ticket = inner.includes('<token>') ? inner : xmlUnescape(inner);
  const token = text(ticket, 'token');
  const sign = text(ticket, 'sign');
  const expiration = text(ticket, 'expirationTime');
  if (!token || !sign || !expiration) throw new ArcaError('WSAA no devolvió el ticket de acceso.');
  return { token, sign, expiresAt: new Date(expiration) };
};

/** Pide un ticket nuevo. ARCA rechaza el pedido si ya hay uno vigente para ese certificado y servicio: por eso se guarda. */
export const loginCms = async (url: string, certPem: string, keyPem: string, service = 'wsfe'): Promise<Ticket> => {
  const cms = signCms(Buffer.from(buildTra(service), 'utf8'), certPem, keyPem).toString('base64');
  const envelope =
    `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:wsaa="http://wsaa.view.sua.dvadac.desein.afip.gov">` +
    `<soapenv:Header/><soapenv:Body><wsaa:loginCms><wsaa:in0>${cms}</wsaa:in0></wsaa:loginCms></soapenv:Body></soapenv:Envelope>`;
  return parseLoginResponse(await soapPost(url, '', envelope));
};
