/** Administración → Ciclo lectivo: crear el ciclo siguiente y la promoción anual masiva. */
import { FormEvent, useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { CalendarPlus, GraduationCap, UserCheck } from 'lucide-react';
import { apiGet, apiSend } from '../../../lib/api';
import { Badge, Card, ErrorBox, Field, Sheet, Skeleton, useToast } from '../../../ui';
import type { Level, Structure, Subject } from '../../../school/types';
import { AddYearButton } from '../../../school/AddLevelYear';
import { yearLabel } from '../../../school/SubjectsEditor';
import { CredentialsSheet, type Credential } from '../../../school/CredentialsSheet';

type Outcome = 'PROMOTED' | 'REPEATS' | 'GRADUATED';
interface PlanDivision { id: number; name: string; levelId: number; levelName: string; gradeYear: number }
interface PromotionPlan {
  fromYear: number;
  toYear: number;
  targetDivisions: PlanDivision[];
  divisions: Array<{
    division: PlanDivision;
    suggestedOutcome: Outcome;
    suggestedTargetId: number | null;
    repeatTargetId: number | null;
    /** OK docente (Inicial y Primario): quién lo da y cuántos alumnos ya lo tienen. */
    proposal: { teacher: string | null; proposed: number; total: number } | null;
    /** Regla de promoción del nivel, en palabras. */
    rule: string | null;
    tracksSubjects: boolean;
    students: Array<{
      id: number;
      firstName: string;
      lastName: string;
      alreadyEnrolledInTarget: boolean;
      suggestedOutcome: Outcome;
      suggestedTargetId: number | null;
      proposal: { outcome: 'PASSES' | 'REPEATS'; note: string | null; by: string | null; at: string } | null;
      evaluation: {
        pending: number;
        heavy: number;
        repeats: boolean;
        reason: string;
        failed: Array<{ subjectId: number; name: string; weeklyHours: number | null; grade: number | string | null; viaPoe: boolean; lowered: boolean }>;
        missing: string[];
        carried: string[];
      } | null;
    }>;
  }>;
}
interface Move { outcome: Outcome; targetDivisionId: number | null }

const OUTCOME_LABELS: Record<Outcome, string> = { PROMOTED: 'Promueve', REPEATS: 'Repite', GRADUATED: 'Egresa' };

/** Alta del ciclo siguiente copiando los cursos (y opcionalmente los docentes) del actual. */
const CreateNextYearCard = ({ currentYear }: { currentYear: number }) => {
  const qc = useQueryClient();
  const toast = useToast();
  const next = currentYear + 1;
  const [form, setForm] = useState({ startDate: `${next}-03-01`, endDate: `${next}-12-20`, copyAssignments: false });
  const create = useMutation({
    mutationFn: () => apiSend<{ divisionsCopied: number }>('POST', '/school/years', { year: next, ...form, makeCurrent: false, copyDivisionsFromCurrent: true }),
    onSuccess: (r) => (toast(`Ciclo ${next} creado con ${r.divisionsCopied} cursos`), qc.invalidateQueries({ queryKey: ['structure'] })),
    onError: (e: Error) => toast(e.message, true),
  });
  return (
    <Card>
      <form className="stack" onSubmit={(e: FormEvent) => (e.preventDefault(), create.mutate())}>
        <h3 className="h3 row"><CalendarPlus size={18} /> Preparar el ciclo {next}</h3>
        <p className="small muted">Se crean los mismos cursos que en {currentYear} y los períodos de evaluación. El ciclo actual sigue siendo {currentYear} hasta que apliques la promoción.</p>
        <div className="grid grid-2">
          <Field label="Inicio de clases"><input className="input" type="date" required value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} /></Field>
          <Field label="Fin de clases"><input className="input" type="date" required value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })} /></Field>
        </div>
        <label className="row small"><input type="checkbox" checked={form.copyAssignments} onChange={(e) => setForm({ ...form, copyAssignments: e.target.checked })} /> Copiar también qué docente da cada materia (dejalo sin tildar si cambian de curso)</label>
        <button className="btn btn-accent" style={{ alignSelf: 'flex-start' }} disabled={create.isPending}>{create.isPending ? 'Creando…' : `Crear ciclo ${next}`}</button>
      </form>
    </Card>
  );
};

