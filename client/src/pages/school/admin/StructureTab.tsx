/** Administración → Estructura. */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, X } from 'lucide-react';
import { apiGet, apiSend } from '../../../lib/api';
import { Card, ErrorBox, Skeleton, useToast, Chips } from '../../../ui';
import { type Structure } from '../../../school/types';
import type { StaffRow } from './StaffTab';
import { DefaultStructureCard, EditDivisionButton } from './AcademicSetupCards';
import { SubjectsEditor, subjectsForDivision, levelYears, yearLabel } from '../../../school/SubjectsEditor';
import { AddYearButton, YearSelect, yearOptions } from '../../../school/AddLevelYear';

export const StructureTab = () => {
  const qc = useQueryClient();
  const toast = useToast();
  const s = useQuery({ queryKey: ['structure'], queryFn: () => apiGet<Structure>('/school/structure') });
  const staff = useQuery({ queryKey: ['staff'], queryFn: () => apiGet<StaffRow[]>('/school/staff') });
  const [levelId, setLevelId] = useState<number | null>(null);
  const [newDivision, setNewDivision] = useState({ name: '', gradeYear: 1, shift: 'Mañana' });

  const level = s.data?.levels.find((l) => l.id === (levelId ?? s.data?.levels[0]?.id));
  const refresh = () => qc.invalidateQueries({ queryKey: ['structure'] });
  const onErr = (e: Error) => toast(e.message, true);

  // Año del curso nuevo: el elegido si vale para este nivel; si no, el último año que ya tiene.
  const levelOptions = level ? yearOptions(level.type) : [];
  const levelYearList = level && s.data ? levelYears(s.data, level.id).filter((y) => y > 0) : [];
  const newYear = levelOptions.includes(newDivision.gradeYear) ? newDivision.gradeYear : levelYearList[levelYearList.length - 1] ?? levelOptions[0] ?? 1;
  const createDivision = useMutation({ mutationFn: () => apiSend('POST', '/school/divisions', { levelId: level!.id, ...newDivision, gradeYear: newYear }), onSuccess: () => (refresh(), setNewDivision({ ...newDivision, name: '' }), toast('División creada')), onError: onErr });
  const assign = useMutation({ mutationFn: (b: { divisionId: number; subjectId: number; teacherId: number }) => apiSend('POST', '/school/assignments', b), onSuccess: refresh, onError: onErr });
  const unassign = useMutation({ mutationFn: (id: number) => apiSend('DELETE', `/school/assignments/${id}`), onSuccess: refresh, onError: onErr });

  if (s.error) return <ErrorBox error={s.error} />;
  if (!s.data || !level) return <Skeleton count={4} h={90} />;
  const divisions = s.data.divisions.filter((d) => d.levelId === level.id);
  const subjects = s.data.subjects.filter((x) => x.levelId === level.id);
  // Cursos que llegaron sin año (salas importadas): se avisa, y se corrige editando el curso.
  const withoutYear = divisions.filter((d) => !d.gradeYear).length;
  const teachers = staff.data?.filter((m) => m.role === 'DOCENTE' && m.active) ?? [];

  return (
    <div className="stack-lg">
      <DefaultStructureCard structure={s.data} />
      <p className="small muted">El modo de calificación, la escala y los períodos de cada nivel se configuran en la pestaña <b>Calificaciones</b>.</p>
      <Chips value={level.id} onChange={setLevelId} items={s.data.levels.map((l) => ({ value: l.id, label: l.name }))} />

      <section className="card card-pad row-between wrap" style={{ gap: 12 }}>
        <div className="grow" style={{ minWidth: 220 }}>
          <div className="h3">{level.name}: {[...levelYearList.map((y) => yearLabel(level.type, y)), ...(withoutYear ? [`${withoutYear} ${withoutYear === 1 ? 'curso' : 'cursos'} sin ${level.type === 'INICIAL' ? 'sala asignada' : 'año asignado'}`] : [])].join(' · ') || 'todavía sin cursos'}</div>
          <div className="xs muted">{level.type === 'INICIAL' ? 'Si el colegio abre otra sala, agregala acá.' : 'Si el nivel tiene más años (6º o 7º en Provincia de Buenos Aires y en las técnicas) o el colegio abre uno nuevo, agregalo acá: se crean sus cursos y sus materias.'}</div>
        </div>
        <AddYearButton key={level.id} level={level} divisions={s.data.divisions} subjects={s.data.subjects} />
      </section>

      <SubjectsEditor key={level.id} level={level} structure={s.data} />

      <section className="stack">
        <h2 className="h2">Divisiones y docentes</h2>
        <p className="small muted">También podés asignar docentes desde <b>Materias → Asignar docentes</b> o desde <b>Personal → Editar → Materias</b>.</p>
        <form className="row wrap" onSubmit={(e) => (e.preventDefault(), newDivision.name && createDivision.mutate())}>
          <input className="input" style={{ flex: '2 1 140px' }} placeholder="Nombre (ej: 3º B)" value={newDivision.name} onChange={(e) => setNewDivision({ ...newDivision, name: e.target.value })} />
          <YearSelect type={level.type} value={newYear} onChange={(gradeYear) => setNewDivision({ ...newDivision, gradeYear })} label="Año del curso" style={{ flex: '1 1 110px' }} />
          <select className="select" style={{ flex: '1 1 120px' }} value={newDivision.shift} onChange={(e) => setNewDivision({ ...newDivision, shift: e.target.value })}>
            {['Mañana', 'Tarde', 'Vespertino', 'Jornada completa'].map((x) => <option key={x}>{x}</option>)}
          </select>
          <button className="btn"><Plus size={18} /> División</button>
        </form>
        {divisions.map((d) => (
          <Card key={d.id}>
            <div className="stack">
              <div className="row-between">
                <div className="h3">{d.name}</div>
                <span className="row xs muted" style={{ gap: 4 }}>{d.studentCount ?? 0} alumnos · {d.shift}<EditDivisionButton division={d} levelType={level.type} /></span>
              </div>
              {subjectsForDivision(subjects, d).map((sub) => {
                const as = d.TeachingAssignments?.filter((a) => a.subjectId === sub.id) ?? [];
                return (
                  <div key={sub.id} className="row wrap" style={{ gap: 6 }}>
                    <span className="small" style={{ width: 160, fontWeight: 600 }}>{sub.name}</span>
                    {as.map((a) => (
                      <span key={a.id} className="badge badge-info">
                        {a.Teacher?.firstName} {a.Teacher?.lastName}
                        <button className="tap" onClick={() => unassign.mutate(a.id)} style={{ background: 'none', border: 0, cursor: 'pointer', color: 'inherit' }} aria-label="Quitar"><X size={12} /></button>
                      </span>
                    ))}
                    <select className="select" style={{ width: 180, minHeight: 34, padding: '4px 10px', fontSize: 14 }} value="" onChange={(e) => e.target.value && assign.mutate({ divisionId: d.id, subjectId: sub.id, teacherId: Number(e.target.value) })}>
                      <option value="">+ Asignar docente</option>
                      {teachers.map((t) => <option key={t.userId} value={t.userId}>{t.User.lastName}, {t.User.firstName}</option>)}
                    </select>
                  </div>
                );
              })}
            </div>
          </Card>
        ))}
      </section>
    </div>
  );
};
