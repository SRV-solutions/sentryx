/**
 * Firma CMS (PKCS#7 SignedData, DER) del pedido de acceso a ARCA (WSAA), sin dependencias: el DER se arma a mano y la
 * firma RSA/SHA-256 la hace node:crypto. Equivale a `openssl cms -sign -nodetach -outform DER`.
 * Lleva los atributos firmados de rigor: contentType, signingTime y messageDigest.
 */
import crypto from 'node:crypto';

const derLength = (n: number) => {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  for (let x = n; x > 0; x = Math.floor(x / 256)) bytes.unshift(x % 256);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
};
const tlv = (tag: number, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), derLength(body.length), body]);
};
const SEQ = 0x30;
const SET = 0x31;

/** '1.2.840.113549.1.7.2' → OBJECT IDENTIFIER en DER. */
const oid = (dotted: string) => {
  const arcs = dotted.split('.').map(Number);
  const body: number[] = [arcs[0] * 40 + arcs[1]];
  for (const arc of arcs.slice(2)) {
    const chunk = [arc & 0x7f];
    for (let x = Math.floor(arc / 128); x > 0; x = Math.floor(x / 128)) chunk.unshift((x & 0x7f) | 0x80);
    body.push(...chunk);
  }
  return tlv(0x06, Buffer.from(body));
};

const OID = {
  data: oid('1.2.840.113549.1.7.1'),
  signedData: oid('1.2.840.113549.1.7.2'),
  contentType: oid('1.2.840.113549.1.9.3'),
  messageDigest: oid('1.2.840.113549.1.9.4'),
  signingTime: oid('1.2.840.113549.1.9.5'),
  sha256: oid('2.16.840.1.101.3.4.2.1'),
  rsaEncryption: oid('1.2.840.113549.1.1.1'),
};
const NULL = Buffer.from([0x05, 0x00]);
const algorithm = (id: Buffer) => tlv(SEQ, id, NULL);

interface Element { tag: number; offset: number; start: number; end: number }
/** Lee un elemento DER (etiqueta de un byte) en `offset`: dónde empieza su contenido y dónde termina. */
const read = (buf: Buffer, offset: number): Element => {
  const tag = buf[offset];
  let length = buf[offset + 1];
  let start = offset + 2;
  if (length & 0x80) {
    const n = length & 0x7f;
    if (n === 0 || n > 4) throw new Error('DER: largo no soportado');
    length = 0;
    for (let i = 0; i < n; i++) length = length * 256 + buf[start + i];
    start += n;
  }
  if (start + length > buf.length) throw new Error('DER: elemento truncado');
  return { tag, offset, start, end: start + length };
};

/** Del certificado X.509 saca, tal cual están codificados, el emisor (Name) y el número de serie (INTEGER). */
export const issuerAndSerial = (certDer: Buffer) => {
  const certificate = read(certDer, 0);
  const tbs = read(certDer, certificate.start);
  let el = read(certDer, tbs.start);
  if (el.tag === 0xa0) el = read(certDer, el.end); // [0] versión (opcional)
  const serial = el;
  const signature = read(certDer, serial.end);
  const issuer = read(certDer, signature.end);
  if (serial.tag !== 0x02 || issuer.tag !== SEQ) throw new Error('El certificado no tiene el formato X.509 esperado.');
  return { issuer: certDer.subarray(issuer.offset, issuer.end), serial: certDer.subarray(serial.offset, serial.end) };
};

const utcTime = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, '0');
  const text = `${p(d.getUTCFullYear() % 100)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
  return tlv(0x17, Buffer.from(text, 'ascii'));
};

/** Firma `content` con el certificado y la clave del emisor. Devuelve el CMS en DER (para WSAA va en base64). */
export const signCms = (content: Buffer, certPem: string, keyPem: string, at = new Date()): Buffer => {
  const certDer = new crypto.X509Certificate(certPem).raw;
  const { issuer, serial } = issuerAndSerial(certDer);
  const digest = crypto.createHash('sha256').update(content).digest();
  const attribute = (type: Buffer, value: Buffer) => tlv(SEQ, type, tlv(SET, value));
  // DER exige el SET OF ordenado por su codificación.
  const attributes = [attribute(OID.contentType, OID.data), attribute(OID.signingTime, utcTime(at)), attribute(OID.messageDigest, tlv(0x04, digest))].sort(Buffer.compare);
  // Se firma el SET (0x31); dentro del SignerInfo va con la etiqueta implícita [0] (0xA0).
  const signature = crypto.sign('sha256', tlv(SET, ...attributes), crypto.createPrivateKey(keyPem));
  const signerInfo = tlv(
    SEQ,
    tlv(0x02, Buffer.from([1])),
    tlv(SEQ, issuer, serial),
    algorithm(OID.sha256),
    tlv(0xa0, ...attributes),
    algorithm(OID.rsaEncryption),
    tlv(0x04, signature)
  );
  const signedData = tlv(
    SEQ,
    tlv(0x02, Buffer.from([1])),
    tlv(SET, algorithm(OID.sha256)),
    tlv(SEQ, OID.data, tlv(0xa0, tlv(0x04, content))),
    tlv(0xa0, certDer),
    tlv(SET, signerInfo)
  );
  return tlv(SEQ, OID.signedData, tlv(0xa0, signedData));
};
