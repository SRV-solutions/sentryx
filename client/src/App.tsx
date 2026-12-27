import { lazy, Suspense, ReactNode, useEffect, useState } from 'react';
import { Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './context/AuthContext';
import { useSchool } from './school/SchoolContext';
import { AppShell } from './app/AppShell';
import { Spinner } from './ui';
import type { PermissionPair } from './school/permissions';
import { Entity, Action } from './school/permissions';
import { isEmbedded, tellApp } from './lib/embedded';

// --- Escuela (chunks livianos, sin MUI) ---
const LoginPage = lazy(() => import('./pages/auth/LoginPage'));
const ForcePasswordChange = lazy(() => import('./pages/auth/ForcePasswordChange'));
const HomePage = lazy(() => import('./pages/school/HomePage'));
const AnnouncementsPage = lazy(() => import('./pages/school/AnnouncementsPage'));
const AnnouncementDetailPage = lazy(() => import('./pages/school/AnnouncementDetailPage'));
const AnnouncementComposePage = lazy(() => import('./pages/school/AnnouncementComposePage'));
const ThreadPage = lazy(() => import('./pages/school/ThreadPage'));
const FamilyPage = lazy(() => import('./pages/school/FamilyPage'));
const StudentPage = lazy(() => import('./pages/school/StudentPage'));
const CollectionsPage = lazy(() => import('./pages/school/CollectionsPage'));
const PaymentsPage = lazy(() => import('./pages/school/PaymentsPage'));
const ConsentsPage = lazy(() => import('./pages/school/ConsentsPage'));
const ConsentDetailPage = lazy(() => import('./pages/school/ConsentDetailPage'));
const CertificatePrintPage = lazy(() => import('./pages/school/CertificatePrintPage'));
const VerifyCertificatePage = lazy(() => import('./pages/VerifyCertificatePage'));
const StudentsPage = lazy(() => import('./pages/school/StudentsPage'));
const SubjectsPage = lazy(() => import('./pages/school/SubjectsPage'));
const GradeSheetPage = lazy(() => import('./pages/school/GradeSheetPage'));
const DivisionStatusPage = lazy(() => import('./pages/school/DivisionStatusPage'));
const AttendancePage = lazy(() => import('./pages/school/AttendancePage'));
const AlertsPage = lazy(() => import('./pages/school/AlertsPage'));
const StatsPage = lazy(() => import('./pages/school/StatsPage'));
const HelpPage = lazy(() => import('./pages/school/HelpPage'));
const AdminPage = lazy(() => import('./pages/school/AdminPage'));
const ReportCardPrintPage = lazy(() => import('./pages/school/ReportCardPrintPage'));
const ReportCardArchivePage = lazy(() => import('./pages/school/ReportCardArchivePage'));
const DivisionReportCardsPage = lazy(() => import('./pages/school/DivisionReportCardsPage'));
const IndicatorSheetPage = lazy(() => import('./pages/school/IndicatorSheetPage'));
const PoePage = lazy(() => import('./pages/school/PoePage'));
const PoeSheetPage = lazy(() => import('./pages/school/PoeSheetPage'));
const PoeSheetPrintPage = lazy(() => import('./pages/school/PoeSheetPrintPage'));
const PoeCardsPage = lazy(() => import('./pages/school/PoeCardsPage'));
const PromotionOkPage = lazy(() => import('./pages/school/PromotionOkPage'));
const PromotionOkCoursePage = lazy(() => import('./pages/school/PromotionOkCoursePage'));
const PendingSubjectsPage = lazy(() => import('./pages/school/PendingSubjectsPage'));
const ClassroomsPage = lazy(() => import('./pages/school/ClassroomsPage'));
const ClassroomPage = lazy(() => import('./pages/school/ClassroomPage'));
const FilesPage = lazy(() => import('./pages/school/FilesPage'));
const ProfilePage = lazy(() => import('./pages/school/ProfilePage'));
const PeoplePage = lazy(() => import('./pages/school/PeoplePage'));
const PersonPage = lazy(() => import('./pages/school/PersonPage'));
const ChannelsPage = lazy(() => import('./pages/school/ChannelsPage'));
const ChannelPage = lazy(() => import('./pages/school/ChannelPage'));
const BillingPage = lazy(() => import('./pages/school/BillingPage'));
// --- Planes y funciones por plan ---
const PlansPage = lazy(() => import('./pages/school/PlansPage'));
const MyRecordPage = lazy(() => import('./pages/school/MyRecordPage'));
const StaffAdminPage = lazy(() => import('./pages/school/StaffAdminPage'));
const CalendarPage = lazy(() => import('./pages/school/CalendarPage'));
const EventPage = lazy(() => import('./pages/school/EventPage'));
const ProgramsPage = lazy(() => import('./pages/school/ProgramsPage'));
const ProgramPage = lazy(() => import('./pages/school/ProgramPage'));
const QuizzesPage = lazy(() => import('./pages/school/QuizzesPage'));
const QuizEditorPage = lazy(() => import('./pages/school/QuizEditorPage'));
const LiveHostPage = lazy(() => import('./pages/school/LiveHostPage'));
const QuizHomeworkPage = lazy(() => import('./pages/school/QuizHomeworkPage'));
const QuizResultsPage = lazy(() => import('./pages/school/QuizResultsPage'));
const PlayPage = lazy(() => import('./pages/PlayPage'));
const PrivacyPage = lazy(() => import('./pages/LegalPages').then((m) => ({ default: m.PrivacyPage })));
const DeleteAccountPage = lazy(() => import('./pages/LegalPages').then((m) => ({ default: m.DeleteAccountPage })));

// --- Recupero de contraseña y plataforma ---
const ForgotPasswordPage = lazy(() => import('./pages/auth/ForgotPasswordPage'));
const ResetPasswordPage = lazy(() => import('./pages/auth/ResetPasswordPage'));
const PlatformSchoolsPage = lazy(() => import('./pages/platform/PlatformSchoolsPage'));
const PlatformBillingPage = lazy(() => import('./pages/platform/PlatformBillingPage'));
const PlatformArcaPage = lazy(() => import('./pages/platform/PlatformArcaPage'));
const FiscalPrintPage = lazy(() => import('./pages/school/FiscalPrintPage'));
const PlatformSupportPage = lazy(() => import('./pages/platform/PlatformSupportPage'));
const PlatformAuditPage = lazy(() => import('./pages/platform/PlatformAuditPage'));
const PlatformTeamPage = lazy(() => import('./pages/platform/PlatformTeamPage'));
const NoSchoolPage = lazy(() => import('./pages/auth/NoSchoolPage'));
const NotFound = lazy(() => import('./pages/NotFound.jsx'));

const RequireAuth = () => {
  const { user } = useAuth();
  const location = useLocation();
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  if (user.userData.mustChangePassword) return <Navigate to="/cambiar-clave" replace />;
  return <Outlet />;
};

const Shell = () => (
  <AppShell>
    <Suspense fallback={<Spinner center />}>
      <Outlet />
    </Suspense>
  </AppShell>
);

/** Protege por permiso escolar; si falta, vuelve al inicio (sin cerrar sesión). */
const Need = ({ perm, any, children }: { perm?: PermissionPair; any?: PermissionPair[]; children: ReactNode }) => {
  const { can, loading } = useSchool();
  if (loading) return <Spinner center />;
  const ok = perm ? can(...perm) : any ? any.some((pair) => can(...pair)) : true;
  return ok ? <>{children}</> : <Navigate to="/inicio" replace />;
};

const RequireSuperAdmin = ({ children }: { children: ReactNode }) => {
  const { isSuperAdmin } = useAuth();
  return isSuperAdmin ? <>{children}</> : <Navigate to="/" replace />;
};

/** Comunicados y mensajes son lo mismo: las direcciones viejas (notificaciones, enlaces guardados) llevan a Comunicados. */
const LegacyMessages = () => <Navigate to="/comunicados?tab=conversaciones" replace />;
const LegacyNewMessage = () => {
  const { search } = useLocation();
  return <Navigate to={`/comunicados/nuevo${search}`} replace />;
};

/** "Mi perfil" del estudiante: su ficha (materias, notas, asistencia, convivencia). */
const MyStudentProfile = () => {
  const { session, loading } = useSchool();
  if (loading) return <Spinner center />;
  return <Navigate to={session?.self ? `/familia/${session.self.studentId}` : '/perfil/me'} replace />;
};

/** Destino inicial según el tipo de usuario. */
const Landing = () => {
  const { session, loading, noSchool } = useSchool();
  const { isSuperAdmin } = useAuth();
  if (loading) return <Spinner center />;
  if (session) return <Navigate to="/inicio" replace />;
  if (noSchool) return <Navigate to={isSuperAdmin ? '/plataforma' : '/sin-colegio'} replace />;
  return <Spinner center />;
};

/**
 * Pantalla de ingreso. Con una sesión abierta se va al inicio, salvo que el enlace traiga usuario y contraseña
 * (QR o enlace de una cuenta, ej: los usuarios de un colegio demo): ahí se muestra el ingreso para cambiar de cuenta.
 */
const LoginRoute = () => {
  const { user } = useAuth();
  const [switching] = useState(() => /(^#|&)u=/.test(window.location.hash));
  // Dentro de la app movil no se ingresa por aca: se le avisa que la sesion termino y la app vuelve a su propio ingreso.
  useEffect(() => {
    if (!user && isEmbedded()) tellApp({ type: 'session-ended' });
  }, [user]);
  return user && !switching ? <Navigate to="/" replace /> : <LoginPage />;
};

export default function App() {
  const { user } = useAuth();
  return (
    <Suspense fallback={<Spinner center />}>
      <Routes>
        <Route path="/login" element={<LoginRoute />} />
        <Route path="/c/:slug" element={<LoginRoute />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        {/* Juego en vivo: los alumnos entran con PIN, sin cuenta. */}
        <Route path="/jugar" element={<PlayPage />} />
        {/* Verificación pública de constancias (QR impreso en la constancia). */}
        <Route path="/verificar" element={<VerifyCertificatePage />} />
        <Route path="/verificar/:code" element={<VerifyCertificatePage />} />
        {/* Paginas publicas que piden las tiendas de aplicaciones. */}
        <Route path="/privacidad" element={<PrivacyPage />} />
        <Route path="/eliminar-cuenta" element={<DeleteAccountPage />} />
        <Route path="/cambiar-clave" element={user ? <ForcePasswordChange /> : <Navigate to="/login" replace />} />

        <Route element={<RequireAuth />}>
          <Route element={<Shell />}>
            <Route index element={<Landing />} />
            <Route path="/inicio" element={<HomePage />} />
            <Route path="/comunicados" element={<AnnouncementsPage />} />
            {/* Todos pueden enviar: el personal a su alcance; familias y estudiantes a sus contactos (docentes, preceptoría…). */}
            <Route path="/comunicados/nuevo" element={<AnnouncementComposePage />} />
            <Route path="/comunicados/:id/editar" element={<Need perm={[Entity.ANNOUNCEMENTS, Action.CREATE]}><AnnouncementComposePage /></Need>} />
            <Route path="/comunicados/:id" element={<AnnouncementDetailPage />} />
            <Route path="/mensajes" element={<LegacyMessages />} />
            <Route path="/mensajes/nuevo" element={<LegacyNewMessage />} />
            <Route path="/mensajes/:id" element={<ThreadPage />} />
            <Route path="/aulas" element={<ClassroomsPage />} />
            <Route path="/aulas/:id" element={<ClassroomPage />} />
            <Route path="/archivos" element={<FilesPage />} />
            <Route path="/familia" element={<FamilyPage />} />
            <Route path="/familia/:id" element={<StudentPage />} />
            <Route path="/mi-perfil" element={<MyStudentProfile />} />
            <Route path="/boletin/:id" element={<ReportCardPrintPage />} />
            <Route path="/boletines" element={<Need perm={[Entity.GRADES, Action.READ]}><ReportCardArchivePage /></Need>} />
            <Route path="/boletines/curso/:divisionId" element={<Need perm={[Entity.GRADES, Action.READ]}><DivisionReportCardsPage /></Need>} />
            <Route path="/alumnos" element={<Need perm={[Entity.USERS, Action.READ]}><StudentsPage /></Need>} />
            <Route path="/alumnos/:id" element={<Need perm={[Entity.USERS, Action.READ]}><StudentPage /></Need>} />
            <Route path="/division/:id" element={<Need perm={[Entity.GRADES, Action.READ]}><DivisionStatusPage /></Need>} />
            <Route path="/materias" element={<Need any={[[Entity.GRADES, Action.UPDATE], [Entity.GRADES, Action.READ]]}><SubjectsPage /></Need>} />
            <Route path="/materias/:divisionId/:subjectId" element={<Need any={[[Entity.GRADES, Action.UPDATE], [Entity.GRADES, Action.READ]]}><GradeSheetPage /></Need>} />
            <Route path="/materias/:divisionId/:subjectId/criterios" element={<Need any={[[Entity.GRADES, Action.UPDATE], [Entity.GRADES, Action.READ]]}><IndicatorSheetPage /></Need>} />
            {/* POE (diciembre y febrero): planilla por materia y fichas volantes. */}
            <Route path="/poe" element={<Need any={[[Entity.GRADES, Action.UPDATE], [Entity.GRADES, Action.READ]]}><PoePage /></Need>} />
            <Route path="/poe/fichas/:divisionId" element={<Need perm={[Entity.GRADES, Action.READ]}><PoeCardsPage /></Need>} />
            <Route path="/materias/:divisionId/:subjectId/poe" element={<Need any={[[Entity.GRADES, Action.UPDATE], [Entity.GRADES, Action.READ]]}><PoeSheetPage /></Need>} />
            <Route path="/materias/:divisionId/:subjectId/poe/imprimir" element={<Need any={[[Entity.GRADES, Action.UPDATE], [Entity.GRADES, Action.READ]]}><PoeSheetPrintPage /></Need>} />
            {/* Cierre de año: OK docente de promoción (Inicial y Primario) y materias pendientes. El servidor acota qué ve cada uno. */}
            <Route path="/promocion" element={<Need any={[[Entity.GRADES, Action.UPDATE], [Entity.GRADES, Action.READ]]}><PromotionOkPage /></Need>} />
            <Route path="/promocion/:divisionId" element={<Need any={[[Entity.GRADES, Action.UPDATE], [Entity.GRADES, Action.READ]]}><PromotionOkCoursePage /></Need>} />
            <Route path="/pendientes" element={<Need any={[[Entity.GRADES, Action.UPDATE], [Entity.GRADES, Action.READ]]}><PendingSubjectsPage /></Need>} />
            <Route path="/valoraciones/:divisionId" element={<Need any={[[Entity.GRADES, Action.UPDATE], [Entity.GRADES, Action.READ]]}><IndicatorSheetPage /></Need>} />
            <Route path="/asistencia" element={<Need perm={[Entity.ATTENDANCE, Action.UPDATE]}><AttendancePage /></Need>} />
            <Route path="/estadisticas" element={<Need any={[[Entity.ATTENDANCE, Action.READ], [Entity.GRADES, Action.READ]]}><StatsPage /></Need>} />
            <Route path="/ayuda" element={<HelpPage />} />
            <Route path="/alertas" element={<Need perm={[Entity.ALERTS, Action.READ]}><AlertsPage /></Need>} />
            <Route path="/admin" element={<Need any={[[Entity.SCHOOL, Action.UPDATE], [Entity.USERS, Action.UPDATE], [Entity.REPORT_CARDS, Action.UPDATE]]}><AdminPage /></Need>} />
            <Route path="/personas" element={<Need perm={[Entity.USERS, Action.READ]}><PeoplePage /></Need>} />
            <Route path="/cobros" element={<CollectionsPage />} />
            <Route path="/pagos" element={<PaymentsPage />} />
            <Route path="/conformidades" element={<ConsentsPage />} />
            <Route path="/conformidades/:id" element={<Need perm={[Entity.CONSENTS, Action.READ]}><ConsentDetailPage /></Need>} />
            <Route path="/constancia/:code" element={<CertificatePrintPage />} />
            <Route path="/facturas/:id" element={<FiscalPrintPage />} />
            <Route path="/personas/:id" element={<PersonPage />} />
            <Route path="/perfil/me" element={<ProfilePage />} />
            <Route path="/canales" element={<ChannelsPage />} />
            <Route path="/canales/:id" element={<ChannelPage />} />
            <Route path="/facturacion" element={<Need perm={[Entity.BILLING, Action.READ]}><BillingPage /></Need>} />
            <Route path="/planes" element={<Need perm={[Entity.PLANS, Action.READ]}><PlansPage /></Need>} />
            <Route path="/mi-legajo" element={<MyRecordPage />} />
            <Route path="/personal" element={<Need any={[[Entity.STAFF_RECORDS, Action.READ], [Entity.PAYROLL, Action.READ]]}><StaffAdminPage /></Need>} />
            <Route path="/calendario" element={<CalendarPage />} />
            <Route path="/calendario/:id" element={<EventPage />} />
            <Route path="/programas" element={<ProgramsPage />} />
            <Route path="/programas/:id" element={<ProgramPage />} />
            <Route path="/juegos" element={<QuizzesPage />} />
            <Route path="/juegos/nuevo" element={<Need perm={[Entity.QUIZZES, Action.CREATE]}><QuizEditorPage /></Need>} />
            <Route path="/juegos/en-vivo/:id" element={<Need perm={[Entity.QUIZZES, Action.CREATE]}><LiveHostPage /></Need>} />
            <Route path="/juegos/tarea/:id" element={<QuizHomeworkPage />} />
            <Route path="/juegos/resultados/:id" element={<Need perm={[Entity.QUIZZES, Action.CREATE]}><QuizResultsPage /></Need>} />
            <Route path="/juegos/:id" element={<Need perm={[Entity.QUIZZES, Action.CREATE]}><QuizEditorPage /></Need>} />

            <Route path="/sin-colegio" element={<NoSchoolPage />} />
            <Route path="/plataforma" element={<RequireSuperAdmin><PlatformSchoolsPage /></RequireSuperAdmin>} />
            <Route path="/plataforma/facturacion" element={<RequireSuperAdmin><PlatformBillingPage /></RequireSuperAdmin>} />
            <Route path="/plataforma/arca" element={<RequireSuperAdmin><PlatformArcaPage /></RequireSuperAdmin>} />
            <Route path="/plataforma/facturas/:id" element={<RequireSuperAdmin><FiscalPrintPage platform /></RequireSuperAdmin>} />
            <Route path="/plataforma/reportes" element={<RequireSuperAdmin><PlatformSupportPage /></RequireSuperAdmin>} />
            <Route path="/plataforma/auditoria" element={<RequireSuperAdmin><PlatformAuditPage /></RequireSuperAdmin>} />
            <Route path="/plataforma/equipo" element={<RequireSuperAdmin><PlatformTeamPage /></RequireSuperAdmin>} />
          </Route>
        </Route>
        <Route path="*" element={<NotFound />} />
      </Routes>
    </Suspense>
  );
}
