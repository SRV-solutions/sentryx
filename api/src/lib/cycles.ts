import { env } from '../config/env';

/** Ciclos de facturación: meses calendario ('YYYY-MM') en la zona horaria de BILLING_TZ_OFFSET. */
const offsetMinutes = () => {
  const [, sign, h, m] = /^([+-])(\d{2}):(\d{2})$/.exec(env.BILLING_TZ_OFFSET)!;
  return (sign === '-' ? -1 : 1) * (Number(h) * 60 + Number(m));
};

export const cycleOf = (d = new Date()) => {
  const local = new Date(d.getTime() + offsetMinutes() * 60_000);
  return `${local.getUTCFullYear()}-${String(local.getUTCMonth() + 1).padStart(2, '0')}`;
};

/** Límites del ciclo en hora local del colegio: [inicio, fin). */
export const cycleBounds = (cycle: string) => {
  const [y, mo] = cycle.split('-').map(Number);
  const start = new Date(`${cycle}-01T00:00:00${env.BILLING_TZ_OFFSET}`);
  const next = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
  const end = new Date(`${next}-01T00:00:00${env.BILLING_TZ_OFFSET}`);
  return { start, end };
};

/** Fecha de hoy ('YYYY-MM-DD') en la zona horaria de facturación. */
export const todayLocal = (d = new Date()) => new Date(d.getTime() + offsetMinutes() * 60_000).toISOString().slice(0, 10);
