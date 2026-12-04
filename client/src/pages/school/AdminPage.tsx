/** Administración del colegio: cada pestaña está en pages/school/admin/. */
import { Suspense, lazy, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useSchool } from '../../school/SchoolContext';
import { PageHeader, Spinner, Tabs } from '../../ui';
import { Entity, Action } from '../../school/permissions';

// Cada pestaña se descarga recién cuando se abre: entrar a Administración no baja las diez juntas.
const InstitutionTab = lazy(() => import('./admin/InstitutionTab').then((m) => ({ default: m.InstitutionTab })));
const StructureTab = lazy(() => import('./admin/StructureTab').then((m) => ({ default: m.StructureTab })));
const GradingTab = lazy(() => import('./admin/GradingTab').then((m) => ({ default: m.GradingTab })));
const ReportCardTab = lazy(() => import('./admin/ReportCardTab').then((m) => ({ default: m.ReportCardTab })));
const StaffTab = lazy(() => import('./admin/StaffTab').then((m) => ({ default: m.StaffTab })));
const StudentsAdminTab = lazy(() => import('./admin/StudentsAdminTab').then((m) => ({ default: m.StudentsAdminTab })));
const AcademicYearTab = lazy(() => import('./admin/AcademicYearTab').then((m) => ({ default: m.AcademicYearTab })));
const AuditTab = lazy(() => import('./admin/AuditTab').then((m) => ({ default: m.AuditTab })));
const TimetableTab = lazy(() => import('./admin/TimetableTab').then((m) => ({ default: m.TimetableTab })));
const RolesMatrix = lazy(() => import('../../school/RolesMatrix').then((m) => ({ default: m.RolesMatrix })));

export default function AdminPage() {
  const { can } = useSchool();
  const tabs = [
    ...(can(Entity.SCHOOL, Action.UPDATE) ? [{ value: 'school' as const, label: 'Institución' }, { value: 'structure' as const, label: 'Estructura' }] : []),
    // La conducción de un nivel (Rectoría, Dirección…) configura la calificación de su nivel aunque no edite la estructura.
    ...(can(Entity.GRADING_PERIODS, Action.UPDATE) ? [{ value: 'grading' as const, label: 'Calificaciones' }, { value: 'timetable' as const, label: 'Horarios' }] : []),
    // El boletín lo arman la conducción y Secretaría.
    ...(can(Entity.REPORT_CARDS, Action.UPDATE) ? [{ value: 'reportcard' as const, label: 'Boletín' }] : []),
    ...(can(Entity.SCHOOL, Action.UPDATE) ? [{ value: 'year' as const, label: 'Ciclo lectivo' }] : []),
    ...(can(Entity.USERS, Action.UPDATE) ? [{ value: 'staff' as const, label: 'Personal' }, { value: 'students' as const, label: 'Alumnos y familias' }] : []),
    { value: 'roles' as const, label: 'Roles y permisos' },
    ...(can(Entity.AUDIT_LOG, Action.READ) ? [{ value: 'audit' as const, label: 'Auditoría' }] : []),
  ];
  const [params] = useSearchParams();
  const alias: Record<string, string> = { boletin: 'reportcard', boletines: 'reportcard', calificaciones: 'grading', horarios: 'timetable', estructura: 'structure', personal: 'staff', alumnos: 'students', ciclo: 'year', auditoria: 'audit' };
  const wanted = alias[params.get('tab') ?? ''] ?? params.get('tab');
  const initial = tabs.find((t) => t.value === wanted)?.value;
  const [tab, setTab] = useState<(typeof tabs)[number]['value']>(initial ?? tabs[0]?.value ?? 'staff');
  return (
    <div className="stack-lg">
      <PageHeader title="Administración" subtitle="Estructura escolar, personal, alumnos y familias." />
      <Tabs value={tab} onChange={setTab} items={tabs} />
      <Suspense fallback={<Spinner center />}>
        {tab === 'school' && <InstitutionTab />}
        {tab === 'structure' && <StructureTab />}
        {tab === 'grading' && <GradingTab />}
        {tab === 'reportcard' && <ReportCardTab />}
        {tab === 'timetable' && <TimetableTab />}
        {tab === 'year' && <AcademicYearTab />}
        {tab === 'staff' && <StaffTab />}
        {tab === 'students' && <StudentsAdminTab />}
        {tab === 'roles' && <RolesMatrix />}
        {tab === 'audit' && <AuditTab />}
      </Suspense>
    </div>
  );
}
