/**
 * WSFEv1: factura electrónica de ARCA. Solo lo que usa Sentryx: estado del servicio, último comprobante autorizado,
 * pedir el CAE de un comprobante y consultar uno ya emitido.
 */
import { CONCEPT_SERVICES, ERR_VOUCHER_NOT_FOUND, VOUCHER_TYPES } from './catalog';
import { ArcaError, blocks, soapPost, text, throwIfFault, xmlEscape } from './soap';

const NS = 'http://ar.gov.afip.dif.FEV1/';
export interface Auth { token: string; sign: string; cuit: string }
export interface Note { code: string; message: string }

const call = async (url: string, method: string, inner: string) => {
  const envelope =
    `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ar="${NS}">` +
    `<soap:Header/><soap:Body><ar:${method}>${inner}</ar:${method}></soap:Body></soap:Envelope>`;
  const xml = await soapPost(url, `${NS}${method}`, envelope);
  throwIfFault(xml);
  const [result] = blocks(xml, `${method}Result`);
  if (result === undefined) throw new ArcaError(`ARCA devolvió una respuesta inesperada a ${method}.`);
  return result;
};

const auth = (a: Auth) => `<ar:Auth><ar:Token>${xmlEscape(a.token)}</ar:Token><ar:Sign>${xmlEscape(a.sign)}</ar:Sign><ar:Cuit>${a.cuit}</ar:Cuit></ar:Auth>`;
const notes = (xml: string, wrapper: string, item: string): Note[] =>
  blocks(xml, wrapper).flatMap((w) => blocks(w, item)).map((b) => ({ code: text(b, 'Code') ?? '', message: text(b, 'Msg') ?? '' }));
export const errorsOf = (xml: string) => notes(xml, 'Errors', 'Err');
export const observationsOf = (xml: string) => notes(xml, 'Observaciones', 'Obs');
export const notesText = (list: Note[]) => list.map((n) => `${n.code}: ${n.message}`).join(' · ');

/** FEDummy: ¿están arriba los servidores de ARCA? No necesita certificado. */
export const dummy = async (url: string) => {
  const r = await call(url, 'FEDummy', '');
  return { app: text(r, 'AppServer'), db: text(r, 'DbServer'), auth: text(r, 'AuthServer') };
};

/** Número del último comprobante autorizado para ese punto de venta y tipo (0 si todavía no hay ninguno). */
export const lastAuthorized = async (url: string, a: Auth, pointOfSale: number, voucherType: number) => {
  const r = await call(url, 'FECompUltimoAutorizado', `${auth(a)}<ar:PtoVta>${pointOfSale}</ar:PtoVta><ar:CbteTipo>${voucherType}</ar:CbteTipo>`);
  const errors = errorsOf(r);
  const number = text(r, 'CbteNro');
  if (errors.length || number === null) throw new ArcaError(notesText(errors) || 'ARCA no informó el último comprobante.', 'REJECTED', errors[0]?.code);
  return Number(number);
};

export interface VoucherRequest {
  pointOfSale: number;
  voucherType: number;
  number: number;
  docType: number;
  docNumber: string;
  /** 'AAAA-MM-DD' */
  issueDate: string;
  amount: number;
  serviceFrom: string;
  serviceTo: string;
  paymentDue: string;
  receiverIva: number;
}
export interface VoucherResult { approved: boolean; cae: string | null; caeDueDate: string | null; errors: Note[]; observations: Note[] }

