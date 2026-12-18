/** Los dos papeles del POE: la planilla de una materia (apaisada) y la ficha volante de cada estudiante. */
import { IN_PROGRESS, POE_INSTANCES, POE_TITLE, attendancePercent, goesTo, gradeInWords, instanceLabel, markLabel, shortDate, slashDate } from './poe';
import type { PoeCardsData, PoeInstance, PoeSheetData } from './poe';

/** Columnas de fechas que lleva como mínimo cada mes: las que sobran quedan en blanco para completar a mano. */
const MIN_DATE_COLUMNS = 5;

const percentText = (value: number | null) => (value === null ? '' : `${value} %`);

/** Planilla de la materia: una fila por estudiante, con diciembre y febrero lado a lado. */
export const PoeSheetDocument = ({ data: d }: { data: PoeSheetData }) => {
  const blocks = POE_INSTANCES.map((i) => {
    const classes = d.classes[i.value] ?? [];
    return { ...i, classes, blanks: Math.max(0, MIN_DATE_COLUMNS - classes.length) };
  });
  const rows = d.students.flatMap((s) => {
    const entry = d.entries.find((e) => e.studentId === s.id);
    return entry ? [{ student: s, entry }] : [];
  });
  return (
    <article className="doc-paper rc poe-sheet">
      <header className="poe-sheet-head">
        <div>
          <div className="rc-head-line">{d.school.name}{d.year ? ` · Ciclo lectivo ${d.year}` : ''}</div>
          <h2 className="poe-sheet-title">Materia: {d.subject.name}</h2>
          <div><b>Profesor/a:</b> {d.teachers.join(' / ')}</div>
        </div>
        <div className="poe-sheet-side">
          <b>{d.division.name}</b>
          <span>{POE_TITLE}</span>
        </div>
      </header>
      <table className="rc-table poe-table">
        <thead>
          <tr>
            <th rowSpan={3} className="poe-name">Estudiante</th>
            {blocks.map((b) => <th key={b.value} colSpan={b.classes.length + b.blanks + 2} className="rc-center poe-block">{b.label.toUpperCase()}</th>)}
          </tr>
          <tr>
            {blocks.flatMap((b) => [
              <th key={`${b.value}-a`} colSpan={b.classes.length + b.blanks} className="rc-center poe-block">Asistencia</th>,
              <th key={`${b.value}-p`} rowSpan={2} className="poe-narrow">Porcentaje de asistencia</th>,
              <th key={`${b.value}-g`} rowSpan={2} className="poe-narrow">Calificación</th>,
            ])}
          </tr>
          <tr>
            {blocks.flatMap((b) => [
              ...b.classes.map((c, i) => <th key={`${b.value}-${c.id}`} className={`rc-center poe-date${i ? '' : ' poe-block'}`}>{shortDate(c.date)}<small>{c.hours} h</small></th>),
              ...Array.from({ length: b.blanks }, (_, i) => <th key={`${b.value}-b${i}`} className={`poe-date${i || b.classes.length ? '' : ' poe-block'}`} />),
            ])}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ student, entry }) => (
            <tr key={student.id} className={entry.notRegular ? 'poe-not-regular' : undefined}>
              <td className="poe-name"><span className="poe-number">{student.number}</span>{student.lastName}, {student.firstName}</td>
              {blocks.flatMap((b) => {
                const block = entry.blocks[b.value];
                return [
                  ...b.classes.map((c, i) => <td key={`${b.value}-${c.id}`} className={`rc-center${i ? '' : ' poe-block'}`}>{markLabel(block?.attendance[c.id], c.hours) || (block ? '–' : '')}</td>),
                  ...Array.from({ length: b.blanks }, (_, i) => <td key={`${b.value}-b${i}`} className={i || b.classes.length ? undefined : 'poe-block'} />),
                  <td key={`${b.value}-p`} className="rc-center">{percentText(attendancePercent(b.classes, block?.attendance))}</td>,
                  <td key={`${b.value}-g`} className="rc-center"><b>{block?.grade ?? ''}</b></td>,
                ];
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="poe-legend">
        <span><i className="poe-swatch" /> No regulares</span>
        <span>P: presente · A: ausente · 2A: faltó 2 horas · –: sin dato · {IN_PROGRESS}: en proceso</span>
        <span>Asistencia por hora cátedra (40 min).</span>
      </div>
      <div className="rc-signatures poe-signature">
        <div><div className="rc-sign-line" /><div className="rc-sign-label">Firma docente</div></div>
      </div>
    </article>
  );
};

/** Ficha volante de un estudiante: un renglón por espacio curricular; la firma la completa cada docente a mano. */
export const PoeCardDocument = ({ data: d, student, instance, onlyPoe }: { data: PoeCardsData; student: PoeCardsData['students'][number]; instance: PoeInstance; onlyPoe: boolean }) => {
  const inPoe = (subjectId: number) => !!student.subjects[subjectId] && goesTo(instance, student.subjects[subjectId].blocks, student.subjects[subjectId].passingGrade ?? d.passingGrade);
  const subjects = onlyPoe ? d.subjects.filter((s) => inPoe(s.id)) : d.subjects;
  return (
    <section className="poe-card">
      <div className="rc-head-line">{d.school.name}{d.year ? ` · Ciclo lectivo ${d.year}` : ''}</div>
      <h2 className="poe-card-title">{POE_TITLE}</h2>
      <div className="poe-card-data">
        <span className="poe-card-name"><b>Nombre y apellido:</b> {student.firstName} {student.lastName}</span>
        <span><b>Nº parte:</b> {student.number}</span>
        <span><b>Curso:</b> {d.division.name}</span>
        <span><b>Mes:</b> {instanceLabel(instance)}</span>
      </div>
      <table className="rc-table poe-card-table">
        <thead>
          <tr><th className="rc-center">Nº</th><th>Espacio curricular</th><th className="rc-center">Asistencia</th><th className="rc-center">Calificación</th><th className="rc-center">Fecha</th><th className="poe-sign">Firma docente</th></tr>
        </thead>
        <tbody>
          {subjects.map((subject, i) => {
            const block = inPoe(subject.id) ? student.subjects[subject.id].blocks[instance] : undefined;
            return (
              <tr key={subject.id}>
                <td className="rc-center">{i + 1}</td>
                <td>{subject.name}</td>
                <td className="rc-center">{percentText(attendancePercent(subject.classes[instance], block?.attendance))}</td>
                <td className="rc-center">{gradeInWords(block?.grade)}</td>
                <td className="rc-center">{slashDate(block?.gradedOn)}</td>
                <td />
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
};
