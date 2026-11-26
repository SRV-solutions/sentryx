/**
 * Colegio de demostración: los tres niveles, UN USUARIO POR CADA ROL, alumnos con sus familias, notas,
 * asistencia, aulas, convivencia y comunicados. Todos los datos son ficticios.
 *
 * Lo usan el script de consola (scripts/seedDemo.ts) y la consola de la plataforma (Colegios → Colegio demo),
 * que arma uno por cada colegio que se visita: las cuentas usan emails @example.com (dominio reservado que no
 * recibe correo: ver lib/emails.ts) y DNIs fuera del rango real, para no chocar nunca con personas reales.
 */
import bcrypt from 'bcrypt';
import * as M from '../models';
import { createSchool } from './schoolSetup';
import { evaluateAlerts } from './alerts';
import { LevelType } from '../constants/school';
import { RoleCode, SchoolRole } from '../constants/roles';
import { reconcileAccess } from './billing';
import { changePlans } from './plans';
import { addDemoContent } from '../scripts/demoContent';

export interface DemoSchoolOptions {
  name: string;
  slug: string;
  /** Contraseña de TODAS las cuentas demo. */
  password: string;
  /** Dominio de los emails demo (ej: d12.example.com). Puede depender del id del colegio. */
  domain: string | ((schoolId: number) => string);
  /** Sufijo de los nombres de usuario, único por colegio. */
  tag: string | ((schoolId: number) => string);
  /** DNI de personal y familias: correlativos desde este número, o null para que ingresen con su email. */
  userDniStart: number | null;
  /** DNI de los alumnos: correlativos desde este número. */
  studentDniStart: number | ((schoolId: number) => number);
  /** Las cuentas de estudiantes de Secundario ingresan con el DNI del alumno. */
  studentAccountsWithDni: boolean;
  /** Directivos, docente1 y dos familias en Integral (para mostrar todas las funciones). */
  showPlans?: boolean;
  /** Marca el colegio como demostración: no se factura. */
  isDemo?: boolean;
}

const YEAR = new Date().getFullYear();
const FIRST = ['Sofía', 'Mateo', 'Valentina', 'Santiago', 'Martina', 'Benjamín', 'Catalina', 'Joaquín', 'Emma', 'Thiago', 'Isabella', 'Lautaro', 'Mía', 'Felipe', 'Olivia', 'Bautista'];
const LAST = ['González', 'Rodríguez', 'Fernández', 'López', 'Martínez', 'García', 'Pérez', 'Sánchez', 'Romero', 'Díaz', 'Álvarez', 'Torres'];
const pick = <T,>(arr: T[], i: number) => arr[i % arr.length];

/** Un usuario de prueba por cada rol: [rol, usuario (sin dominio), qué ve]. */
export const DEMO_ROLES: Array<[string, string, string]> = [
  ['Representante Legal', 'representante', 'Todo el colegio, incluida la facturación'],
  ['Dirección · Primario', 'directora', 'Conducción de Primario'],
  ['Vicedirección · Primario', 'vicedirectora', 'Acompaña a la conducción de Primario'],
  ['Rectoría · Secundario', 'rectora', 'Conducción de Secundario'],
  ['Secretaría', 'secretaria', 'Altas, legajos y comunicados de toda la institución'],
  ['Administración', 'administracion', 'Altas de familias y comunicados (no ve notas)'],
  ['Preceptoría · Secundario', 'preceptora', 'Asistencia, alertas y canales de Secundario'],
  ['Docente', 'docente1', 'Sus materias: notas, aulas y mensajes'],
  ['Familia (Inicial)', 'familia1', 'Con un hijo/a en Sala de 5'],
  ['Familia (Secundario)', 'familia19', 'Con un hijo/a en 2º 1ª'],
  ['Estudiante (Secundario)', 'estudiante1', 'Su curso: canales, aulas y mensajes con docentes'],
];

