import {
  Home, Megaphone, UserRound, ClipboardCheck, BookOpenCheck, BellRing, GraduationCap,
  HandCoins, Wallet, FileSignature, FileKey2, Settings, Baby, School, FolderOpen, Contact, Hash, Receipt, Building2, LifeBuoy, ShieldCheck, CalendarDays, BookOpen, Gamepad2, IdCard, Briefcase, Gem, BarChart3, CircleHelp, ScrollText,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { SchoolSession } from '../school/types';
import { Entity, Action } from '../school/permissions';
import { PlanFeature } from '../school/plans';

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** comms = comunicados sin leer + conversaciones con mensajes nuevos (son la misma sección). */
  badge?: 'comms' | 'channels';
  /** Sección en desarrollo: se muestra en el menú con la etiqueta "Pronto". */
  soon?: boolean;
  section: 'school' | 'platform';
}

/**
 * Categorías del menú lateral (acordeones). Lo que no tiene categoría (Inicio, Ayuda) queda siempre a la vista.
 * Con pocas secciones (familias y estudiantes) el menú se muestra plano: ver AppShell.
 */
export type NavGroup = 'dia' | 'aula' | 'personas' | 'gestion' | 'plataforma';
export const NAV_GROUPS: Array<{ key: NavGroup; label: string }> = [
  { key: 'dia', label: 'Día a día' },
  { key: 'aula', label: 'Aulas y materias' },
  { key: 'personas', label: 'Personas' },
  { key: 'gestion', label: 'Gestión' },
  { key: 'plataforma', label: 'Plataforma Sentryx' },
];
const GROUP_BY_PATH: Record<string, NavGroup> = {
  '/asistencia': 'dia', '/comunicados': 'dia', '/conformidades': 'dia', '/canales': 'dia', '/alertas': 'dia', '/calendario': 'dia',
  '/aulas': 'aula', '/materias': 'aula', '/boletines': 'aula', '/programas': 'aula', '/juegos': 'aula', '/archivos': 'aula',
  '/familia': 'personas', '/pagos': 'personas', '/alumnos': 'personas', '/personas': 'personas', '/personal': 'personas', '/mi-legajo': 'personas',
  '/estadisticas': 'gestion', '/cobros': 'gestion', '/admin': 'gestion', '/planes': 'gestion', '/facturacion': 'gestion',
};
export const groupOf = (item: NavItem): NavGroup | null => (item.section === 'platform' ? 'plataforma' : GROUP_BY_PATH[item.to] ?? null);

