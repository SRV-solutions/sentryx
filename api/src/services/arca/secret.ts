/**
 * Cifrado de lo sensible de ARCA (clave privada del certificado y ticket de acceso) antes de guardarlo en la base:
 * AES-256-GCM con una clave derivada de ARCA_SECRET. Sin ese secreto no se cargan certificados.
 */
import crypto from 'node:crypto';
import { env } from '../../config/env';
import { badRequest } from '../../lib/http';

export const secretConfigured = () => (env.ARCA_SECRET ?? '').length >= 32;

const key = () => {
  if (!secretConfigured()) throw badRequest('Falta configurar ARCA_SECRET en el servidor (un secreto de al menos 32 caracteres). Sin eso no se pueden guardar certificados.');
  return crypto.createHash('sha256').update(`sentryx-arca:${env.ARCA_SECRET}`).digest();
};

export const seal = (plain: string) => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return `v1:${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${body.toString('base64')}`;
};

export const open = (sealed: string) => {
  const [version, iv, tag, body] = sealed.split(':');
  if (version !== 'v1' || !iv || !tag || !body) throw new Error('Dato cifrado con un formato desconocido.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  try {
    return Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    throw new Error('No se pudo descifrar: ARCA_SECRET cambió desde que se cargó el certificado. Hay que volver a cargarlo.');
  }
};