/**
 * Cursos del ciclo que viene: salen copiados del actual. Si el colegio abre un año nuevo (6º año, 7º en una técnica,
 * o el que sigue en un nivel que está creciendo), se agrega acá antes de aplicar la promoción: si no, el último
 * año figura como egresado.
 */
const NextCycleCourses = ({ plan, targetYearId, levels, subjects }: { plan: PromotionPlan; targetYearId: number; levels: Level[]; subjects: Subject[] }) => (
  <Card>
    <div className="stack" style={{ gap: 10 }}>
      <div>
        <div className="h3">Cursos del ciclo {plan.toYear}</div>
        <div className="xs muted">Son los mismos que en {plan.fromYear}. Si en {plan.toYear} el colegio abre un año nuevo, agregalo ahora, antes de revisar alumno por alumno: los del último año pasan a promover en vez de egresar y se recalculan las sugerencias.</div>
      </div>
      {levels.map((level) => {
        const courses = plan.targetDivisions.filter((d) => d.levelId === level.id);
        const years = [...new Set(courses.map((d) => d.gradeYear))].filter((y) => y > 0).sort((a, b) => a - b);
        // Cursos sin año asignado (salas importadas): se nombran tal cual.
        const unnumbered = courses.filter((d) => !d.gradeYear).map((d) => d.name);
        return (
          <div key={level.id} className="row-between wrap" style={{ gap: 8 }}>
            <span className="small"><b>{level.name}</b> · {[...years.map((y) => yearLabel(level.type, y)), ...unnumbered].join(' · ') || 'sin cursos'}</span>
            <AddYearButton level={level} divisions={plan.targetDivisions} subjects={subjects} academicYearId={targetYearId} cycle={plan.toYear} />
          </div>
        );
      })}
    </div>
  </Card>
);

/**
 * Plan de promoción: un destino por alumno y aplicación en un paso. La sugerencia sale del OK docente (Inicial y
 * Primario) o de la regla del nivel aplicada a las notas finales y al POE (Secundario); la conducción decide.
 */
