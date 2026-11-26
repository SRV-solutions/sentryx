/**
 * Emails que no pertenecen a nadie: los dominios reservados para ejemplos y pruebas (RFC 2606 y 6761) y los
 * que usa Sentryx para las cuentas de demostración. Nunca se les envía correo (config/mailer.ts) y sirven para
 * reconocer una cuenta de relleno, como la Representante Legal de un colegio demo.
 */
const RESERVED = /(^|\.)example\.(com|org|net)$|\.(example|test|invalid|local|localhost|sentryx)$/;

export const isUndeliverableEmail = (email?: string | null) => {
  if (!email) return true;
  const domain = email.trim().toLowerCase().split('@')[1];
  return !domain || RESERVED.test(domain);
};

/** Dominio de las cuentas de un colegio demo creado desde la consola: d<id>.example.com */
export const demoDomain = (schoolId: number) => `d${schoolId}.example.com`;
