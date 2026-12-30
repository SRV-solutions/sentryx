/**
 * Migraciones versionadas e idempotentes (`npm run db:migrate`).
 * Cada paso se registra en "SentryxMigration" y no se vuelve a ejecutar.
 * Nunca borra datos: solo crea tablas/columnas/índices faltantes.
 */
import { DataTypes, QueryInterface } from "sequelize";
import * as M from "../models";
import { reconcileAccess } from "../services/billing";
import { syncRbacCatalog, grantPlatformRole, invalidateRbacCache } from "../services/rbac";
import { RoleCode } from "../constants/roles";

const { sequelize } = M;

const addColumnIfMissing = async (
  qi: QueryInterface,
  table: string,
  column: string,
  spec: Parameters<QueryInterface["addColumn"]>[2],
) => {
  const desc = await qi.describeTable(table);
  if (!desc[column]) await qi.addColumn(table, column, spec);
};

const index = (sql: string) => sequelize.query(sql);

// Crea el índice solo si la tabla existe (las tablas de los cursos SRV no están en una base nueva).
const indexIfTable = async (table: string, sql: string) => {
  const [row] = (await sequelize.query(`SELECT to_regclass(:name) AS t`, {
    replacements: { name: `"${table}"` },
    type: "SELECT",
  })) as Array<{ t: string | null }>;
  if (row?.t) await index(sql);
};

