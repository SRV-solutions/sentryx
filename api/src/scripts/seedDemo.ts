/**
 * Colegio de demostración: los tres niveles, UN USUARIO POR CADA ROL, alumnos con sus familias, notas,
 * asistencia, aulas y canales. Sirve para desarrollo y para presentar Sentryx a directivos.
 *
 *   Desarrollo:  npm run seed:demo                         (contraseña de todos: demo1234)
 *   Producción:  npm run seed:demo -- --password 'Clave-Demo-2026' --domain demo.wearesrv.com \
 *                                    --name "Colegio Demo Sentryx" --slug demo
 *
 * En producción: la contraseña es obligatoria (mín. 10 caracteres), las cuentas no usan DNI (para no chocar
 * con personas reales) y no se crea un superadmin de demo salvo que se pida con --with-superadmin.
 */
import bcrypt from 'bcrypt';
import { env } from '../config/env';
import * as M from '../models';
import { syncRbacCatalog, grantPlatformRole } from '../services/rbac';
import { RoleCode } from '../constants/roles';
import { createDemoSchool } from '../services/demoSchool';

const argument = (name: string) => {
  const index = process.argv.indexOf(`--${name}`);
  return index > -1 ? process.argv[index + 1] : undefined;
};
const PASSWORD = argument('password') ?? (env.isProd ? '' : 'demo1234');
const DOMAIN = argument('domain') ?? 'demo.sentryx';
const SCHOOL_NAME = argument('name') ?? 'Colegio Demo SRV';
const SCHOOL_SLUG = argument('slug') ?? 'colegio-demo';
const WITH_SUPERADMIN = !env.isProd || process.argv.includes('--with-superadmin');
/** Por defecto todos en el plan Básico. --show-plans pone a los directivos y a docente1 en Integral para mostrar todo. */
const SHOW_PLANS = process.argv.includes('--show-plans');
/** DNIs ficticios solo en desarrollo: en producción podrían coincidir con personas reales. */
const USE_DEMO_DNI = !env.isProd;

const run = async () => {
  if (PASSWORD.length < (env.isProd ? 10 : 6)) throw new Error('Indicá --password (en producción, mínimo 10 caracteres).');
  await M.sequelize.authenticate();
  // En producción las tablas las crean las migraciones (npm run db:migrate), nunca sync().
  if (!env.isProd) await M.sequelize.sync();
  await syncRbacCatalog();

  if (await M.School.findOne({ where: { slug: SCHOOL_SLUG } })) {
    console.log(`El colegio "${SCHOOL_SLUG}" ya existe. Usá otro --slug o, en desarrollo, borrá la base.`);
    return M.sequelize.close();
  }

  const demo = await createDemoSchool({
    name: SCHOOL_NAME,
    slug: SCHOOL_SLUG,
    password: PASSWORD,
    domain: DOMAIN,
    tag: SCHOOL_SLUG,
    userDniStart: USE_DEMO_DNI ? 30_000_000 : null,
    studentDniStart: 50_000_000,
    studentAccountsWithDni: USE_DEMO_DNI,
    showPlans: SHOW_PLANS,
  });

  // Superadmin de la plataforma (equipo Sentryx): consola de colegios y facturación de todos.
  if (WITH_SUPERADMIN) {
    const superadmin = await M.User.create({
      firstName: 'Equipo', lastName: 'Sentryx', email: `superadmin@${DOMAIN}`, dni: null, username: `superadmin-${SCHOOL_SLUG}`.slice(0, 40), password: await bcrypt.hash(PASSWORD, 10),
      phone: null, biography: null, avatar: null, lastLogin: null,
    });
    await grantPlatformRole(superadmin.id, RoleCode.SUPERADMIN);
  }
  // Deja terminar las notificaciones que se envían en segundo plano.
  await new Promise((r) => setTimeout(r, 3000));

  console.log(`\n✅ Colegio "${SCHOOL_NAME}" creado (link de ingreso: ${env.FRONTEND_URL}/c/${SCHOOL_SLUG}).`);
  console.log(`   Contraseña de todos los usuarios: ${PASSWORD}\n`);
  console.log('   Un usuario por rol:');
  if (WITH_SUPERADMIN) console.log(`   ${'Superadmin (equipo Sentryx)'.padEnd(28)} ${`superadmin@${DOMAIN}`.padEnd(36)} Consola: colegios, facturación global, reportes y auditoría`);
  for (const r of demo.roles) console.log(`   ${r.role.padEnd(28)} ${r.login.padEnd(36)} ${r.description}`);
  console.log(SHOW_PLANS ? '\n   Planes: directivos, docente1, familia1 y familia19 en Integral; docente2 en Ampliado; el resto en Básico.' : '\n   Planes: todos en Básico ($660 por persona). Se cambian desde "Planes".');
  console.log(`\n   Además: docente1..8, familia1..${demo.families} y estudiante1..${demo.studentAccounts} @${DOMAIN}.`);
  if (demo.noEmailAccounts.length) console.log(`   Sin email (ingresan con DNI; ver Alertas → Sin email): ${demo.noEmailAccounts.join(', ')}.`);
  await M.sequelize.close();
};

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
