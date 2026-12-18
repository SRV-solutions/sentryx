import { ReactNode, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, Link, useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, Moon, Sun, MoreHorizontal, LogOut, ChevronDown, Check, Layers, LifeBuoy, Smartphone } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { useSchool } from '../school/SchoolContext';
import { useSocketEvent } from '../context/SocketContext';
import { apiGet, apiSend } from '../lib/api';
import { buildNav, groupOf, NAV_GROUPS, NavGroup, NavItem } from './nav';
import { Sheet, timeAgo, Empty, useToast, Avatar } from '../ui';
import { GlobalSearch } from './GlobalSearch';
import { isEmbedded, tellApp } from '../lib/embedded';

// Lo que no hace falta para pintar la pantalla se descarga aparte: los dos primeros recién cuando se abren;
// el aviso de espacio lleno y el tutorial, apenas termina de cargar la app.
const ReportProblemSheet = lazy(() => import('../school/ReportProblem').then((m) => ({ default: m.ReportProblemSheet })));
const TakeToPhoneSheet = lazy(() => import('../school/TakeToPhoneSheet').then((m) => ({ default: m.TakeToPhoneSheet })));
const StorageFullSheet = lazy(() => import('../school/StorageFullSheet').then((m) => ({ default: m.StorageFullSheet })));
const TutorialHost = lazy(() => import('../tutorials/TutorialHost').then((m) => ({ default: m.TutorialHost })));

/** Verdadero desde la primera vez que `value` lo fue: el panel se monta al abrirlo y después conserva lo escrito. */
const useOnceTrue = (value: boolean) => {
  const seen = useRef(value);
  if (value) seen.current = true;
  return seen.current;
};

const SRV_LOGO = 'https://wearesrv.com/srv-logo-96.webp';

/** Con más secciones que estas, el menú lateral se agrupa por categorías. */
const FLAT_NAV_MAX = 8;
const NAV_GROUPS_KEY = 'sentryx.navGroups';
const readOpenGroups = (): Partial<Record<NavGroup, boolean>> => {
  try {
    return JSON.parse(localStorage.getItem(NAV_GROUPS_KEY) ?? '{"dia":true}');
  } catch {
    return { dia: true };
  }
};

interface NotificationRow {
  notificationId: number;
  read: boolean;
  Notification: { id: number; title: string; message: string; link?: string | null; createdAt: string };
}

const useBadges = (enabled: boolean) => {
  const announcements = useQuery({
    queryKey: ['badge', 'announcements'],
    queryFn: () => apiGet<{ count: number }>('/school/announcements/unread-count'),
    enabled,
    refetchInterval: 120_000,
  });
  const threads = useQuery({
    queryKey: ['badge', 'threads'],
    queryFn: () => apiGet<{ count: number }>('/school/threads/unread-count'),
    enabled,
    refetchInterval: 120_000,
  });
  const channels = useQuery({
    queryKey: ['badge', 'channels'],
    queryFn: () => apiGet<{ count: number }>('/school/channels-unread'),
    enabled,
    refetchInterval: 120_000,
  });
  const unreadAnnouncements = announcements.data?.count ?? 0;
  const unreadThreads = threads.data?.count ?? 0;
  return { announcements: unreadAnnouncements, threads: unreadThreads, comms: unreadAnnouncements + unreadThreads, channels: channels.data?.count ?? 0 };
};