const PromotionPlanner = ({ targetYearId, onCredentials, levels, subjects }: { targetYearId: number; onCredentials: (c: Credential[]) => void; levels: Level[]; subjects: Subject[] }) => {
  const qc = useQueryClient();
  const toast = useToast();
  const plan = useQuery({ queryKey: ['promotion-plan', targetYearId], queryFn: () => apiGet<PromotionPlan>(`/school/promotions/plan?targetYearId=${targetYearId}`) });
  const [moves, setMoves] = useState<Record<number, Move>>({});
  const [confirming, setConfirming] = useState(false);
  const [withoutOk, setWithoutOk] = useState(false);

  useEffect(() => {
    if (!plan.data) return;
    const initial: Record<number, Move> = {};
    for (const group of plan.data.divisions)
      for (const student of group.students) if (!student.alreadyEnrolledInTarget) initial[student.id] = { outcome: student.suggestedOutcome, targetDivisionId: student.suggestedTargetId };
    setMoves(initial);
  }, [plan.data]);

  const apply = useMutation({
    mutationFn: () =>
      apiSend<{ promoted: number; repeating: number; graduated: number; skipped: number; pendingSubjects?: number; accounts?: { created: number; skipped: number; credentials: Credential[] } }>('POST', '/school/promotions', {
        targetYearId,
        moves: Object.entries(moves).map(([studentId, move]) => ({ studentId: Number(studentId), ...move })),
        allowMissingProposals: withoutOk,
      }),
    onSuccess: (r) => {
      const acc = r.accounts;
      toast(`Listo: ${r.promoted} promovidos, ${r.repeating} repiten, ${r.graduated} egresados. Ya estás en el ciclo ${plan.data?.toYear}.${r.pendingSubjects ? ` Quedaron ${r.pendingSubjects} ${r.pendingSubjects === 1 ? 'materia pendiente cargada' : 'materias pendientes cargadas'}: asignales docente en Materias pendientes.` : ''}${acc?.created ? ` ${acc.created} ${acc.created === 1 ? 'cuenta de estudiante nueva' : 'cuentas de estudiante nuevas'} (Secundario).` : ''}${acc?.skipped ? ` ${acc.skipped} sin cuenta (sin DNI u otro motivo): crealas desde Alertas → Emails de estudiantes.` : ''}`, !!acc?.skipped);
      // Los que entraron a Secundario estrenan cuenta: las contraseñas se muestran una sola vez.
      if (acc?.credentials.length) onCredentials(acc.credentials);
      setConfirming(false);
      qc.invalidateQueries();
    },
    onError: (e: Error) => (toast(e.message, true), setConfirming(false)),
  });

  const totals = useMemo(() => {
    const values = Object.values(moves);
    return { PROMOTED: values.filter((m) => m.outcome === 'PROMOTED').length, REPEATS: values.filter((m) => m.outcome === 'REPEATS').length, GRADUATED: values.filter((m) => m.outcome === 'GRADUATED').length };
  }, [moves]);
  const missingTarget = Object.values(moves).filter((m) => m.outcome !== 'GRADUATED' && !m.targetDivisionId).length;

  if (plan.isLoading) return <Skeleton count={3} h={120} />;
  if (plan.error) return <ErrorBox error={plan.error} />;
  const p = plan.data!;
  // Alumnos de Inicial y Primario que se van a mover sin que su docente haya dado el OK.
  const pendingOk = p.divisions.filter((g) => g.proposal).map((g) => ({ name: g.division.name, teacher: g.proposal!.teacher, missing: g.students.filter((s) => moves[s.id] && !s.proposal).length })).filter((g) => g.missing > 0);
  const missingOk = pendingOk.reduce((n, g) => n + g.missing, 0);
  // Pasan o egresan adeudando materias: les quedan cargadas como pendientes.
  const owing = p.divisions.flatMap((g) => g.students).filter((s) => moves[s.id] && moves[s.id].outcome !== 'REPEATS' && s.evaluation?.failed.length).length;
  const targetOptions = (
    <>
      <option value="">Curso {p.toYear}…</option>
      {p.targetDivisions.map((d) => <option key={d.id} value={d.id}>{d.levelName} · {d.name}</option>)}
    </>
  );
  const setMove = (studentId: number, patch: Partial<Move>, group: PromotionPlan['divisions'][number]) =>
    setMoves((all) => {
      const current = all[studentId];
      const next = { ...current, ...patch };
      // Al cambiar el resultado, se propone el curso que corresponde (mismo año si repite, el siguiente si promueve).
      if (patch.outcome && !patch.targetDivisionId) next.targetDivisionId = patch.outcome === 'GRADUATED' ? null : patch.outcome === 'REPEATS' ? group.repeatTargetId : group.suggestedTargetId;
      return { ...all, [studentId]: next };
    });

  return (
    <div className="stack">
      <Card>
        <div className="row wrap" style={{ gap: 12 }}>
          <GraduationCap size={22} className="accent" />
          <div className="grow" style={{ minWidth: 200 }}>
            <div className="h3">Promoción {p.fromYear} → {p.toYear}</div>
            <div className="xs muted">Revisá el destino de cada alumno. En Inicial y Primario se propone lo que cargó la docente a cargo; en Secundario, lo que da la regla del nivel con las notas finales y el POE. Vos decidís cada caso.</div>
          </div>
          <div className="row wrap" style={{ gap: 6 }}>
            <Badge tone="ok">{totals.PROMOTED} promueven</Badge>
            <Badge tone="warn">{totals.REPEATS} repiten</Badge>
            <Badge tone="info">{totals.GRADUATED} egresan</Badge>
          </div>
        </div>
      </Card>
      <NextCycleCourses plan={p} targetYearId={targetYearId} levels={levels} subjects={subjects} />
      {p.divisions.filter((g) => g.students.length).map((group) => {
        const repeating = group.students.filter((s) => moves[s.id]?.outcome === 'REPEATS').length;
        return (
          <details key={group.division.id} className="card" style={{ padding: 14 }}>
            <summary className="row-between wrap" style={{ cursor: 'pointer', gap: 8 }}>
              <span className="h3">{group.division.levelName} · {group.division.name}</span>
              <span className="row wrap" style={{ gap: 6 }}>
                {group.proposal && (
                  <Badge tone={group.proposal.proposed === group.proposal.total ? 'ok' : 'warn'}>
                    <UserCheck size={12} /> OK docente {group.proposal.proposed} de {group.proposal.total}
                  </Badge>
                )}
                {repeating > 0 && <Badge tone="warn">{repeating} {repeating === 1 ? 'repite' : 'repiten'}</Badge>}
                <span className="xs muted">
                  {group.students.length} alumnos → {group.suggestedOutcome === 'GRADUATED' ? 'egresan' : p.targetDivisions.find((d) => d.id === group.suggestedTargetId)?.name ?? 'sin curso sugerido'}
                </span>
              </span>
            </summary>
            <div className="stack" style={{ gap: 6, marginTop: 10 }}>
              {group.proposal && (
                <div className="xs muted">
                  {group.proposal.teacher ? <>Docente a cargo: <b>{group.proposal.teacher}</b>.</> : <>Este curso no tiene docente a cargo designada.</>}{' '}
                  {group.proposal.proposed < group.proposal.total && <Link to={`/promocion/${group.division.id}`}>Ver o cargar el OK docente</Link>}
                </div>
              )}
              {group.rule && <div className="xs muted">Regla del nivel: {group.rule}</div>}
              {group.tracksSubjects && !group.rule && <div className="xs muted">Este nivel no tiene regla de promoción: se muestra qué adeuda cada uno, sin sugerir quién repite. Se configura en Calificaciones.</div>}
              <label className="row xs muted" style={{ gap: 6 }}>
                Mover a todos a
                <select
                  className="select"
                  style={{ maxWidth: 240 }}
                  value=""
                  onChange={(e) => {
                    const targetDivisionId = Number(e.target.value);
                    if (targetDivisionId) setMoves((all) => ({ ...all, ...Object.fromEntries(group.students.filter((s) => all[s.id]).map((s) => [s.id, { outcome: all[s.id].outcome === 'GRADUATED' ? 'PROMOTED' : all[s.id].outcome, targetDivisionId }])) }));
                  }}
                >
                  {targetOptions}
                </select>
              </label>
              {group.students.map((student) => {
                const move = moves[student.id];
                const ev = student.evaluation;
                const differs = !!move && ((student.proposal && (student.proposal.outcome === 'REPEATS') !== (move.outcome === 'REPEATS')) || (!student.proposal && !!ev && !!group.rule && ev.repeats !== (move.outcome === 'REPEATS')));
                return (
                  <div key={student.id} className="stack" style={{ gap: 4, borderTop: '1px solid var(--border)', paddingTop: 6 }}>
                    <div className="row wrap" style={{ gap: 6 }}>
                      <span className="small grow" style={{ minWidth: 160 }}>{student.lastName}, {student.firstName}</span>
                      {!move ? (
                        <Badge>Ya inscripto en {p.toYear}</Badge>
                      ) : (
                        <>
                          <select className="select" style={{ width: 120 }} value={move.outcome} onChange={(e) => setMove(student.id, { outcome: e.target.value as Outcome }, group)}>
                            {(Object.keys(OUTCOME_LABELS) as Outcome[]).map((o) => <option key={o} value={o}>{OUTCOME_LABELS[o]}</option>)}
                          </select>
                          {move.outcome !== 'GRADUATED' && (
                            <select className="select" style={{ width: 200 }} value={move.targetDivisionId ?? ''} onChange={(e) => setMove(student.id, { targetDivisionId: e.target.value ? Number(e.target.value) : null }, group)}>
                              {targetOptions}
                            </select>
                          )}
                        </>
                      )}
                    </div>
                    {student.proposal && (
                      <div className="xs muted">
                        <UserCheck size={12} /> {student.proposal.by ?? 'La docente'} propuso: <b>{student.proposal.outcome === 'REPEATS' ? 'Repite' : group.suggestedOutcome === 'GRADUATED' ? 'Egresa' : 'Promueve'}</b>
                        {student.proposal.note && <> · «{student.proposal.note}»</>}
                      </div>
                    )}
                    {group.proposal && !student.proposal && move && <div className="xs" style={{ color: 'var(--warn)' }}>Sin OK docente todavía.</div>}
                    {ev && (ev.pending > 0 || ev.missing.length > 0) && (
                      <div className="xs muted">
                        {ev.pending > 0 && (
                          <>
                            <b>{ev.reason}</b>{' '}
                            {[...ev.failed.map((f) => `${f.name}${f.weeklyHours ? ` (${f.weeklyHours} h)` : ''}${f.viaPoe ? ', no aprobó el POE' : f.grade !== null ? `, final ${f.grade}` : ''}`), ...ev.carried.map((name) => `${name} (pendiente de antes)`)].join(' · ')}
                          </>
                        )}
                        {ev.missing.length > 0 && <> {ev.pending > 0 && '· '}Sin nota final: {ev.missing.join(', ')}.</>}
                      </div>
                    )}
                    {differs && <div className="xs" style={{ color: 'var(--warn)' }}>Distinto de lo sugerido: queda registrado como decisión de la conducción.</div>}
                  </div>
                );
              })}
            </div>
          </details>
        );
      })}
      {missingTarget > 0 && <div className="alert alert-danger small">{missingTarget} alumnos no tienen curso de destino.</div>}
      {missingOk > 0 && (
        <div className="alert alert-warn small">
          <div className="stack" style={{ gap: 6 }}>
            <div>
              <b>Falta el OK docente de {missingOk} {missingOk === 1 ? 'alumno' : 'alumnos'}:</b> {pendingOk.map((g) => `${g.name} (${g.missing}${g.teacher ? `, ${g.teacher}` : ', sin docente a cargo'})`).join(' · ')}.
              {' '}Lo carga la docente a cargo en <Link to="/promocion">Cierre de año</Link>.
            </div>
            <label className="row" style={{ gap: 8 }}>
              <input type="checkbox" checked={withoutOk} onChange={(e) => setWithoutOk(e.target.checked)} />
              Aplicar igual sin ese OK (queda registrado en la auditoría)
            </label>
          </div>
        </div>
      )}
      <button className="btn btn-accent" disabled={!Object.keys(moves).length || missingTarget > 0 || (missingOk > 0 && !withoutOk)} onClick={() => setConfirming(true)}>Aplicar promoción y pasar al ciclo {p.toYear}</button>

      <Sheet open={confirming} onClose={() => setConfirming(false)} title={`Pasar al ciclo ${p.toYear}`}>
        <div className="stack">
          <p className="small">
            Se inscribe a {totals.PROMOTED + totals.REPEATS} alumnos en sus cursos de {p.toYear} ({totals.REPEATS} repitiendo) y {totals.GRADUATED} quedan como egresados. El ciclo {p.toYear} pasa a ser el actual
            para toda la escuela. Las notas y la asistencia de {p.fromYear} quedan guardadas como historial.
          </p>
          {owing > 0 && <p className="xs muted">{owing} {owing === 1 ? 'estudiante pasa adeudando materias: le quedan' : 'estudiantes pasan adeudando materias: les quedan'} cargadas como pendientes en el legajo, para asignarles docente y registrar cómo las recuperan.</p>}
          {missingOk > 0 && <p className="xs muted">Se aplica sin el OK docente de {missingOk} {missingOk === 1 ? 'alumno' : 'alumnos'}.</p>}
          <p className="xs muted">Los que pasan a Secundario reciben su cuenta de estudiante (ingresan con su DNI): al terminar te mostramos las contraseñas para entregárselas.</p>
          <div className="row">
            <button className="btn btn-ghost grow" onClick={() => setConfirming(false)}>Cancelar</button>
            <button className="btn btn-accent grow" disabled={apply.isPending} onClick={() => apply.mutate()}>{apply.isPending ? 'Aplicando…' : 'Confirmar'}</button>
          </div>
        </div>
      </Sheet>
    </div>
  );
};