const ymd = (iso: string) => iso.replace(/-/g, '');
const isoDay = (v: string | null) => (v && /^\d{8}$/.test(v) ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6)}` : null);
const money = (n: number) => n.toFixed(2);

/** Importes según el tipo: Factura C lleva todo como neto; Factura B se emite entera como operación exenta. */
export const amountsFor = (voucherType: number, amount: number) =>
  voucherType === VOUCHER_TYPES.B ? { total: amount, net: 0, exempt: amount } : { total: amount, net: amount, exempt: 0 };

export const buildVoucherXml = (v: VoucherRequest) => {
  const a = amountsFor(v.voucherType, v.amount);
  return (
    `<ar:FeCAEReq><ar:FeCabReq><ar:CantReg>1</ar:CantReg><ar:PtoVta>${v.pointOfSale}</ar:PtoVta><ar:CbteTipo>${v.voucherType}</ar:CbteTipo></ar:FeCabReq>` +
    `<ar:FeDetReq><ar:FECAEDetRequest>` +
    `<ar:Concepto>${CONCEPT_SERVICES}</ar:Concepto><ar:DocTipo>${v.docType}</ar:DocTipo><ar:DocNro>${xmlEscape(v.docNumber)}</ar:DocNro>` +
    `<ar:CbteDesde>${v.number}</ar:CbteDesde><ar:CbteHasta>${v.number}</ar:CbteHasta><ar:CbteFch>${ymd(v.issueDate)}</ar:CbteFch>` +
    `<ar:ImpTotal>${money(a.total)}</ar:ImpTotal><ar:ImpTotConc>0.00</ar:ImpTotConc><ar:ImpNeto>${money(a.net)}</ar:ImpNeto><ar:ImpOpEx>${money(a.exempt)}</ar:ImpOpEx>` +
    `<ar:ImpTrib>0.00</ar:ImpTrib><ar:ImpIVA>0.00</ar:ImpIVA>` +
    `<ar:FchServDesde>${ymd(v.serviceFrom)}</ar:FchServDesde><ar:FchServHasta>${ymd(v.serviceTo)}</ar:FchServHasta><ar:FchVtoPago>${ymd(v.paymentDue)}</ar:FchVtoPago>` +
    `<ar:MonId>PES</ar:MonId><ar:MonCotiz>1</ar:MonCotiz>` +
    `<ar:CondicionIVAReceptorId>${v.receiverIva}</ar:CondicionIVAReceptorId>` +
    `</ar:FECAEDetRequest></ar:FeDetReq></ar:FeCAEReq>`
  );
};

export const parseVoucherResult = (r: string): VoucherResult => {
  const [detail = ''] = blocks(r, 'FECAEDetResponse');
  const result = text(detail, 'Resultado') ?? text(r, 'Resultado');
  const cae = text(detail, 'CAE');
  return { approved: result === 'A' && !!cae, cae: cae || null, caeDueDate: isoDay(text(detail, 'CAEFchVto')), errors: errorsOf(r), observations: observationsOf(detail) };
};

/** FECAESolicitar: pide el CAE de un comprobante. */
export const requestCae = async (url: string, a: Auth, v: VoucherRequest) => parseVoucherResult(await call(url, 'FECAESolicitar', `${auth(a)}${buildVoucherXml(v)}`));

export interface ExistingVoucher { docNumber: string; amount: number; issueDate: string | null; cae: string | null; caeDueDate: string | null; approved: boolean }

/** FECompConsultar: el comprobante con ese número, o null si ARCA no lo tiene. */
export const consult = async (url: string, a: Auth, pointOfSale: number, voucherType: number, number: number): Promise<ExistingVoucher | null> => {
  const r = await call(url, 'FECompConsultar', `${auth(a)}<ar:FeCompConsReq><ar:CbteTipo>${voucherType}</ar:CbteTipo><ar:CbteNro>${number}</ar:CbteNro><ar:PtoVta>${pointOfSale}</ar:PtoVta></ar:FeCompConsReq>`);
  const [found] = blocks(r, 'ResultGet');
  const errors = errorsOf(r);
  if (found === undefined || !text(found, 'CodAutorizacion')) {
    if (!errors.length || errors.some((e) => e.code === ERR_VOUCHER_NOT_FOUND)) return null;
    throw new ArcaError(notesText(errors), 'REJECTED', errors[0].code);
  }
  return {
    docNumber: text(found, 'DocNro') ?? '',
    amount: Number(text(found, 'ImpTotal') ?? 0),
    issueDate: isoDay(text(found, 'CbteFch')),
    cae: text(found, 'CodAutorizacion'),
    caeDueDate: isoDay(text(found, 'FchVto')),
    approved: text(found, 'Resultado') === 'A',
  };
};
