/**
 * ENVÍOS PAUSADOS: mientras un colegio se está cargando, no sale nada hacia su gente (ni mail ni push),
 * aunque alguien deje tildado "enviar por mail". Se activa desde la consola de la plataforma.
 * Lo frenado no queda en cola: al activar los envíos no sale nada de golpe.
 *
 * Es el único filtro y vive en la salida (config/mailer.ts y services/push.ts), no en cada pantalla.
 * No pasa por acá "Olvidé mi contraseña" (sendMailNow): lo pide la propia persona.
 */
import { QueryTypes } from 'sequelize';
import { School, sequelize } from '../models';
import { currentRequest } from '../lib/requestContext';

export const isOutboundPaused = async (schoolId: number) => !!(await School.findByPk(schoolId, { attributes: ['outboundPaused'] }))?.outboundPaused;

/** Colegio desde el que sale el aviso: el indicado, o el del pedido en curso. null = no se sabe (tareas, consola). */
export const outboundSchool = (schoolId?: number | null) => schoolId ?? currentRequest()?.schoolId ?? null;

/**
 * De esas personas, a cuáles NO hay que mandarles nada:
 *  - si se sabe el colegio y está pausado, a nadie; si no está pausado, se envía normal;
 *  - si no se sabe el colegio, a quien tenga algún vínculo con uno pausado (ante la duda, no sale).
 * El equipo de Sentryx (roles de plataforma) recibe siempre.
 */
const blockedUsers = async (column: 'id' | 'email', values: Array<number | string>, schoolId: number | null) => {
  if (!values.length || (schoolId && !(await isOutboundPaused(schoolId)))) return new Set<number | string>();
  const rows = await sequelize.query<{ id: number; email: string }>(
    `SELECT u.id, lower(u.email) AS email FROM "User" u
      WHERE ${column === 'id' ? 'u.id' : 'lower(u.email)'} IN (:values)
        AND NOT EXISTS (SELECT 1 FROM "UserRole" p WHERE p."userId" = u.id AND p."schoolId" IS NULL AND p.active)
        AND (:all OR EXISTS (
          SELECT 1 FROM "School" s WHERE s."outboundPaused" AND (
            EXISTS (SELECT 1 FROM "UserRole" r WHERE r."userId" = u.id AND r."schoolId" = s.id)
            OR EXISTS (SELECT 1 FROM "Student" st WHERE st."userId" = u.id AND st."schoolId" = s.id)
            OR EXISTS (SELECT 1 FROM "StudentGuardian" g JOIN "Student" st ON st.id = g."studentId" WHERE g."userId" = u.id AND st."schoolId" = s.id)
          )))`,
    { type: QueryTypes.SELECT, replacements: { values, all: !!schoolId } }
  );
  return new Set<number | string>(rows.map((r) => r[column]));
};

export const allowedUserIds = async (userIds: number[], schoolId: number | null) => {
  const blocked = await blockedUsers('id', userIds, schoolId);
  return userIds.filter((id) => !blocked.has(id));
};

export const allowedMails = async <T extends { to: string }>(mails: T[], schoolId: number | null) => {
  const blocked = await blockedUsers('email', [...new Set(mails.map((m) => m.to.trim().toLowerCase()))], schoolId);
  return mails.filter((m) => !blocked.has(m.to.trim().toLowerCase()));
};
