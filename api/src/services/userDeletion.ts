/**
 * ELIMINACIÓN DE UN USUARIO DE TODO SENTRYX (solo superadmin).
 *
 * - Sin historial (cargado por error: nunca ingresó y nada lo nombra): se borra del todo.
 * - Con historial: se le quita el acceso y se borran sus datos personales (email, DNI, teléfono, foto,
 *   biografía, sesiones y dispositivos). Queda solo el nombre, para que notas, mensajes, sueldos y pagos
 *   del colegio sigan teniendo autor.
 *
 * Para quien deja UN colegio no se usa esto sino "Desvincular" (people.controller.ts → unlinkPerson).
 */
import bcrypt from 'bcrypt';
import { randomBytes } from 'crypto';
import { QueryTypes, Transaction } from 'sequelize';
import { School, Student, StudentGuardian, User, UserRole, sequelize } from '../models';
import { badRequest, conflict, notFound } from '../lib/http';
import { invalidateAccountCache } from '../middlewares/authenticate';
import { audit } from './audit';
import { cycleBounds, cycleOf, reconcileAccess } from './billing';
import { platformRolesOf } from './rbac';
import { invalidateSchoolSession } from './schoolSession';

/** Accesos, avisos y vínculos: no son historial del colegio, se van con la cuenta. */
const DISPOSABLE = new Set([
  'UserSession', 'PasswordResetToken', 'LoginLinkToken', 'DeviceToken', 'PushSubscription', 'UserNotification', 'UserAvatar',
  'UserRole', 'StudentGuardian', 'AccessPeriod',
]);
/** Tablas que además se vacían a mano cuando la cuenta queda sin datos personales. */
const PERSONAL = ['UserSession', 'PasswordResetToken', 'LoginLinkToken', 'DeviceToken', 'PushSubscription', 'UserNotification', 'UserAvatar'];

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

/**
 * Columnas de la base que apuntan a una persona: las claves foráneas a "User" y las que guardan su número sin
 * clave (createdById, teacherId…). Se leen de la base, así una tabla nueva cuenta como historial sin tocar esto.
 */
const userColumns = async (transaction?: Transaction) =>
  (await sequelize.query(
    `SELECT c.table_name AS "table", c.column_name AS "column"
       FROM information_schema.columns c
       JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
      WHERE c.table_schema = current_schema() AND c.data_type IN ('integer', 'bigint')
        AND (c.column_name ~ '([uU]serId|[tT]eacherId|senderId|authorId|payerId|uploaderId|[a-z]ById)$'
             OR EXISTS (SELECT 1 FROM pg_constraint k JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY (k.conkey)
                         WHERE k.contype = 'f' AND k.confrelid = '"User"'::regclass
                           AND k.conrelid = format('%I.%I', c.table_schema, c.table_name)::regclass AND a.attname = c.column_name))
      ORDER BY 1, 2`,
    { type: QueryTypes.SELECT, transaction }
  )) as Array<{ table: string; column: string }>;

/** ¿Algo del colegio lo nombra, o ya se facturó algún mes cerrado? */
const hasHistory = async (user: User, transaction?: Transaction) => {
  if (user.lastLogin) return true;
  const columns = (await userColumns(transaction)).filter((c) => !DISPOSABLE.has(c.table));
  const checks = columns.map((c) => `EXISTS (SELECT 1 FROM ${quote(c.table)} WHERE ${quote(c.column)} = :id)`);
  checks.push(`EXISTS (SELECT 1 FROM "AccessPeriod" WHERE "userId" = :id AND "startedAt" < :month)`);
  const [row] = (await sequelize.query(`SELECT (${checks.join(' OR ')}) AS found`, {
    replacements: { id: user.id, month: cycleBounds(cycleOf()).start },
    type: QueryTypes.SELECT,
    transaction,
  })) as Array<{ found: boolean }>;
  return row.found;
};

/** Colegios donde figura (aunque ya no tenga acceso). */
const schoolIdsOf = async (userId: number, transaction?: Transaction) =>
  (
    (await sequelize.query(
      `SELECT "schoolId" AS id FROM "UserRole" WHERE "userId" = :userId AND "schoolId" IS NOT NULL
       UNION SELECT s."schoolId" FROM "StudentGuardian" g JOIN "Student" s ON s.id = g."studentId" WHERE g."userId" = :userId
       UNION SELECT "schoolId" FROM "Student" WHERE "userId" = :userId`,
      { replacements: { userId }, type: QueryTypes.SELECT, transaction }
    )) as Array<{ id: number }>
  ).map((r) => r.id);