const migrations: Array<{
  name: string;
  up: (qi: QueryInterface) => Promise<void>;
}> = [
  {
    // Base vacía (despliegue nuevo): crea todas las tablas desde los modelos.
    // En una base existente no toca nada: sync() sin alter/force solo crea las que faltan.
    name: "0000-baseline",
    up: async () => {
      await sequelize.sync();
    },
  },
  {
    name: "2026-10-16-school-platform",
    up: async (qi) => {
      await addColumnIfMissing(qi, "User", "dni", {
        type: DataTypes.STRING(15),
        allowNull: true,
      });
      await addColumnIfMissing(qi, "User", "mustChangePassword", {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      });
      await addColumnIfMissing(qi, "User", "isActive", {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: true,
      });
      await index(
        `CREATE UNIQUE INDEX IF NOT EXISTS "user_dni_unique" ON "User" ("dni") WHERE "dni" IS NOT NULL`,
      );

      // Orden por dependencias de claves foráneas. sync() = CREATE TABLE IF NOT EXISTS + índices del modelo.
      const models = [
        M.School,
        M.Level,
        M.AcademicYear,
        M.Division,
        M.Subject,
        M.TeachingAssignment,
        M.Student,
        M.Enrollment,
        M.StudentGuardian,
        M.GradingPeriod,
        M.Grade,
        M.ReportCardPublication,
        M.AttendanceRule,
        M.Attendance,
        M.Alert,
        M.Announcement,
        M.AnnouncementRecipient,
        M.Thread,
        M.ThreadParticipant,
        M.ThreadMessage,
        M.AuditLog,
        M.DeviceToken,
      ];
      for (const model of models)
        await (model as unknown as { sync: () => Promise<unknown> }).sync();

      await indexIfTable(
        "ChatMessage",
        `CREATE INDEX IF NOT EXISTS "chat_message_chat_id" ON "ChatMessage" ("chatId", "id")`,
      );
      await indexIfTable(
        "ChatUser",
        `CREATE INDEX IF NOT EXISTS "chat_user_user_id" ON "ChatUser" ("userId")`,
      );
      await indexIfTable(
        "UserNotification",
        `CREATE INDEX IF NOT EXISTS "user_notification_user" ON "UserNotification" ("userId", "createdAt" DESC)`,
      );
      await indexIfTable(
        "UserCourse",
        `CREATE INDEX IF NOT EXISTS "user_course_user" ON "UserCourse" ("userId")`,
      );
      await indexIfTable(
        "Lesson",
        `CREATE INDEX IF NOT EXISTS "lesson_module" ON "Lesson" ("moduleId", "order")`,
      );
    },
  },
  {
    name: "2026-10-17-classrooms-and-files",
    up: async (qi) => {
      await addColumnIfMissing(qi, "School", "storageQuotaMb", {
        type: DataTypes.INTEGER,
        allowNull: true,
      });
      await (M.FileAsset as unknown as { sync: () => Promise<unknown> }).sync();
      await (
        M.ClassroomPost as unknown as { sync: () => Promise<unknown> }
      ).sync();
    },
  },
  {
    name: "2026-10-18-avatars",
    up: async () => {
      await (
        M.UserAvatar as unknown as { sync: () => Promise<unknown> }
      ).sync();
    },
  },
  {
    // Cuentas de estudiantes (Secundario), canales de curso, baja lógica de vínculos y facturación.
    name: "2026-10-19-students-channels-billing",
    up: async (qi) => {
      // Solo en bases que todavía tenían el enum (en una base nueva el rol ya es texto con FK a Role).
      await index(`DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'enum_Membership_role') THEN
          ALTER TYPE "enum_Membership_role" ADD VALUE IF NOT EXISTS 'ESTUDIANTE';
        END IF; END $$`);
      await addColumnIfMissing(qi, "Student", "userId", {
        type: DataTypes.INTEGER,
        allowNull: true,
        references: { model: "User", key: "id" },
        onDelete: "SET NULL",
      });
      await index(
        `CREATE UNIQUE INDEX IF NOT EXISTS "student_user_unique" ON "Student" ("userId") WHERE "userId" IS NOT NULL`,
      );
      await addColumnIfMissing(qi, "StudentGuardian", "active", {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: true,
      });
      await addColumnIfMissing(qi, "StudentGuardian", "endedAt", {
        type: DataTypes.DATE,
        allowNull: true,
      });
      for (const model of [
        M.AccessPeriod,
        M.BillingStatement,
        M.Channel,
        M.ChannelMessage,
        M.ChannelRead,
        M.ChannelMute,
      ]) {
        await (model as unknown as { sync: () => Promise<unknown> }).sync();
      }
      await index(
        `CREATE UNIQUE INDEX IF NOT EXISTS "access_period_open" ON "AccessPeriod" ("schoolId", "userId") WHERE "endedAt" IS NULL`,
      );
      await index(
        `CREATE UNIQUE INDEX IF NOT EXISTS "channel_division_subject" ON "Channel" ("divisionId", COALESCE("subjectId", 0))`,
      );
      // Facturación: abre un período por cada persona con acceso hoy, desde su fecha de alta original.
      for (const s of await M.School.findAll({ attributes: ["id"] }))
        await reconcileAccess(s.id, { backfill: true });
    },
  },
  {
    /**
     * Roles y permisos en tablas: un usuario tiene muchos roles (UserRole) y un rol muchos permisos
     * (RolePermission → Permission = acción sobre entidad). No se borra nada:
     *  - las tablas viejas de roles de los cursos SRV pasan a llamarse Legacy*;
     *  - Membership pasa a llamarse UserRole y su columna role apunta a Role.code;
     *  - el superadmin pasa de User.roleId a un UserRole de plataforma (sin colegio).
     */
    name: "2026-10-20-rbac-tables",
    up: async (qi) => {
      const tableExists = async (table: string) =>
        (
          (await sequelize.query(`SELECT to_regclass(:name) AS t`, {
            replacements: { name: `"${table}"` },
            type: "SELECT",
          })) as Array<{ t: string | null }>
        )[0].t !== null;
      const columnExists = async (table: string, column: string) =>
        (await tableExists(table)) && !!(await qi.describeTable(table))[column];

      // 1) Tablas de roles de la versión anterior → Legacy*
      if (await columnExists("Role", "roleName")) {
        if (await tableExists("RolePermission"))
          await index(
            `ALTER TABLE "RolePermission" RENAME TO "LegacyRolePermission"`,
          );
        if (await tableExists("Permission"))
          await index(`ALTER TABLE "Permission" RENAME TO "LegacyPermission"`);
        await index(`ALTER TABLE "Role" RENAME TO "LegacyRole"`);
      }
      // Los índices conservan su nombre al renombrar la tabla: se renombran para no chocar con los nuevos.
      await index(`DO $$ DECLARE i record; BEGIN
        FOR i IN SELECT indexname FROM pg_indexes WHERE tablename IN ('LegacyRole', 'LegacyPermission', 'LegacyRolePermission')
                  AND indexname NOT LIKE 'legacy_%'
        LOOP EXECUTE format('ALTER INDEX %I RENAME TO %I', i.indexname, 'legacy_' || i.indexname); END LOOP; END $$`);
      const legacySuperadminUserIds =
        (await tableExists("LegacyRole")) &&
        (await columnExists("User", "roleId"))
          ? (
              (await sequelize.query(
                `SELECT u.id FROM "User" u JOIN "LegacyRole" r ON r.id = u."roleId" WHERE r."roleName" IN ('superadmin', 'admin')`,
                { type: "SELECT" },
              )) as Array<{ id: number }>
            ).map((r) => r.id)
          : [];
      // User.roleId deja de usarse: se conserva el dato pero sin obligatoriedad ni FK.
      if (await columnExists("User", "roleId")) {
        await index(`DO $$ DECLARE c record; BEGIN
          FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = '"User"'::regclass AND contype = 'f'
                    AND conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = '"User"'::regclass AND attname = 'roleId')]
          LOOP EXECUTE format('ALTER TABLE "User" DROP CONSTRAINT %I', c.conname); END LOOP; END $$`);
        await index(`ALTER TABLE "User" ALTER COLUMN "roleId" DROP NOT NULL`);
      }
      await addColumnIfMissing(qi, "User", "tokenVersion", {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0,
      });

      // 2) Tablas nuevas + catálogo de roles y permisos
      for (const model of [M.Role, M.Permission, M.RolePermission])
        await (model as unknown as { sync: () => Promise<unknown> }).sync();
      await syncRbacCatalog();

      // 3) Membership → UserRole (rol como texto con FK a Role.code; schoolId opcional para roles de plataforma)
      if (
        (await tableExists("Membership")) &&
        !(await tableExists("UserRole"))
      ) {
        await index(`ALTER TABLE "Membership" RENAME TO "UserRole"`);
      }
      if (await tableExists("UserRole")) {
        await index(
          `ALTER TABLE "UserRole" ALTER COLUMN role TYPE VARCHAR(40) USING role::text`,
        );
        await index(`DROP TYPE IF EXISTS "enum_Membership_role"`);
        await index(
          `ALTER TABLE "UserRole" ALTER COLUMN "schoolId" DROP NOT NULL`,
        );
        await index(`DO $$ BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'UserRole_role_fkey') THEN
            ALTER TABLE "UserRole" ADD CONSTRAINT "UserRole_role_fkey" FOREIGN KEY (role) REFERENCES "Role"(code) ON UPDATE CASCADE;
          END IF; END $$`);
      } else {
        await (
          M.UserRole as unknown as { sync: () => Promise<unknown> }
        ).sync();
      }

      // 4) Superadmins de la versión anterior → rol de plataforma
      for (const userId of legacySuperadminUserIds)
        await grantPlatformRole(userId, RoleCode.SUPERADMIN);
    },
  },
  {
    // Auditoría con IP, registro de actividad, reportes de problemas, bajas de alumnos y fin de ciclo.
    name: "2026-10-21-audit-support-student-lifecycle",
    up: async (qi) => {
      await addColumnIfMissing(qi, "AuditLog", "ip", {
        type: DataTypes.STRING(64),
        allowNull: true,
      });
      await addColumnIfMissing(qi, "AuditLog", "userAgent", {
        type: DataTypes.STRING(300),
        allowNull: true,
      });
      await index(
        `CREATE INDEX IF NOT EXISTS "audit_log_school_created_at" ON "AuditLog" ("schoolId", "createdAt")`,
      );
      await index(
        `CREATE INDEX IF NOT EXISTS "audit_log_user_created_at" ON "AuditLog" ("userId", "createdAt")`,
      );
      for (const model of [M.ActivityLog, M.SupportReport])
        await (model as unknown as { sync: () => Promise<unknown> }).sync();
      await addColumnIfMissing(qi, "Student", "leftAt", {
        type: DataTypes.DATEONLY,
        allowNull: true,
      });
      await addColumnIfMissing(qi, "Student", "leaveReason", {
        type: DataTypes.STRING(30),
        allowNull: true,
      });
      await addColumnIfMissing(qi, "Student", "leaveNotes", {
        type: DataTypes.TEXT,
        allowNull: true,
      });
      await index(`DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'enum_Enrollment_status') THEN
          ALTER TYPE "enum_Enrollment_status" ADD VALUE IF NOT EXISTS 'COMPLETED';
        END IF; END $$`);
      // Permisos nuevos (soporte, auditoría de plataforma, publicaciones de aulas) y sus vínculos por defecto.
      await syncRbacCatalog();
    },
  },
  {
    // Planes por persona, legajo y recibos de sueldo, calendario de actos, programas y juegos.
    name: "2026-10-22-plans-staff-events-teaching",
    up: async () => {
      for (const model of [
        M.PlanAssignment, M.PlanRequest, M.StaffPosition, M.PayrollReceipt,
        M.SchoolEvent, M.EventManager, M.EventPost,
        M.SubjectProgram, M.ProgramUnit, M.Quiz, M.QuizAssignment, M.QuizAttempt,
        M.LiveGame, M.LivePlayer, M.LiveAnswer,
      ])
        await (model as unknown as { sync: () => Promise<unknown> }).sync();
      // Nuevos usos de archivos: recibos de sueldo, espacio de actos y programas.
      await index(`DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'enum_FileAsset_purpose') THEN
          ALTER TYPE "enum_FileAsset_purpose" ADD VALUE IF NOT EXISTS 'PAYROLL';
          ALTER TYPE "enum_FileAsset_purpose" ADD VALUE IF NOT EXISTS 'EVENT';
          ALTER TYPE "enum_FileAsset_purpose" ADD VALUE IF NOT EXISTS 'PROGRAM';
        END IF; END $$`);
      await index(`CREATE INDEX IF NOT EXISTS "file_asset_school_uploader" ON "FileAsset" ("schoolId", "uploaderId")`);
      // Permisos de planes, legajo, recibos, calendario, programas y juegos (y sus vínculos por defecto).
      await syncRbacCatalog();
    },
  },
  {
    // App móvil: las docentes toman asistencia de sus cursos (antes solo Preceptoría).
    name: "2026-10-20-docente-attendance-update",
    up: async () => {
      await index(`INSERT INTO "RolePermission" ("roleId", "permissionId")
        SELECT r.id, p.id FROM "Role" r, "Permission" p
        WHERE r.code = 'DOCENTE' AND p.entity = 'attendance' AND p.action = 'update'
          AND NOT EXISTS (SELECT 1 FROM "RolePermission" rp WHERE rp."roleId" = r.id AND rp."permissionId" = p.id)`);
      invalidateRbacCache();
    },
  },
  {
    // Roles nuevos (Coordinación pedagógica, Jefatura de preceptores); Secretaría deja de publicar boletines.
    // Comunicados con estado (borrador / programado / enviado / archivado), búsqueda y filtros.
    name: "2026-10-20-roles-announcement-status",
    up: async (qi) => {
      // El modelo Role ya incluye schoolId (roles personalizados): la columna tiene que existir antes de syncRbacCatalog().
      await addColumnIfMissing(qi, "Role", "schoolId", { type: DataTypes.INTEGER, allowNull: true });
      await syncRbacCatalog();
      await index(`DELETE FROM "RolePermission" rp USING "Role" r, "Permission" p
        WHERE rp."roleId" = r.id AND rp."permissionId" = p.id AND r.code = 'SECRETARIO' AND p.entity = 'report_cards' AND p.action = 'publish'`);
      invalidateRbacCache();
      await addColumnIfMissing(qi, "Announcement", "status", { type: DataTypes.STRING(12), allowNull: false, defaultValue: "SENT" });
      await addColumnIfMissing(qi, "Announcement", "scheduledAt", { type: DataTypes.DATE, allowNull: true });
      await addColumnIfMissing(qi, "Announcement", "sentAt", { type: DataTypes.DATE, allowNull: true });
      await addColumnIfMissing(qi, "Announcement", "archivedAt", { type: DataTypes.DATE, allowNull: true });
      await index(`UPDATE "Announcement" SET "sentAt" = "createdAt" WHERE "sentAt" IS NULL AND status = 'SENT'`);
      await index(`CREATE INDEX IF NOT EXISTS "announcement_status_scheduled" ON "Announcement" ("status", "scheduledAt")`);
    },
  },
  {
    // Roles personalizados por colegio (Role.schoolId) + permiso roles:manage; TP y evaluaciones en el aula;
    // nota de cuatrimestre (GradingPeriod.summaryOf).
    name: "2026-10-21-custom-roles-tp-summaries",
    up: async (qi) => {
      await addColumnIfMissing(qi, "Role", "schoolId", { type: DataTypes.INTEGER, allowNull: true });
      await syncRbacCatalog();
      // Quién crea roles personalizados: la conducción (explícito, por si el permiso ya existía en la base).
      await index(`INSERT INTO "RolePermission" ("roleId", "permissionId")
        SELECT r.id, p.id FROM "Role" r, "Permission" p
        WHERE r.code IN ('REPRESENTANTE_LEGAL', 'DIRECTOR', 'RECTOR', 'VICEDIRECTOR') AND p.entity = 'roles' AND p.action = 'manage'
          AND NOT EXISTS (SELECT 1 FROM "RolePermission" rp WHERE rp."roleId" = r.id AND rp."permissionId" = p.id)`);
      invalidateRbacCache();
      await index(`DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'enum_ClassroomPost_kind') THEN
          ALTER TYPE "enum_ClassroomPost_kind" ADD VALUE IF NOT EXISTS 'TP';
          ALTER TYPE "enum_ClassroomPost_kind" ADD VALUE IF NOT EXISTS 'EVALUACION';
        END IF; END $$`);
      await addColumnIfMissing(qi, "GradingPeriod", "summaryOf", { type: DataTypes.STRING(60), allowNull: true });
    },
  },
  {
    // Capturas y videos en "Reportar un problema" (bucket aparte: R2_REPORTS_BUCKET).
    name: "2026-10-21-report-attachments",
    up: async (qi) => {
      await addColumnIfMissing(qi, "SupportReport", "attachments", { type: DataTypes.JSONB, allowNull: false, defaultValue: [] });
    },
  },
  {
    // Boletines configurables: modo de calificación por nivel (Level.settings.gradingMode) y permiso
    // grading_periods:update para que la conducción de cada nivel configure el suyo.
    name: "2026-10-21-grading-mode",
    up: async () => {
      await syncRbacCatalog();
      await index(`INSERT INTO "RolePermission" ("roleId", "permissionId")
        SELECT r.id, p.id FROM "Role" r, "Permission" p
        WHERE r.code IN ('REPRESENTANTE_LEGAL', 'DIRECTOR', 'RECTOR', 'VICEDIRECTOR', 'COORDINADOR') AND p.entity = 'grading_periods' AND p.action = 'update'
          AND NOT EXISTS (SELECT 1 FROM "RolePermission" rp WHERE rp."roleId" = r.id AND rp."permissionId" = p.id)`);
      invalidateRbacCache();
    },
  },
  {
    // Sesiones por dispositivo (30 días desde el último uso, cierre remoto) y login por QR.
    name: "2026-10-23-sessions-login-link",
    up: async () => {
      for (const model of [M.UserSession, M.LoginLinkToken]) await (model as unknown as { sync: () => Promise<unknown> }).sync();
    },
  },
  {
    // Pedidos de plan que van a la conducción del nivel (Dirección / Rectoría), con contexto (falta de espacio).
    name: "2026-10-23-plan-request-approvers",
    up: async (qi) => {
      await addColumnIfMissing(qi, "PlanRequest", "approverIds", { type: DataTypes.ARRAY(DataTypes.INTEGER), allowNull: false, defaultValue: [] });
      await addColumnIfMissing(qi, "PlanRequest", "context", { type: DataTypes.JSONB, allowNull: true });
      await index(`CREATE INDEX IF NOT EXISTS "user_session_user_last" ON "UserSession" ("userId", "lastUsedAt")`);
    },
  },
  {
    // Sueldo por cargo del legajo: modo de pago (hora cátedra, hora reloj o mensual) y valor.
    name: "2026-10-23-staff-position-pay",
    up: async (qi) => {
      await addColumnIfMissing(qi, "StaffPosition", "payMode", { type: DataTypes.STRING(16), allowNull: false, defaultValue: "NONE" });
      await addColumnIfMissing(qi, "StaffPosition", "rate", { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 });
    },
  },
  {
    // Horas cátedra en módulos: duración de cada módulo (ej: 40 minutos).
    name: "2026-10-23-staff-position-modules",
    up: async (qi) => {
      await addColumnIfMissing(qi, "StaffPosition", "moduleMinutes", { type: DataTypes.INTEGER, allowNull: false, defaultValue: 40 });
    },
  },
  {
    // Botón de los mails de acceso: link de ingreso de un solo uso (7 días) que deja de servir si cambia la contraseña.
    name: "2026-10-23-login-link-email",
    up: async (qi) => {
      await addColumnIfMissing(qi, "LoginLinkToken", "purpose", { type: DataTypes.STRING(10), allowNull: false, defaultValue: "QR" });
      await addColumnIfMissing(qi, "LoginLinkToken", "ver", { type: DataTypes.INTEGER, allowNull: true });
    },
  },
  {
    // Tutoriales de SOLVIX: cuáles terminó y cuáles omitió cada persona.
    name: "2026-10-24-user-tutorials",
    up: async (qi) => {
      await addColumnIfMissing(qi, "User", "tutorials", { type: DataTypes.JSONB, allowNull: false, defaultValue: { done: [], skipped: [] } });
    },
  },
  {
    // Ausencias docentes (aula, calendario y aviso a estudiantes y familias).
    name: "2026-10-24-teacher-absences",
    up: async () => {
      await (M.TeacherAbsence as unknown as { sync: () => Promise<unknown> }).sync();
    },
  },
  {
    // Comunicados y conversaciones unificados: tipo de comunicado, "permitir respuestas" (cada respuesta abre una
    // conversación privada SOLO con quien lo envió), convivencia (historial que no se edita ni se borra), aviso de
    // cuentas de estudiantes sin email y calendario del aula (evaluaciones y TPs por fecha).
    name: "2026-10-28-comunicados-convivencia",
    up: async (qi) => {
      await addColumnIfMissing(qi, "Announcement", "category", { type: DataTypes.STRING(20), allowNull: false, defaultValue: "INSTITUCIONAL" });
      await addColumnIfMissing(qi, "Announcement", "allowReplies", { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false });
      // Bandeja de enviados: WHERE "authorId" = ? ORDER BY "createdAt".
      await index(`CREATE INDEX IF NOT EXISTS "announcement_author_created" ON "Announcement" ("authorId", "createdAt")`);

      await addColumnIfMissing(qi, "Thread", "announcementId", {
        type: DataTypes.INTEGER,
        allowNull: true,
        references: { model: "Announcement", key: "id" },
        onDelete: "CASCADE",
      });
      // Una conversación por persona que responde (y búsqueda de respuestas de un comunicado).
      await index(`CREATE UNIQUE INDEX IF NOT EXISTS "thread_announcement_creator" ON "Thread" ("announcementId", "createdById") WHERE "announcementId" IS NOT NULL`);

      await addColumnIfMissing(qi, "Student", "noEmailNoticeAt", { type: DataTypes.DATE, allowNull: true });

      // Calendario del aula: evaluaciones y TPs de un curso entre dos fechas.
      await index(`CREATE INDEX IF NOT EXISTS "classroom_post_division_due" ON "ClassroomPost" ("divisionId", "dueDate") WHERE "dueDate" IS NOT NULL`);

      // Convivencia: solo se agregan registros. La base rechaza cualquier UPDATE o DELETE, salvo la eliminación
      // definitiva de un colegio (services/schoolDeletion.ts activa sentryx.purge dentro de su transacción).
      await (M.ConductRecord as unknown as { sync: () => Promise<unknown> }).sync();
      await index(`
        CREATE OR REPLACE FUNCTION conduct_record_append_only() RETURNS trigger AS $$
        BEGIN
          IF TG_OP = 'DELETE' AND current_setting('sentryx.purge', true) = 'on' THEN
            RETURN OLD;
          END IF;
          -- ON DELETE SET NULL de materia, curso o ciclo (lo dispara la FK, nunca un UPDATE directo): el hecho
          -- queda igual, solo se pierde el vínculo. Cualquier otro cambio se rechaza.
          IF TG_OP = 'UPDATE' AND pg_trigger_depth() > 1
            AND (NEW."subjectId" IS NULL OR NEW."subjectId" = OLD."subjectId")
            AND (NEW."divisionId" IS NULL OR NEW."divisionId" = OLD."divisionId")
            AND (NEW."academicYearId" IS NULL OR NEW."academicYearId" = OLD."academicYearId")
            AND (to_jsonb(NEW) - 'subjectId' - 'divisionId' - 'academicYearId') = (to_jsonb(OLD) - 'subjectId' - 'divisionId' - 'academicYearId') THEN
            RETURN NEW;
          END IF;
          RAISE EXCEPTION 'El historial de convivencia no se puede modificar ni borrar';
        END
        $$ LANGUAGE plpgsql`);
      await index(`DROP TRIGGER IF EXISTS "conduct_record_append_only" ON "ConductRecord"`);
      await index(`CREATE TRIGGER "conduct_record_append_only" BEFORE UPDATE OR DELETE ON "ConductRecord" FOR EACH ROW EXECUTE PROCEDURE conduct_record_append_only()`);

      // Permisos nuevos (conduct:read / conduct:create): se asignan a los roles según su configuración por defecto.
      await syncRbacCatalog();
    },
  },
  {
    // Emails de estudiantes: la conducción puede pedirle al estudiante que cambie un email inventado; el pedido
    // queda visible para el estudiante hasta que lo cambia.
    name: "2026-10-29-student-email-change-request",
    up: async (qi) => {
      await addColumnIfMissing(qi, "Student", "emailChangeRequestedAt", { type: DataTypes.DATE, allowNull: true });
      await addColumnIfMissing(qi, "Student", "emailChangeReason", { type: DataTypes.STRING(300), allowNull: true });
    },
  },
  {
    // Acuerdos comerciales por colegio (plan incluido, precio pactado y topes) y su copia en cada liquidación cerrada.
    name: "2026-11-25-school-contracts",
    up: async (qi) => {
      await (M.SchoolContract as unknown as { sync: () => Promise<unknown> }).sync();
      await addColumnIfMissing(qi, "BillingStatement", "contract", { type: DataTypes.JSONB, allowNull: true });
    },
  },
  {
    // Colegios de demostración creados desde la consola (no se facturan).
    name: "2026-11-26-demo-schools",
    up: async (qi) => {
      await addColumnIfMissing(qi, "School", "isDemo", { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false });
    },
  },
  {
    // Cobro de cuotas por transferencia: cuenta del colegio, emisiones, cuotas y comprobantes de las familias.
    name: "2026-11-26-payments",
    up: async () => {
      for (const model of [M.PaymentAccount, M.FeeBatch, M.FeeCharge, M.PaymentProof]) await (model as unknown as { sync: () => Promise<unknown> }).sync();
      await index(`DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'enum_FileAsset_purpose') THEN
          ALTER TYPE "enum_FileAsset_purpose" ADD VALUE IF NOT EXISTS 'PAYMENT';
        END IF; END $$`);
      // Un mismo archivo no puede respaldar dos comprobantes.
      await index(`CREATE UNIQUE INDEX IF NOT EXISTS "payment_proof_file" ON "PaymentProof" ("fileId")`);
      // Permisos de cobros (Representante Legal y Administración).
      await syncRbacCatalog();
    },
  },
  {
    // Constancia de alumno regular (con código de verificación) y conformidades que firman las familias.
    name: "2026-12-01-certificates-consents",
    up: async (qi) => {
      await addColumnIfMissing(qi, "School", "documentSettings", { type: DataTypes.JSONB, allowNull: true });
      for (const model of [M.EnrollmentCertificate, M.ConsentForm, M.ConsentResponse]) await (model as unknown as { sync: () => Promise<unknown> }).sync();
      await syncRbacCatalog();
    },
  },
  {
    // Boletín configurable: diseño por nivel, criterios por área con sus valoraciones y datos del alumno (aspectos generales, PPI).
    name: "2026-12-04-report-card-templates",
    up: async () => {
      for (const model of [M.ReportCardTemplate, M.ReportIndicator, M.IndicatorGrade, M.StudentReportData]) await (model as unknown as { sync: () => Promise<unknown> }).sync();
      // Permiso "Armar el boletín" (conducción y Secretaría).
      await syncRbacCatalog();
    },
  },
  {
    // Nota final del año como valoración integral: un período que carga la docente (GradingPeriod.isFinal).
    name: "2026-12-04-final-grade-period",
    up: async (qi) => {
      await addColumnIfMissing(qi, "GradingPeriod", "isFinal", { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false });
    },
  },
  {
    // La plataforma ya no escribe emojis: se limpian los textos que generó el sistema (lo que escribió cada persona no se toca).
    name: "2026-12-04-system-texts-without-emojis",
    up: async (qi) => {
      const info = `${String.fromCodePoint(0x2139, 0xfe0f)} `;
      const clip = "\u{1F4CE} ";
      const urgent = "\u{1F534} ";
      const q = (sql: string, replacements: Record<string, unknown>) => qi.sequelize.query(sql, { replacements });
      // Aviso automático "Fulana sumó a… a la conversación": ahora lleva una marca de texto.
      await q(`UPDATE "ThreadMessage" SET body = '[i] ' || substr(body, :n) WHERE left(body, :len) = :p`, { p: info, len: info.length, n: info.length + 1 });
      // Mensajes que eran solo un adjunto: quedan con el nombre del archivo.
      for (const table of ["ThreadMessage", "ChannelMessage"]) {
        await q(`UPDATE "${table}" SET body = substr(body, :n) WHERE left(body, :len) = :p`, { p: clip, len: [...clip].length, n: [...clip].length + 1 });
      }
      // Avisos de comunicados urgentes.
      await q(`UPDATE "Notification" SET title = 'URGENTE: ' || substr(title, :n) WHERE left(title, :len) = :p`, { p: urgent, len: [...urgent].length, n: [...urgent].length + 1 });
      // Mensaje de ejemplo de los colegios demo.
      await q(`UPDATE "ChannelMessage" SET body = replace(body, :from, :to) WHERE body LIKE :like`, { from: "completas. \u{1F4DA}", to: "completas.", like: "%tienen que estar completas. \u{1F4DA}" });
    },
  },
  {
    // POE (diciembre y febrero): planilla por materia y curso, con asistencia por hora y calificación de cada estudiante.
    name: "2026-12-15-poe",
    up: async () => {
      for (const model of [M.PoeSheet, M.PoeEntry]) await (model as unknown as { sync: () => Promise<unknown> }).sync();
    },
  },
  {
    // Cierre de año: docente a cargo del curso y su OK de promoción (Inicial y Primario), carga horaria de las
    // materias para la regla de promoción (Secundario) y materias pendientes de cada estudiante.
    // La regla y la nota de repitentes van dentro de Level.settings (JSONB): no necesitan columna.
    name: "2026-12-18-promotion-rules",
    up: async (qi) => {
      await addColumnIfMissing(qi, "Division", "homeroomTeacherId", { type: DataTypes.INTEGER, allowNull: true });
      await addColumnIfMissing(qi, "Subject", "weeklyHours", { type: DataTypes.DECIMAL(4, 1), allowNull: true });
      for (const model of [M.PromotionProposal, M.PendingSubject]) await (model as unknown as { sync: () => Promise<unknown> }).sync();
    },
  },
  {
    // Cuenta mensual de cada colegio: condiciones de cobro en el acuerdo (apagada por defecto) y la tabla de cuentas.
    name: "2026-12-18-school-invoices",
    up: async (qi) => {
      await addColumnIfMissing(qi, "SchoolContract", "invoicing", { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false });
      await addColumnIfMissing(qi, "SchoolContract", "billedMonths", { type: DataTypes.JSONB, allowNull: true });
      await addColumnIfMissing(qi, "SchoolContract", "dueDay", { type: DataTypes.INTEGER, allowNull: false, defaultValue: 15 });
      await addColumnIfMissing(qi, "SchoolContract", "lateRateMonthly", { type: DataTypes.DECIMAL(5, 2), allowNull: false, defaultValue: 4 });
      await addColumnIfMissing(qi, "SchoolContract", "paymentInfo", { type: DataTypes.STRING(400), allowNull: true });
      for (const model of [M.SchoolInvoice]) await (model as unknown as { sync: () => Promise<unknown> }).sync();
    },
  },
  {
    // Factura electrónica de ARCA: emisores (SRV y cada colegio), comprobantes con CAE, cuenta bancaria de SRV y
    // transferencias que informan los colegios por su cuenta mensual.
    name: "2026-12-21-arca",
    up: async (qi) => {
      await addColumnIfMissing(qi, "School", "fiscalData", { type: DataTypes.JSONB, allowNull: true });
      for (const model of [M.ArcaIssuer, M.FiscalInvoice, M.PlatformSetting, M.SchoolInvoicePayment]) await (model as unknown as { sync: () => Promise<unknown> }).sync();
      await index(`DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'enum_FileAsset_purpose') THEN
          ALTER TYPE "enum_FileAsset_purpose" ADD VALUE IF NOT EXISTS 'BILLING';
        END IF; END $$`);
      // Un solo emisor de la plataforma (schoolId nulo): el índice único de la columna no cubre los nulos.
      await index(`CREATE UNIQUE INDEX IF NOT EXISTS "arca_issuer_platform" ON "ArcaIssuer" ((1)) WHERE "schoolId" IS NULL`);
      // Un número de comprobante no se usa dos veces por emisor, tipo, punto de venta y entorno.
      await index(`CREATE UNIQUE INDEX IF NOT EXISTS "fiscal_invoice_number" ON "FiscalInvoice" ("issuerId", environment, "voucherType", "pointOfSale", number) WHERE number IS NOT NULL`);
      // Una cuenta mensual tiene un solo comprobante por entorno (si ARCA lo rechaza, se corrige y se reintenta el mismo).
      await index(`CREATE UNIQUE INDEX IF NOT EXISTS "fiscal_invoice_school_invoice" ON "FiscalInvoice" ("schoolInvoiceId", environment) WHERE "schoolInvoiceId" IS NOT NULL`);
      await index(`CREATE INDEX IF NOT EXISTS "fiscal_invoice_charges" ON "FiscalInvoice" USING GIN ("chargeIds")`);
      // Un mismo archivo no respalda dos transferencias.
      await index(`CREATE UNIQUE INDEX IF NOT EXISTS "school_invoice_payment_file" ON "SchoolInvoicePayment" ("fileId") WHERE "fileId" IS NOT NULL`);
    },
  },
  {
    // Envíos pausados por colegio (carga inicial sin avisarle a nadie). Los colegios que ya existen siguen enviando.
    name: "2026-12-23-outbound-paused",
    up: async (qi) => {
      await addColumnIfMissing(qi, "School", "outboundPaused", { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false });
    },
  },
  {
    // Historial de boletines importado: diseño propio de un ciclo anterior e inasistencias por período ya informadas.
    name: "2026-12-26-report-history",
    up: async (qi) => {
      await addColumnIfMissing(qi, "ReportCardTemplate", "academicYearId", { type: DataTypes.INTEGER, allowNull: true });
      await addColumnIfMissing(qi, "StudentReportData", "absences", { type: DataTypes.JSONB, allowNull: true });
      await index(`DROP INDEX IF EXISTS "report_card_template_level_id"`);
      await index(`CREATE UNIQUE INDEX IF NOT EXISTS "report_card_template_level_id_academic_year_id" ON "ReportCardTemplate" ("levelId", "academicYearId")`);
      // Un solo diseño general por nivel: el índice de arriba no cubre los nulos.
      await index(`CREATE UNIQUE INDEX IF NOT EXISTS "report_card_template_level" ON "ReportCardTemplate" ("levelId") WHERE "academicYearId" IS NULL`);
    },
  },
  {
    // Desvincular del colegio a quien se va: sale de las listas y se puede volver a vincular.
    name: "2026-12-30-staff-unlink",
    up: async (qi) => {
      await addColumnIfMissing(qi, "UserRole", "unlinkedAt", { type: DataTypes.DATE, allowNull: true });
    },
  },
];

const run = async () => {
  await sequelize.authenticate();
  await sequelize.query(
    `CREATE TABLE IF NOT EXISTS "SentryxMigration" (name VARCHAR(120) PRIMARY KEY, "appliedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
  );
  const [rows] = (await sequelize.query(
    `SELECT name FROM "SentryxMigration"`,
  )) as [Array<{ name: string }>, unknown];
  const done = new Set(rows.map((r) => r.name));
  const qi = sequelize.getQueryInterface();

  for (const m of migrations) {
    if (done.has(m.name)) continue;
    console.log(`→ ${m.name}`);
    await m.up(qi);
    await sequelize.query(
      `INSERT INTO "SentryxMigration" (name) VALUES (:name)`,
      { replacements: { name: m.name } },
    );
  }
  console.log("Migraciones al día");
  await sequelize.close();
};

run().catch((err) => {
  console.error("ERROR: Migración fallida:", err);
  process.exit(1);
});