export const AcademicYearTab = () => {
  // Vive acá y no en el planificador: al aplicar la promoción el ciclo cambia y el planificador desaparece.
  const [creds, setCreds] = useState<Credential[]>([]);
  const structure = useQuery({ queryKey: ['structure'], queryFn: () => apiGet<Structure>('/school/structure') });
  if (structure.isLoading) return <Skeleton count={2} h={120} />;
  if (structure.error) return <ErrorBox error={structure.error} />;
  const years = structure.data!.years;
  const current = years.find((y) => y.isCurrent);
  if (!current) return <ErrorBox error={new Error('No hay un ciclo lectivo marcado como actual.')} />;
  const nextYear = years.filter((y) => y.year > current.year).sort((a, b) => a.year - b.year)[0];
  return (
    <div className="stack-lg">
      <p className="small muted">Ciclo actual: <b>{current.year}</b>. Para cerrar el año: 1) las docentes de Inicial y Primario dan su OK en <Link to="/promocion">Cierre de año</Link>, 2) preparás el ciclo siguiente, 3) revisás quién promueve, repite o egresa, 4) aplicás.</p>
      {nextYear ? <PromotionPlanner targetYearId={nextYear.id} onCredentials={setCreds} levels={structure.data!.levels} subjects={structure.data!.subjects} /> : <CreateNextYearCard currentYear={current.year} />}
      <CredentialsSheet items={creds} onClose={() => setCreds([])} title="Cuentas de estudiantes nuevas" />
    </div>
  );
};