export const AppShell = ({ children, title }: { children: ReactNode; title?: string }) => {
  const { logout, isSuperAdmin, user } = useAuth();
  const meName = user ? `${user.userData.firstName} ${user.userData.lastName}` : '?';
  const { darkMode, toggleTheme } = useTheme() as { darkMode: boolean; toggleTheme: () => void };
  const { session, can, schools, switchSchool, levelId, switchLevel } = useSchool();
  const navigate = useNavigate();
  const location = useLocation();
  const qc = useQueryClient();
  const toast = useToast();
  const [moreOpen, setMoreOpen] = useState(false);
  const [bellOpen, setBellOpen] = useState(false);
  const [schoolOpen, setSchoolOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [phoneOpen, setPhoneOpen] = useState(false);
  const reportMounted = useOnceTrue(reportOpen);
  const phoneMounted = useOnceTrue(phoneOpen);
  const [openGroups, setOpenGroups] = useState(readOpenGroups);

  const nav = useMemo(() => buildNav({ session, can, isSuperAdmin }), [session, can, isSuperAdmin]);
  // El estudiante ya tiene "Mi perfil" (su ficha: materias, notas, convivencia); su cuenta es "Mi cuenta".
  const accountLabel = session?.self && !session.isStaff ? 'Mi cuenta' : 'Mi perfil';
  const badges = useBadges(!!session);

  const notifications = useQuery({
    queryKey: ['notifications'],
    queryFn: () => apiGet<NotificationRow[]>('/notifications?limit=40'),
    staleTime: 60_000,
  });
  const unreadNotifications = notifications.data?.filter((n) => !n.read).length ?? 0;

  // Tiempo real: cualquier aviso nuevo refresca contadores y listas afectadas.
  const onNotification = useCallback(
    (n: { title: string; type?: string }) => {
      qc.invalidateQueries({ queryKey: ['notifications'] });
      qc.invalidateQueries({ queryKey: ['badge'] });
      if (n.type === 'announcement') qc.invalidateQueries({ queryKey: ['announcements'] });
      if (n.type === 'alert') qc.invalidateQueries({ queryKey: ['alerts'] });
      if (n.type === 'conduct') qc.invalidateQueries({ queryKey: ['student-conduct'] });
      // Aviso de cuenta sin email: el banner del inicio y la tarjeta del perfil.
      if (n.type === 'account') ['dashboard', 'student'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      if (document.visibilityState === 'visible' && n.type !== 'message') toast(n.title);
    },
    [qc, toast]
  );
  useSocketEvent('notification', onNotification);
  const onThread = useCallback(() => {
    qc.invalidateQueries({ queryKey: ['badge', 'threads'] });
    qc.invalidateQueries({ queryKey: ['threads'] });
    // Las respuestas a comunicados son hilos: refresca contadores de respuestas y "Ver conversación".
    qc.invalidateQueries({ queryKey: ['announcement'] });
    qc.invalidateQueries({ queryKey: ['announcements'] });
  }, [qc]);
  useSocketEvent('thread_message', onThread);
  useSocketEvent('thread_updated', onThread);
  const onChannel = useCallback(() => qc.invalidateQueries({ queryKey: ['badge', 'channels'] }), [qc]);
  useSocketEvent('channel_message', onChannel);

  const badgeFor = (item: NavItem) => (item.badge ? badges[item.badge] : 0);
  const mobileMain = nav.length > 5 ? nav.slice(0, 4) : nav;
  const mobileMore = nav.length > 5 ? nav.slice(4) : [];
  const moreBadge = mobileMore.reduce((s, i) => s + badgeFor(i), 0);
  /**
   * Un ítem se marca activo también en sus subpáginas (Calendario dentro de un acto), salvo que otro ítem
   * del menú cuelgue de su ruta: "Colegios" (/plataforma) no debe quedar marcado en /plataforma/facturacion.
   */
  const exactOnly = (item: NavItem) => nav.some((other) => other.to !== item.to && other.to.startsWith(`${item.to}/`));

  const openNotification = async (n: NotificationRow) => {
    setBellOpen(false);
    if (!n.read) {
      apiSend('PATCH', `/notifications/${n.notificationId}`).then(() => qc.invalidateQueries({ queryKey: ['notifications'] }));
    }
    if (n.Notification.link) navigate(n.Notification.link);
  };

  const doLogout = () => {
    logout();
    qc.clear();
    navigate('/login', { replace: true });
  };

  const levels = session?.levels ?? [];
  const levelName = levels.find((l) => l.id === levelId)?.name;
  const canSwitch = schools.length > 1 || levels.length > 1;
  const contextLabel = levelName ? `Nivel ${levelName}` : levels.length > 1 ? 'Todos los niveles' : session?.roleLabels.join(' · ');

  /** Escudo del colegio (o iniciales). La marca de la plataforma (SRV) queda siempre visible aparte. */
  const Crest = ({ size = 32 }: { size?: number }) =>
    session?.school.logoUrl ? (
      <img src={session.school.logoUrl} alt="" width={size} height={size} style={{ borderRadius: 8, objectFit: 'contain', background: '#fff', flexShrink: 0 }} />
    ) : (
      <span style={{ width: size, height: size, flexShrink: 0, display: 'inline-flex' }}><Avatar name={session?.school.name ?? '?'} size="sm" /></span>
    );

  // ---------- Menú lateral por categorías ----------
  const grouped = nav.length > FLAT_NAV_MAX;
  const isOnItem = (item: NavItem) => location.pathname === item.to || location.pathname.startsWith(`${item.to}/`);
  const setGroup = useCallback((key: NavGroup, open: boolean) => {
    setOpenGroups((prev) => {
      if (prev[key] === open) return prev;
      const next = { ...prev, [key]: open };
      try {
        localStorage.setItem(NAV_GROUPS_KEY, JSON.stringify(next));
      } catch {
        /* sin almacenamiento: el estado dura lo que dura la pestaña */
      }
      return next;
    });
  }, []);
  // La categoría de la pantalla actual siempre queda abierta.
  const activeGroup = nav.filter(isOnItem).map(groupOf).find(Boolean) ?? null;
  useEffect(() => {
    if (activeGroup) setGroup(activeGroup, true);
  }, [activeGroup, setGroup]);
  // Los tutoriales señalan ítems del menú: se abre la categoría donde está.
  useEffect(() => {
    const reveal = (e: Event) => {
      const href = (e as CustomEvent<string>).detail;
      const item = nav.find((i) => i.to === href || (href.endsWith('/') && i.to.startsWith(href)));
      const group = item && groupOf(item);
      if (group) setGroup(group, true);
    };
    window.addEventListener('sentryx:nav-reveal', reveal);
    return () => window.removeEventListener('sentryx:nav-reveal', reveal);
  }, [nav, setGroup]);

  const navLink = (item: NavItem) => (
    <NavLink key={item.to} to={item.to} end={exactOnly(item)} className={({ isActive }) => (isActive ? 'active' : '')}>
      <item.icon size={19} />
      {item.label}
      {item.soon && <span className="badge badge-accent" style={{ marginLeft: 'auto', fontSize: 10, padding: '1px 6px' }}>Pronto</span>}
      {badgeFor(item) > 0 && <span className="count">{badgeFor(item)}</span>}
    </NavLink>
  );
  const ungrouped = nav.filter((i) => !groupOf(i));
  const navGroups = NAV_GROUPS.map((g) => ({ ...g, items: nav.filter((i) => groupOf(i) === g.key) })).filter((g) => g.items.length);

  // Dentro de la app móvil la navegación es la de la app: acá queda solo la pantalla, y se le avisa cada cambio.
  const embedded = isEmbedded();
  useEffect(() => {
    if (embedded) tellApp({ type: 'route', path: location.pathname + location.search });
  }, [embedded, location.pathname, location.search]);

  return (
    <div className={embedded ? 'shell embedded' : 'shell'}>
      <aside className="sidebar" aria-label="Navegación principal">
        <Link to="/" className="brand">
          <img src={SRV_LOGO} alt="" width={30} height={30} />
          <span>
            Sentryx<span className="accent">.</span>
          </span>
        </Link>
        {session && (
          <button
            className="card row"
            style={{ padding: 10, margin: '0 0 6px', textAlign: 'left', cursor: canSwitch ? 'pointer' : 'default', width: '100%' }}
            onClick={() => canSwitch && setSchoolOpen(true)}
          >
            <Crest size={36} />
            <span className="grow" style={{ minWidth: 0 }}>
              <span className="h3" style={{ display: 'block', lineHeight: 1.2 }}>{session.school.name}</span>
              <span className="xs muted truncate" style={{ display: 'block' }}>{session.school.isDemo && <b style={{ color: 'var(--accent)' }}>Demo · </b>}{contextLabel}</span>
            </span>
            {canSwitch && <ChevronDown size={16} className="muted" />}
          </button>
        )}
        {!grouped && nav.map(navLink)}
        {grouped && (
          <>
            {ungrouped.filter((i) => i.to !== '/ayuda').map(navLink)}
            {navGroups.map((g) => {
              const open = !!openGroups[g.key];
              const pending = g.items.reduce((sum, i) => sum + badgeFor(i), 0);
              return (
                <div key={g.key} className="nav-group">
                  <button type="button" className="nav-group-head" aria-expanded={open} onClick={() => setGroup(g.key, !open)}>
                    <span className="truncate">{g.label}</span>
                    {!open && pending > 0 && <span className="count">{pending}</span>}
                    <ChevronDown size={15} className="chev" />
                  </button>
                  {open && <div className="nav-group-items">{g.items.map(navLink)}</div>}
                </div>
              );
            })}
            {ungrouped.filter((i) => i.to === '/ayuda').map(navLink)}
          </>
        )}
        <div style={{ marginTop: 'auto' }}>
          <NavLink to="/perfil/me" className={({ isActive }) => (isActive ? 'active' : '')}>
            <Avatar name={meName} src={user?.userData.avatar} size="sm" /> <span className="truncate">{accountLabel}</span>
          </NavLink>
          <a href="#" onClick={(e) => (e.preventDefault(), setPhoneOpen(true))}>
            <Smartphone size={19} /> Llevar al celular
          </a>
          <a href="#" onClick={(e) => (e.preventDefault(), setReportOpen(true))}>
            <LifeBuoy size={19} /> Reportar un problema
          </a>
          <a href="#" onClick={(e) => (e.preventDefault(), doLogout())}>
            <LogOut size={19} /> Cerrar sesión
          </a>
        </div>
      </aside>

      <div className="shell-main">
        <header className="topbar">
          {session ? (
            <button
              className="row grow hide-desktop"
              style={{ background: 'none', border: 0, cursor: canSwitch ? 'pointer' : 'default', gap: 8, minWidth: 0, textAlign: 'left', padding: 0 }}
              onClick={() => canSwitch && setSchoolOpen(true)}
              aria-label="Cambiar colegio o nivel"
            >
              <Crest size={30} />
              <span style={{ minWidth: 0 }}>
                <span className="truncate" style={{ display: 'block', fontWeight: 900, fontSize: 15, lineHeight: 1.15 }}>{title ?? session.school.name}</span>
                <span className="xs muted row" style={{ gap: 2, minWidth: 0 }}><span className="truncate">{contextLabel}</span>{canSwitch && <ChevronDown size={12} style={{ flexShrink: 0 }} />}</span>
              </span>
            </button>
          ) : (
            <img src={SRV_LOGO} alt="" width={26} height={26} className="hide-desktop" />
          )}
          <div className="hide-mobile" style={{ flex: '0 1 420px', minWidth: 0 }}><GlobalSearch /></div>
          <div className="topbar-title hide-mobile">{title ?? (levelName ? `${session?.school.name} · ${levelName}` : session?.school.name) ?? 'Sentryx'}</div>
          <div className="hide-desktop" style={{ flex: '0 1 160px', minWidth: 0 }}><GlobalSearch compact /></div>
          <button className="icon-btn" onClick={toggleTheme} aria-label={darkMode ? 'Modo claro' : 'Modo oscuro'}>
            {darkMode ? <Sun size={20} /> : <Moon size={20} />}
          </button>
          <button className="icon-btn" onClick={() => setBellOpen(true)} aria-label="Notificaciones">
            <Bell size={20} />
            {unreadNotifications > 0 && <span className="dot" style={{ position: 'absolute', top: 9, right: 9 }} />}
          </button>
          <Link to="/perfil/me" className="icon-btn hide-desktop" aria-label={accountLabel}>
            <Avatar name={meName} src={user?.userData.avatar} size="sm" />
          </Link>
        </header>

        <main className="page">{children}</main>
      </div>

      <nav className="bottom-nav" aria-label="Navegación">
        {mobileMain.map((item) => (
          <NavLink key={item.to} to={item.to} end={exactOnly(item)} className={({ isActive }) => (isActive ? 'active' : '')}>
            <item.icon size={22} />
            <span className="truncate" style={{ maxWidth: '100%', padding: '0 2px' }}>{item.label}</span>
            {badgeFor(item) > 0 && <span className="dot" />}
          </NavLink>
        ))}
        {mobileMore.length > 0 && (
          <a href="#" onClick={(e) => (e.preventDefault(), setMoreOpen(true))}>
            <MoreHorizontal size={22} />
            <span>Más</span>
            {moreBadge > 0 && <span className="dot" />}
          </a>
        )}
      </nav>

      <Sheet open={moreOpen} onClose={() => setMoreOpen(false)} title="Más opciones">
        <div className="list card" style={{ overflow: 'hidden' }}>
          {[{ key: null, label: '' }, ...NAV_GROUPS].map((g) => {
            const items = mobileMore.filter((i) => groupOf(i) === g.key);
            if (!items.length) return null;
            return (
              <div key={g.key ?? 'sueltos'}>
                {g.label && <div className="more-group">{g.label}</div>}
                {items.map((item) => (
                  <Link key={item.to} to={item.to} className="list-item" onClick={() => setMoreOpen(false)}>
                    <item.icon size={20} />
                    <span className="grow">{item.label}</span>
                    {item.soon && <span className="badge badge-accent">Pronto</span>}
                    {badgeFor(item) > 0 && <span className="count">{badgeFor(item)}</span>}
                  </Link>
                ))}
              </div>
            );
          })}
          <a href="#" className="list-item" onClick={(e) => (e.preventDefault(), setMoreOpen(false), setPhoneOpen(true))}>
            <Smartphone size={20} /> <span className="grow">Sentryx en el celular</span>
          </a>
          <a href="#" className="list-item" onClick={(e) => (e.preventDefault(), setMoreOpen(false), setReportOpen(true))}>
            <LifeBuoy size={20} /> <span className="grow">Reportar un problema</span>
          </a>
          <a href="#" className="list-item" onClick={(e) => (e.preventDefault(), doLogout())}>
            <LogOut size={20} /> <span className="grow">Cerrar sesión</span>
          </a>
        </div>
      </Sheet>

      <Suspense fallback={null}>
        {reportMounted && <ReportProblemSheet open={reportOpen} onClose={() => setReportOpen(false)} />}
        {phoneMounted && <TakeToPhoneSheet open={phoneOpen} onClose={() => setPhoneOpen(false)} />}
        {session && <StorageFullSheet />}
        {session && <TutorialHost />}
      </Suspense>

      <Sheet open={bellOpen} onClose={() => setBellOpen(false)} title="Notificaciones">
        {unreadNotifications > 0 && (
          <button
            className="btn btn-sm btn-ghost"
            style={{ marginBottom: 12 }}
            onClick={() => apiSend('POST', '/notifications/read-all').then(() => qc.invalidateQueries({ queryKey: ['notifications'] }))}
          >
            Marcar todas como leídas
          </button>
        )}
        {notifications.data?.length ? (
          <div className="list card" style={{ overflow: 'hidden' }}>
            {notifications.data.map((n) => (
              <button
                key={n.notificationId}
                className={`list-item ${n.read ? '' : 'unread'}`}
                style={{ background: n.read ? 'transparent' : undefined, border: 0, borderBottom: '1px solid var(--border)', textAlign: 'left', cursor: 'pointer', width: '100%' }}
                onClick={() => openNotification(n)}
              >
                {!n.read && <span className="dot" />}
                <div className="grow">
                  <div className="h3 truncate">{n.Notification.title}</div>
                  <div className="small muted" style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                    {n.Notification.message}
                  </div>
                </div>
                <span className="xs muted">{timeAgo(n.Notification.createdAt)}</span>
              </button>
            ))}
          </div>
        ) : (
          <Empty title="Sin notificaciones" text="Acá vas a ver los avisos de comunicados, mensajes y alertas." icon={<Bell size={36} strokeWidth={1.5} />} />
        )}
      </Sheet>

      <Sheet open={schoolOpen} onClose={() => setSchoolOpen(false)} title="Colegio y nivel">
        <div className="stack">
          {levels.length > 1 && (
            <section className="stack" style={{ gap: 8 }}>
              <h3 className="h3 row"><Layers size={16} /> Nivel</h3>
              <div className="card list" style={{ overflow: 'hidden' }}>
                {[{ id: null as number | null, name: 'Todos los niveles' }, ...levels].map((l) => (
                  <button
                    key={l.id ?? 'all'}
                    className="list-item"
                    style={{ background: 'transparent', border: 0, borderBottom: '1px solid var(--border)', textAlign: 'left', cursor: 'pointer', width: '100%' }}
                    onClick={() => {
                      switchLevel(l.id);
                      setSchoolOpen(false);
                      toast(l.id ? `Viendo ${l.name}` : 'Viendo todos los niveles');
                    }}
                  >
                    <span className="grow h3">{l.name}</span>
                    {levelId === l.id && <Check size={18} color="var(--primary)" />}
                  </button>
                ))}
              </div>
            </section>
          )}
          {schools.length > 1 && (
            <section className="stack" style={{ gap: 8 }}>
              <h3 className="h3">Colegio</h3>
              <div className="card list" style={{ overflow: 'hidden' }}>
                {schools.map((sc) => (
                  <button
                    key={sc.id}
                    className="list-item"
                    style={{ background: 'transparent', border: 0, borderBottom: '1px solid var(--border)', textAlign: 'left', cursor: 'pointer', width: '100%' }}
                    onClick={() => {
                      switchSchool(sc.id);
                      setSchoolOpen(false);
                      navigate('/inicio');
                    }}
                  >
                    {sc.logoUrl ? <img src={sc.logoUrl} alt="" width={28} height={28} style={{ borderRadius: 6, objectFit: 'contain', background: '#fff' }} /> : <Avatar name={sc.name} size="sm" />}
                    <span className="grow h3">{sc.name}</span>
                    {sc.id === session?.school.id && <Check size={18} color="var(--primary)" />}
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
      </Sheet>
    </div>
  );
};
