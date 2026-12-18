import type { Feather } from '@expo/vector-icons';
import type { SchoolSession } from '../types';

/**
 * Secciones de Sentryx que la app abre con la pantalla "Web" (la misma pantalla de la web, adentro de la app
 * y con la sesión ya iniciada). Es el espejo de client/src/app/nav.ts, sin lo que la app ya tiene nativo
 * (Inicio, Asistencia, Comunicados y Mensajes). La API decide de verdad qué puede ver cada persona.
 */
type Icon = keyof typeof Feather.glyphMap;
export type WebGroup = 'dia' | 'aula' | 'personas' | 'gestion' | 'plataforma' | 'ayuda';
export interface WebSection {
  path: string;
  label: string;
  detail?: string;
  icon: Icon;
  group: WebGroup;
}

export const WEB_GROUPS: Array<{ key: WebGroup; label: string }> = [
  { key: 'dia', label: 'Día a día' },
  { key: 'aula', label: 'Aulas y materias' },
  { key: 'personas', label: 'Personas' },
  { key: 'gestion', label: 'Gestión' },
  { key: 'plataforma', label: 'Plataforma Sentryx' },
  { key: 'ayuda', label: 'Ayuda' },
];

export const buildWebSections = (opts: { session: SchoolSession | null; can: (permission: string) => boolean; isSuperAdmin: boolean }): WebSection[] => {
  const { session, can, isSuperAdmin } = opts;
  const items: WebSection[] = [];
  const add = (group: WebGroup, path: string, label: string, icon: Icon, detail?: string) => items.push({ group, path, label, icon, detail });
  /** Familias y estudiantes ven estas secciones solo si el plan del colegio las incluye. */
  const has = (feature: string) => !!session?.plan?.features.includes(feature);

  if (session?.self && !session.isStaff) {
    // Estudiante de Secundario.
    add('aula', '/aulas', 'Aulas', 'book-open', 'Lo que publican tus docentes');
    add('personas', `/familia/${session.self.studentId}`, 'Mi perfil', 'user', 'Materias, notas, asistencia y convivencia');
    add('dia', '/canales', 'Canales', 'hash');
    add('aula', '/juegos', 'Juegos', 'play-circle');
    if (has('events')) add('dia', '/calendario', 'Calendario', 'calendar');
    if (has('subject_programs')) add('aula', '/programas', 'Programas', 'file-text');
    add('ayuda', '/ayuda', 'Ayuda', 'help-circle');
  } else if (session) {
    const staff = session.isStaff;
    add('aula', '/aulas', 'Aulas', 'book-open', staff ? 'Publicaciones y tareas por curso' : 'Lo que publica cada curso');
    if (session.teaching.length || can('grades:read')) add('aula', '/materias', 'Materias', 'edit-3', 'Notas, valoraciones, diciembre y febrero, cierre de año');
    if (session.hasChannels) add('dia', '/canales', 'Canales', 'hash');
    if (session.isGuardian && session.paymentsEnabled) add('personas', '/pagos', 'Pagos', 'credit-card', 'Cuotas y cobros del colegio, con comprobante');
    if ((staff && can('consents:read')) || (session.isGuardian && session.consents?.total)) add('dia', '/conformidades', 'Conformidades', 'check-circle', 'Autorizaciones y documentos para firmar');
    if (can('alerts:read')) add('dia', '/alertas', 'Alertas', 'alert-triangle');
    if (staff && can('attendance:read') && can('grades:read')) add('gestion', '/estadisticas', 'Estadísticas', 'bar-chart-2');
    if (can('users:read')) add('personas', '/alumnos', 'Alumnos', 'users', 'Fichas, boletines y constancias');
    if (can('users:read')) add('personas', '/personas', 'Personas', 'user-check', 'Familias y personal');
    if (can('payments:read')) add('gestion', '/cobros', 'Cobrar a estudiantes', 'dollar-sign', 'Cuotas, matrícula, salidas y comprobantes');
    if (staff && (session.teaching.length || can('announcements:create'))) add('aula', '/archivos', 'Archivos', 'folder');
    if (can('school:update') || can('users:update') || can('report_cards:update')) add('gestion', '/admin', 'Administración', 'settings', 'Ciclo lectivo, cursos, boletín y usuarios');
    if (staff || has('events')) add('dia', '/calendario', 'Calendario', 'calendar');
    if (can('subject_programs:create') || can('subject_programs:read') || (!staff && has('subject_programs'))) add('aula', '/programas', 'Programas', 'file-text');
    if (can('quizzes:create')) add('aula', '/juegos', 'Juegos', 'play-circle');
    if (staff) add('personas', '/mi-legajo', 'Mi legajo', 'briefcase');
    if (can('staff_records:read') || can('payroll:read')) add('personas', '/personal', 'Personal', 'clipboard');
    if (can('plans:read')) add('gestion', '/planes', 'Planes', 'award');
    if (can('billing:read')) add('gestion', '/facturacion', 'Facturación', 'file');
    add('ayuda', '/ayuda', 'Ayuda', 'help-circle', 'Guías paso a paso y reportar un problema');
  }
  if (isSuperAdmin) {
    add('plataforma', '/plataforma', 'Colegios', 'home');
    add('plataforma', '/plataforma/facturacion', 'Facturación global', 'file');
    add('plataforma', '/plataforma/reportes', 'Reportes de usuarios', 'life-buoy');
    add('plataforma', '/plataforma/auditoria', 'Auditoría', 'shield');
    add('plataforma', '/plataforma/equipo', 'Equipo Sentryx', 'users');
  }
  return items;
};

/** Título para la barra cuando se abre un camino de la web desde un aviso o un enlace. */
export const titleForPath = (path: string, sections: WebSection[]): string => {
  const clean = path.split('?')[0];
  const hit = sections.filter((s) => clean === s.path || clean.startsWith(`${s.path}/`)).sort((a, b) => b.path.length - a.path.length)[0];
  return hit?.label ?? 'Sentryx';
};
