/**
 * Códigos de ARCA que usa Sentryx, en un solo lugar. Los marcados "a verificar" se confirman en homologación
 * antes de pasar un emisor a producción.
 */
export const ENVIRONMENTS = ['HOMOLOGACION', 'PRODUCCION'] as const;
export type ArcaEnvironment = (typeof ENVIRONMENTS)[number];

export const ENDPOINTS: Record<ArcaEnvironment, { wsaa: string; wsfe: string }> = {
  HOMOLOGACION: { wsaa: 'https://wsaahomo.afip.gov.ar/ws/services/LoginCms', wsfe: 'https://wswhomo.afip.gov.ar/wsfev1/service.asmx' },
  PRODUCCION: { wsaa: 'https://wsaa.afip.gov.ar/ws/services/LoginCms', wsfe: 'https://servicios1.afip.gov.ar/wsfev1/service.asmx' },
};

/** Tipos de comprobante admitidos. B se emite solo como "todo exento" (ImpOpEx = total). */
export const VOUCHER_TYPES = { C: 11, B: 6 } as const;
export type VoucherType = (typeof VOUCHER_TYPES)[keyof typeof VOUCHER_TYPES];
export const VOUCHER_LETTER: Record<number, string> = { 11: 'C', 6: 'B' };
export const voucherLabel = (type: number) => `Factura ${VOUCHER_LETTER[type] ?? type}`;

/** Concepto 2 = servicios (lleva período del servicio y vencimiento del pago). */
export const CONCEPT_SERVICES = 2;

export const DOC = { CUIT: 80, DNI: 96, CONSUMIDOR_FINAL: 99 } as const;
export const DOC_LABEL: Record<number, string> = { 80: 'CUIT', 96: 'DNI', 99: 'Consumidor final' };

/** Condición frente al IVA del RECEPTOR (campo CondicionIVAReceptorId, RG 5616). A verificar en homologación. */
export const RECEIVER_IVA = { RESPONSABLE_INSCRIPTO: 1, EXENTO: 4, CONSUMIDOR_FINAL: 5, MONOTRIBUTO: 6 } as const;
export type ReceiverIva = keyof typeof RECEIVER_IVA;
export const RECEIVER_IVA_LABEL: Record<number, string> = { 1: 'IVA Responsable Inscripto', 4: 'IVA Sujeto Exento', 5: 'Consumidor Final', 6: 'Responsable Monotributo' };

/** Condición frente al IVA del EMISOR: solo se imprime en el comprobante. */
export const ISSUER_IVA = ['MONOTRIBUTO', 'EXENTO', 'RESPONSABLE_INSCRIPTO'] as const;
export type IssuerIva = (typeof ISSUER_IVA)[number];
export const ISSUER_IVA_LABEL: Record<IssuerIva, string> = { MONOTRIBUTO: 'Responsable Monotributo', EXENTO: 'IVA Sujeto Exento', RESPONSABLE_INSCRIPTO: 'IVA Responsable Inscripto' };

/** Código de error de WSFE cuando se consulta un comprobante que no existe. A verificar en homologación. */
export const ERR_VOUCHER_NOT_FOUND = '602';

/** Dígito verificador del CUIT. */
export const validCuit = (cuit: string) => {
  if (!/^\d{11}$/.test(cuit)) return false;
  const weights = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const sum = weights.reduce((t, w, i) => t + w * Number(cuit[i]), 0);
  const check = 11 - (sum % 11);
  return (check === 11 ? 0 : check === 10 ? 9 : check) === Number(cuit[10]);
};
export const cuitLabel = (c: string) => (c.length === 11 ? `${c.slice(0, 2)}-${c.slice(2, 10)}-${c.slice(10)}` : c);
/** 'C 00001-00000012' */
export const voucherNumber = (type: number, pointOfSale: number, number: number) => `${VOUCHER_LETTER[type] ?? type} ${String(pointOfSale).padStart(5, '0')}-${String(number).padStart(8, '0')}`;