export const createDemoSchool = async (o: DemoSchoolOptions) => {
  const hash = await bcrypt.hash(o.password, 10);
  let dni = o.userDniStart;
  // Se completan apenas existe el colegio (pueden depender de su id).
  let domain = '';
  let tag = '';
  const mkUser = (firstName: string, lastName: string, email: string) =>
    M.User.create({
      firstName, lastName, email, dni: dni === null ? null : String(dni++), username: `${email.split('@')[0]}-${tag}`.slice(0, 40), password: hash,
      phone: null, biography: null, avatar: null, lastLogin: null,
    });

  // Rol GLOBAL de todas las cuentas escolares: "escuela" (solo lectura). Lo que cada uno puede hacer en el colegio
  // sale de su rol escolar (UserRole): Directivo / Docente / Familia / Estudiante. Ver constants/roles.ts.
  let studentAccounts = 0;
  const levels: LevelType[] = ['INICIAL', 'PRIMARIO', 'SECUNDARIO'];
  const school = await createSchool({
    name: o.name,
    slug: o.slug,
    cue: null,
    levels,
    year: YEAR,
  });
  if (o.isDemo) await school.update({ isDemo: true });
  domain = typeof o.domain === 'function' ? o.domain(school.id) : o.domain;
  tag = typeof o.tag === 'function' ? o.tag(school.id) : o.tag;
  const studentDniStart = typeof o.studentDniStart === 'function' ? o.studentDniStart(school.id) : o.studentDniStart;
  const year = (await M.AcademicYear.findOne({
    where: { schoolId: school.id },
  }))!;
  const lv = Object.fromEntries((await M.Level.findAll({ where: { schoolId: school.id } })).map((l) => [l.type, l])) as Record<LevelType, M.Level>;

  // --- Personal ---
  const staff: Array<[string, string, string, SchoolRole, LevelType | null]> = [
    ['Laura', 'Benítez', 'representante', 'REPRESENTANTE_LEGAL', null],
    ['Patricia', 'Suárez', 'directora', 'DIRECTOR', 'PRIMARIO'],
    ['Graciela', 'Molina', 'vicedirectora', 'VICEDIRECTOR', 'PRIMARIO'],
    ['Silvia', 'Castro', 'rectora', 'RECTOR', 'SECUNDARIO'],
    ['Andrea', 'Ríos', 'secretaria', 'SECRETARIO', null],
    ['Carla', 'Ortiz', 'preceptora', 'PRECEPTOR', 'SECUNDARIO'],
    ['Diego', 'Navarro', 'administracion', 'ADMINISTRACION', null],
  ];
  const staffUsers: Record<string, M.User> = {};
  for (const [f, l, user, role, level] of staff) {
    const u = await mkUser(f, l, `${user}@${domain}`);
    staffUsers[user] = u;
    await M.UserRole.create({
      userId: u.id,
      schoolId: school.id,
      role,
      levelId: level ? lv[level].id : null,
      title: null,
    });
  }

  // --- Divisiones y materias ---
  const plan: Record<LevelType, { divisions: Array<[string, number]>; subjects: string[] }> = {
    INICIAL: { divisions: [['Sala de 5 Azul', 0]], subjects: ['Sala'] },
    PRIMARIO: { divisions: [['4º A', 4], ['4º B', 4]], subjects: ['Prácticas del Lenguaje', 'Matemática', 'Ciencias Naturales', 'Ciencias Sociales', 'Inglés'] },
    SECUNDARIO: { divisions: [['2º 1ª', 2], ['5º 1ª', 5]], subjects: ['Lengua y Literatura', 'Matemática', 'Historia', 'Biología', 'Inglés', 'Educación Física'] },
  };

  const teachers: M.User[] = [];
  for (let i = 0; i < 8; i++) {
    const t = await mkUser(pick(FIRST, i + 3), pick(LAST, i + 5), `docente${i + 1}@${domain}`);
    await M.UserRole.create({
      userId: t.id,
      schoolId: school.id,
      role: RoleCode.DOCENTE,
      levelId: null,
      title: null,
    });
    teachers.push(t);
  }

  let s = 0;
  const inDays = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
  // Alumnos de Secundario (para la demo de convivencia) y cuentas sin email (para Alertas → Sin email).
  const secondary: Array<{ student: M.Student; division: M.Division; subjects: M.Subject[]; teacher: M.User }> = [];
  const noEmailAccounts: string[] = [];
  for (const type of levels) {
    const subjects = await Promise.all(
      plan[type].subjects.map((name) =>
        M.Subject.create({
          schoolId: school.id,
          levelId: lv[type].id,
          name,
          code: null,
          gradeYear: null,
        })
      )
    );
    const periods = await M.GradingPeriod.findAll({
      where: { levelId: lv[type].id, academicYearId: year.id },
      order: [['order', 'ASC']],
    });

    for (const [name, gradeYear] of plan[type].divisions) {
      const division = await M.Division.create({
        schoolId: school.id,
        levelId: lv[type].id,
        academicYearId: year.id,
        name,
        gradeYear,
        section: null,
        shift: 'Mañana',
      });
      for (const [i, subject] of subjects.entries()) {
        await M.TeachingAssignment.create({
          schoolId: school.id,
          divisionId: division.id,
          subjectId: subject.id,
          teacherId: teachers[(i + gradeYear) % teachers.length].id,
        });
      }

      for (let k = 0; k < 6; k++, s++) {
        const lastName = pick(LAST, s);
        const student = await M.Student.create({ schoolId: school.id, firstName: pick(FIRST, s), lastName, dni: String(studentDniStart + s), birthDate: `${YEAR - 6 - gradeYear}-0${(s % 9) + 1}-15`, notes: null, photoUrl: null });
        await M.Enrollment.create({ studentId: student.id, divisionId: division.id, academicYearId: year.id });

        const parent = await mkUser(pick(['Mariana', 'Pablo', 'Lorena', 'Javier', 'Verónica', 'Gustavo'], s), lastName, `familia${s + 1}@${domain}`);
        await M.StudentGuardian.create({
          studentId: student.id,
          userId: parent.id,
          relationship: s % 2 ? 'Padre' : 'Madre',
          isPrimary: true,
        });
        await M.UserRole.create({
          userId: parent.id,
          schoolId: school.id,
          role: RoleCode.TUTOR,
          levelId: null,
          title: null,
        });

        // Secundario: el alumno tiene cuenta propia (ingresa con su DNI) para el chat con docentes y el canal del curso.
        if (type === 'SECUNDARIO') {
          studentAccounts++;
          // 3 cuentas con email técnico (ingresan con DNI y no pueden recuperar la contraseña); estudiante1 conserva el suyo.
          const withoutEmail = studentAccounts % 4 === 3;
          const email = withoutEmail
            ? o.studentAccountsWithDni ? `${student.dni}@sin-email.local` : `estudiante${studentAccounts}-${tag}@sin-email.local`
            : `estudiante${studentAccounts}@${domain}`;
          if (withoutEmail) noEmailAccounts.push(`${student.firstName} ${student.lastName} (${name})`);
          secondary.push({ student, division, subjects, teacher: teachers[gradeYear % teachers.length] });
          const account = await M.User.create({
            firstName: student.firstName, lastName: student.lastName, email, dni: o.studentAccountsWithDni ? student.dni : null,
            username: `estudiante${studentAccounts}-${tag}`.slice(0, 40), password: hash, phone: null, biography: null, avatar: null, lastLogin: null,
          });
          await student.update({ userId: account.id });
          await M.UserRole.create({
            userId: account.id,
            schoolId: school.id,
            role: RoleCode.ESTUDIANTE,
            levelId: null,
            title: null,
          });
        }

        // Notas de los dos primeros períodos.
        for (const period of periods.slice(0, 2)) {
          for (const subject of subjects) {
            const seed = (s * 7 + subject.id * 3 + period.order) % 10;
            const settings = lv[type].settings;
            await M.Grade.create({
              schoolId: school.id, studentId: student.id, subjectId: subject.id, divisionId: division.id, periodId: period.id,
              numericValue: period.kind === 'NUMERIC' ? Math.max(3, Math.min(10, 4 + seed)) : null,
              conceptualValue: period.kind === 'CONCEPTUAL' ? settings.conceptualScale[seed % settings.conceptualScale.length] : null,
              narrative: period.kind === 'NARRATIVE' ? `${student.firstName} participa con entusiasmo de las propuestas y avanza en su autonomía.` : null,
              observation: null, updatedById: teachers[0].id,
            });
          }
        }

        // Asistencia de los últimos 15 días hábiles.
        const d = new Date();
        for (let day = 0, n = 0; n < 15; day++) {
          d.setDate(d.getDate() - (day ? 1 : 0));
          if (d.getDay() === 0 || d.getDay() === 6) continue;
          n++;
          const absent = (s === 2 && n <= 4) || (s + n) % 11 === 0;
          const late = !absent && (s + n) % 7 === 0;
          const status = absent ? 'AUSENTE' : late ? 'TARDE' : 'PRESENTE';
          await M.Attendance.create({
            schoolId: school.id, studentId: student.id, divisionId: division.id, date: d.toISOString().slice(0, 10), status,
            value: status === 'PRESENTE' ? 0 : lv[type].settings.attendanceWeights[status], justified: false, note: null, recordedById: teachers[0].id,
          });
        }
      }
      // Publicaciones de ejemplo en el aula.
      await M.ClassroomPost.create({
        schoolId: school.id, divisionId: division.id, subjectId: subjects[0].id, authorId: teachers[gradeYear % teachers.length].id,
        kind: 'MATERIAL', title: `Bienvenidos a ${name}`, body: 'Acá vamos a compartir materiales, videos y tareas de la materia.',
        links: [{ url: 'https://www.educ.ar', title: 'Recursos de educ.ar' }], fileIds: [], dueDate: null, pinned: true,
      });
      await M.ClassroomPost.create({
        schoolId: school.id, divisionId: division.id, subjectId: subjects[subjects.length - 1].id, authorId: teachers[(gradeYear + 1) % teachers.length].id,
        kind: 'TAREA', title: 'Trabajo práctico Nº 1', body: 'Leer el capítulo 1 y responder las preguntas de la página 12.',
        links: [], fileIds: [], dueDate: inDays(7), pinned: false,
      });
      // TP y evaluación de las próximas semanas: arman el Calendario del aula y la agenda.
      if (type !== 'INICIAL') {
        await M.ClassroomPost.bulkCreate([
          {
            schoolId: school.id, divisionId: division.id, subjectId: subjects[1].id, authorId: teachers[(1 + gradeYear) % teachers.length].id,
            kind: 'TP', title: `TP integrador de ${subjects[1].name}`, body: 'Trabajo en grupos de hasta 4. Entregar impreso o subido al aula.',
            links: [], fileIds: [], dueDate: inDays(12), pinned: false,
          },
          {
            schoolId: school.id, divisionId: division.id, subjectId: subjects[2].id, authorId: teachers[(2 + gradeYear) % teachers.length].id,
            kind: 'EVALUACION', title: `Evaluación de ${subjects[2].name}`, body: 'Entran los temas de la unidad 2. Repasen las actividades del aula.',
            links: [], fileIds: [], dueDate: inDays(19), pinned: false,
          },
        ]);
      }
      // Boletín del primer período publicado.
      await M.ReportCardPublication.create({
        schoolId: school.id,
        divisionId: division.id,
        periodId: periods[0].id,
        publishedById: teachers[0].id,
      });
    }
  }

  // Convivencia de ejemplo (Secundario): una amonestación con cantidad y su rectificación, y un registro interno.
  const preceptora = staffUsers['preceptora'];
  const rectora = staffUsers['rectora'];
  const conduct = (i: number, data: { kind: M.ConductRecord['kind']; daysAgo: number; description: string; by: M.User; quantity?: number; measures?: string; visibleToFamily?: boolean; refId?: number; subject?: boolean }) => {
    const x = secondary[i % secondary.length];
    const visibleToFamily = data.visibleToFamily ?? true;
    return M.ConductRecord.create({
      schoolId: school.id, studentId: x.student.id, academicYearId: year.id, divisionId: x.division.id, occurredOn: inDays(-data.daysAgo), kind: data.kind,
      quantity: data.quantity ?? null, subjectId: data.subject ? x.subjects[0].id : null, description: data.description, measures: data.measures ?? null,
      visibleToFamily, refId: data.refId ?? null, notifiedAt: visibleToFamily ? new Date() : null, createdById: data.by.id,
    });
  };
  if (secondary.length) {
    // secondary[0] es estudiante1 (el usuario de demo): ve su historial en Mi perfil → Convivencia.
    await conduct(0, { kind: 'OBSERVACION', daysAgo: 20, by: secondary[0].teacher, subject: true, description: 'Usó el celular durante la clase después de que se le pidiera guardarlo.', measures: 'Se conversó con el estudiante.' });
    await conduct(0, { kind: 'RECONOCIMIENTO', daysAgo: 6, by: rectora, description: 'Coordinó con sus compañeros la colecta solidaria del curso. ¡Felicitaciones!' });
    await conduct(0, { kind: 'LLAMADO_ATENCION', daysAgo: 3, by: preceptora, visibleToFamily: false, description: 'Registro interno: llegó tarde al aula tres veces esta semana sin justificativo.' });
    const amonestacion = await conduct(1, { kind: 'AMONESTACION', daysAgo: 14, by: preceptora, quantity: 3, description: 'Falta de respeto a un compañero durante el recreo.', measures: 'Reunión con la familia y acta de compromiso.' });
    await conduct(1, { kind: 'RECTIFICACION', daysAgo: 13, by: rectora, refId: amonestacion.id, quantity: 2, description: 'Se corrige la cantidad: corresponden 2 amonestaciones, no 3.' });
    await conduct(2, { kind: 'ACTA', daysAgo: 9, by: preceptora, description: 'Acuerdo de convivencia firmado con el estudiante y su familia.', measures: 'Seguimiento semanal de preceptoría.' });
    await conduct(7, { kind: 'SUSPENSION', daysAgo: 30, by: rectora, quantity: 1, description: 'Daño intencional a material de la escuela.', measures: 'Reposición del material y trabajo reflexivo.' });
  }

  await evaluateAlerts(school.id);
  // Facturación: abre los períodos de acceso de todos los usuarios demo.
  await reconcileAccess(school.id);
  // Comunicados, conversaciones y un canal con actividad, para que la demo se vea en uso.
  await addDemoContent(school.id, domain);
  // Planes: todos en Básico (lo que se presenta). Con --show-plans, directivos, docente1 y dos familias en Integral.
  if (o.showPlans) {
    const integral = await M.User.findAll({
      where: { email: ['representante', 'directora', 'vicedirectora', 'rectora', 'secretaria', 'administracion', 'preceptora', 'docente1', 'familia1', 'familia19'].map((u) => `${u}@${domain}`) },
      attributes: ['id'],
    });
    const ampliado = await M.User.findAll({ where: { email: `docente2@${domain}` }, attributes: ['id'] });
    const changedBy = integral[0]?.id ?? 0;
    await changePlans({ schoolId: school.id, userIds: integral.map((u) => u.id), plan: 'INTEGRAL', changedById: changedBy });
    await changePlans({ schoolId: school.id, userIds: ampliado.map((u) => u.id), plan: 'AMPLIADO', changedById: changedBy });
  }

  return {
    school,
    domain,
    roles: DEMO_ROLES.map(([role, user, description]) => ({ role, login: `${user}@${domain}`, description })),
    families: s,
    studentAccounts,
    noEmailAccounts,
  };
};