const deletedEmail = (userId: number) => `eliminado-${userId}@sin-email.local`;

const loadDeletable = async (userId: number, actorId: number, transaction?: Transaction) => {
  const user = await User.findByPk(userId, { transaction, ...(transaction ? { lock: transaction.LOCK.UPDATE } : {}) });
  if (!user || user.email === deletedEmail(userId)) throw notFound('Ese usuario no existe o ya fue eliminado.');
  if (user.id === actorId) throw badRequest('No podés eliminar tu propia cuenta.');
  if ((await platformRolesOf(user.id)).length) throw conflict('Esa cuenta es del equipo de Sentryx y no se elimina desde acá.');
  return user;
};

/** Qué va a pasar si se elimina (para mostrarlo antes de confirmar). */
export const userDeletionSummary = async (userId: number, actorId: number) => {
  const user = await loadDeletable(userId, actorId);
  const [history, schoolIds] = await Promise.all([hasHistory(user), schoolIdsOf(user.id)]);
  const schools = await School.findAll({ where: { id: schoolIds }, attributes: ['id', 'name'], order: [['name', 'ASC']] });
  return { id: user.id, firstName: user.firstName, lastName: user.lastName, mode: history ? ('ANONYMIZE' as const) : ('DELETE' as const), schools };
};

export const deleteUser = async (opts: { userId: number; actorId: number; confirm: string; expectedMode: 'DELETE' | 'ANONYMIZE' }) => {
  const result = await sequelize.transaction(async (transaction) => {
    const user = await loadDeletable(opts.userId, opts.actorId, transaction);
    if (opts.confirm.trim().toLowerCase() !== user.lastName.trim().toLowerCase()) throw badRequest(`Para confirmar, escribí el apellido: ${user.lastName}`);
    const mode = (await hasHistory(user, transaction)) ? 'ANONYMIZE' : 'DELETE';
    // Entre la pantalla y la confirmación pudo ingresar o recibir algo: que se confirme sabiendo lo que pasa.
    if (mode !== opts.expectedMode) throw conflict('La cuenta cambió mientras confirmabas. Volvé a abrir «Eliminar usuario» y revisá qué se borra.');
    const schoolIds = await schoolIdsOf(user.id, transaction);

    if (mode === 'DELETE') {
      for (const table of DISPOSABLE) await clearTable(table, user.id, transaction);
      await user.destroy({ transaction });
    } else {
      for (const table of PERSONAL) await clearTable(table, user.id, transaction);
      await UserRole.destroy({ where: { userId: user.id }, transaction });
      await StudentGuardian.unscoped().update({ active: false, endedAt: new Date() }, { where: { userId: user.id, active: true }, transaction });
      // El legajo del alumno queda; solo pierde la cuenta.
      await Student.update({ userId: null }, { where: { userId: user.id }, transaction });
      await User.update(
        {
          email: deletedEmail(user.id),
          username: `eliminado-${user.id}`,
          dni: null,
          phone: null,
          avatar: null,
          biography: null,
          isActive: false,
          password: await bcrypt.hash(randomBytes(32).toString('hex'), 10),
          tokenVersion: user.tokenVersion + 1,
        },
        { where: { id: user.id }, transaction }
      );
    }
    // Sin email ni DNI: la auditoría no tiene que guardar lo que se pidió borrar.
    await audit(
      { schoolId: null, userId: opts.actorId, entity: 'User', entityId: user.id, action: mode === 'DELETE' ? 'delete-permanent' : 'delete-personal-data', before: { name: `${user.firstName} ${user.lastName}`, schoolIds } },
      transaction
    );
    return { mode, schoolIds };
  });

  invalidateAccountCache(opts.userId);
  invalidateSchoolSession(opts.userId);
  for (const schoolId of result.schoolIds) await reconcileAccess(schoolId, { userIds: [opts.userId] });
  return { mode: result.mode };
};

/** Borra las filas de esa persona en una tabla de accesos (si la tabla existe en esta base). */
const clearTable = async (table: string, userId: number, transaction: Transaction) => {
  const [row] = (await sequelize.query(`SELECT to_regclass(:name) AS t`, { replacements: { name: quote(table) }, type: QueryTypes.SELECT, transaction })) as Array<{ t: string | null }>;
  if (row?.t) await sequelize.query(`DELETE FROM ${quote(table)} WHERE "userId" = :userId`, { replacements: { userId }, transaction });
};