/** Navegación según roles/permisos. El orden define qué entra en la barra inferior del celular. */
export const buildNav = (opts: {
  session: SchoolSession | null;
  can: (entity: Entity, action: Action) => boolean;
  isSuperAdmin: boolean;
}): NavItem[] => {
  const { session, can, isSuperAdmin } = opts;
  const items: NavItem[] = [];
  /** Familias y estudiantes ven estas secciones solo si su plan las incluye (el personal las ve para poder pedirlas). */
  const has = (feature: PlanFeature) => !!session?.plan?.features.includes(feature);
  if (session?.self && !session.isStaff) {
    // Estudiante (Secundario): comunicados con sus docentes, su curso, su perfil (materias, notas, convivencia) y canales.
    items.push({ to: '/inicio', label: 'Inicio', icon: Home, section: 'school' });
    items.push({ to: '/comunicados', label: 'Comunicados', icon: Megaphone, badge: 'comms', section: 'school' });
    items.push({ to: '/aulas', label: 'Aulas', icon: School, section: 'school' });
    items.push({ to: `/familia/${session.self.studentId}`, label: 'Mi perfil', icon: UserRound, section: 'school' });
    items.push({ to: '/canales', label: 'Canales', icon: Hash, badge: 'channels', section: 'school' });
    items.push({ to: '/juegos', label: 'Juegos', icon: Gamepad2, section: 'school' });
    if (has(PlanFeature.EVENTS)) items.push({ to: '/calendario', label: 'Calendario', icon: CalendarDays, section: 'school' });
    if (has(PlanFeature.SUBJECT_PROGRAMS)) items.push({ to: '/programas', label: 'Programas', icon: BookOpen, section: 'school' });
  } else if (session) {
    items.push({ to: '/inicio', label: 'Inicio', icon: Home, section: 'school' });
    if (can(Entity.ATTENDANCE, Action.UPDATE)) items.push({ to: '/asistencia', label: 'Asistencia', icon: ClipboardCheck, section: 'school' });
    if (session.isGuardian) items.push({ to: '/familia', label: session.childIds.length > 1 ? 'Mis hijos' : 'Mi hijo/a', icon: Baby, section: 'school' });
    items.push({ to: '/aulas', label: 'Aulas', icon: School, section: 'school' });
    if (session.teaching.length || can(Entity.GRADES, Action.READ)) items.push({ to: '/materias', label: 'Materias', icon: BookOpenCheck, section: 'school' });
    items.push({ to: '/comunicados', label: 'Comunicados', icon: Megaphone, badge: 'comms', section: 'school' });
    if (session.hasChannels) items.push({ to: '/canales', label: 'Canales', icon: Hash, badge: 'channels', section: 'school' });
    // Después de Comunicados: en el celular, la barra inferior de las familias sigue mostrando Comunicados (con su aviso de no leídos).
    if (session.isGuardian && session.paymentsEnabled) items.push({ to: '/pagos', label: 'Pagos', icon: Wallet, section: 'school' });
    // Conformidades: quien las pide o las sigue (personal) y las familias que tienen alguna.
    if ((session.isStaff && can(Entity.CONSENTS, Action.READ)) || (session.isGuardian && session.consents?.total)) items.push({ to: '/conformidades', label: 'Conformidades', icon: FileSignature, section: 'school' });
    if (can(Entity.ALERTS, Action.READ)) items.push({ to: '/alertas', label: 'Alertas', icon: BellRing, section: 'school' });
    if (session.isStaff && can(Entity.ATTENDANCE, Action.READ) && can(Entity.GRADES, Action.READ)) items.push({ to: '/estadisticas', label: 'Estadísticas', icon: BarChart3, section: 'school' });
    if (session.isStaff && can(Entity.GRADES, Action.READ)) items.push({ to: '/boletines', label: 'Boletines', icon: ScrollText, section: 'school' });
    if (can(Entity.USERS, Action.READ)) items.push({ to: '/alumnos', label: 'Alumnos', icon: GraduationCap, section: 'school' });
    if (can(Entity.USERS, Action.READ)) items.push({ to: '/personas', label: 'Personas', icon: Contact, section: 'school' });
    if (can(Entity.PAYMENTS, Action.READ)) items.push({ to: '/cobros', label: 'Cobrar a estudiantes', icon: HandCoins, section: 'school' });
    if (session.isStaff && (session.teaching.length || can(Entity.ANNOUNCEMENTS, Action.CREATE))) items.push({ to: '/archivos', label: 'Archivos', icon: FolderOpen, section: 'school' });
    if (can(Entity.SCHOOL, Action.UPDATE) || can(Entity.USERS, Action.UPDATE) || can(Entity.REPORT_CARDS, Action.UPDATE)) items.push({ to: '/admin', label: 'Administración', icon: Settings, section: 'school' });
    // Funciones por plan (si el plan no las incluye, la pantalla ofrece pedirlo).
    if (session.isStaff || has(PlanFeature.EVENTS)) items.push({ to: '/calendario', label: 'Calendario', icon: CalendarDays, section: 'school' });
    if (can(Entity.SUBJECT_PROGRAMS, Action.CREATE) || can(Entity.SUBJECT_PROGRAMS, Action.READ) || (!session.isStaff && has(PlanFeature.SUBJECT_PROGRAMS))) items.push({ to: '/programas', label: 'Programas', icon: BookOpen, section: 'school' });
    if (can(Entity.QUIZZES, Action.CREATE)) items.push({ to: '/juegos', label: 'Juegos', icon: Gamepad2, section: 'school' });
    if (session.isStaff) items.push({ to: '/mi-legajo', label: 'Mi legajo', icon: IdCard, section: 'school' });
    if (can(Entity.STAFF_RECORDS, Action.READ) || can(Entity.PAYROLL, Action.READ)) items.push({ to: '/personal', label: 'Personal', icon: Briefcase, section: 'school' });
    if (can(Entity.PLANS, Action.READ)) items.push({ to: '/planes', label: 'Planes', icon: Gem, section: 'school' });
    if (can(Entity.BILLING, Action.READ)) items.push({ to: '/facturacion', label: 'Facturación', icon: Receipt, section: 'school' });
    items.push({ to: '/ayuda', label: 'Ayuda', icon: CircleHelp, section: 'school' });
  }
  if (isSuperAdmin) {
    // Equipo de Sentryx: alta de colegios y facturación de todos.
    items.push({ to: '/plataforma', label: 'Colegios', icon: Building2, section: 'platform' });
    items.push({ to: '/plataforma/facturacion', label: 'Facturación global', icon: Receipt, section: 'platform' });
    items.push({ to: '/plataforma/arca', label: 'ARCA y cobro', icon: FileKey2, section: 'platform' });
    items.push({ to: '/plataforma/reportes', label: 'Reportes de usuarios', icon: LifeBuoy, section: 'platform' });
    items.push({ to: '/plataforma/auditoria', label: 'Auditoría', icon: ShieldCheck, section: 'platform' });
    items.push({ to: '/plataforma/equipo', label: 'Equipo Sentryx', icon: Contact, section: 'platform' });
  }
  return items;
};
