/**
 * Llamadas SOAP a ARCA sin librerías: el pedido se arma como texto y de la respuesta se extraen las etiquetas que
 * hacen falta. Va por node:http(s) (no fetch) para poder fijar tiempo máximo y, si hiciera falta, los cifrados TLS.
 */
import http from 'node:http';
import https from 'node:https';
import { env } from '../../config/env';

export class ArcaError extends Error {
  constructor(message: string, readonly kind: 'NETWORK' | 'FAULT' | 'REJECTED' | 'CONFIG' = 'FAULT', readonly code?: string) {
    super(message);
  }
}

export const xmlEscape = (v: string | number) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const xmlUnescape = (v: string) =>
  v.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');

const pattern = (name: string) => new RegExp(`<(?:[\\w.-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w.-]+:)?${name}>`, 'g');
/** Contenido (sin desescapar) de todas las etiquetas con ese nombre, con cualquier prefijo. */
export const blocks = (xml: string, name: string) => [...xml.matchAll(pattern(name))].map((m) => m[1]);
/** Texto de la primera etiqueta con ese nombre, o null. */
export const text = (xml: string, name: string) => {
  const [first] = blocks(xml, name);
  return first === undefined ? null : xmlUnescape(first.trim());
};

/** POST SOAP 1.1. Devuelve el cuerpo aunque el estado sea 500 (así viajan los SOAP Fault). Errores de red: ArcaError NETWORK. */
export const soapPost = (url: string, action: string, envelope: string, timeoutMs = 30_000) =>
  new Promise<string>((resolve, reject) => {
    const target = new URL(url);
    const body = Buffer.from(envelope, 'utf8');
    const lib = target.protocol === 'http:' ? http : https;
    const req = lib.request(
      target,
      {
        method: 'POST',
        headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: `"${action}"`, 'Content-Length': body.length },
        timeout: timeoutMs,
        // Los servidores de ARCA históricamente usaron parámetros TLS viejos: si Node los rechaza, se ajusta con ARCA_TLS_CIPHERS.
        ...(target.protocol === 'https:' && env.ARCA_TLS_CIPHERS ? { ciphers: env.ARCA_TLS_CIPHERS } : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const payload = Buffer.concat(chunks).toString('utf8');
          if (!payload.trim()) return reject(new ArcaError(`ARCA respondió vacío (HTTP ${res.statusCode}).`, 'NETWORK'));
          resolve(payload);
        });
        res.on('error', (err) => reject(new ArcaError(`Se cortó la respuesta de ARCA: ${err.message}`, 'NETWORK')));
      }
    );
    req.on('timeout', () => req.destroy(new Error('tiempo de espera agotado')));
    req.on('error', (err) => reject(new ArcaError(`No se pudo conectar con ARCA: ${err.message}`, 'NETWORK')));
    req.end(body);
  });

/** Si la respuesta es un SOAP Fault, lo tira como error con el texto tal cual lo devuelve ARCA. */
export const throwIfFault = (xml: string) => {
  const fault = text(xml, 'faultstring');
  if (fault !== null) throw new ArcaError(fault, 'FAULT', text(xml, 'faultcode') ?? undefined);
};
