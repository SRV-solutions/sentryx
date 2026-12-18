import { useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Printer } from 'lucide-react';
import { apiGet } from '../../lib/api';
import { PoeCardDocument } from '../../school/poeDocuments';
import { POE_INSTANCES, currentInstance, goesTo, instanceLabel, isInstance } from '../../school/poe';
import type { PoeCardsData } from '../../school/poe';
import { Chips, Empty, ErrorBox, Field, Skeleton } from '../../ui';

/** Fichas volantes del POE de un curso: todas juntas o la de un estudiante. */
export default function PoeCardsPage() {
  const divisionId = Number(useParams().divisionId);
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const requested = params.get('mes');
  const [instance, setInstance] = useState(isInstance(requested) ? requested : currentInstance());
  const [who, setWho] = useState('poe');
  const [onlyPoe, setOnlyPoe] = useState(false);
  const q = useQuery({ queryKey: ['poe-cards', divisionId], queryFn: () => apiGet<PoeCardsData>(`/school/poe/cards/${divisionId}`) });
  const d = q.data;
  const inPoe = d?.students.filter((s) => Object.values(s.subjects).some((x) => goesTo(instance, x.blocks, x.passingGrade ?? d.passingGrade))) ?? [];
  const shown = who === 'poe' ? inPoe : (d?.students.filter((s) => who === 'all' || s.id === Number(who)) ?? []);
  return (
    <div className="stack-lg">
      <div className="row-between wrap no-print" style={{ gap: 12 }}>
        <button className="row small muted" style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', color: 'inherit' }} onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/poe'))}>
          <ArrowLeft size={16} /> Volver
        </button>
        <button className="btn btn-accent" onClick={() => window.print()} disabled={!shown.length}><Printer size={18} /> Imprimir o guardar PDF</button>
      </div>
      {q.error && <ErrorBox error={q.error} />}
      {q.isLoading && <Skeleton count={2} h={300} />}
      {d && (
        <div className="stack no-print">
          <div>
            <h1 className="h1" style={{ margin: 0 }}>Fichas volantes · {d.division.name}</h1>
            <p className="small muted" style={{ margin: '4px 0 0' }}>Una ficha por estudiante, con lo que ya cargó cada docente. La columna de la firma sale en blanco.</p>
          </div>
          <Chips value={instance} onChange={setInstance} items={POE_INSTANCES} />
          <div className="grid grid-2">
            <Field label="Estudiantes">
              <select className="select" value={who} onChange={(e) => setWho(e.target.value)}>
                <option value="poe">Con materias en el POE ({inPoe.length})</option>
                <option value="all">Todo el curso ({d.students.length})</option>
                {d.students.map((s) => <option key={s.id} value={s.id}>{s.number}. {s.lastName}, {s.firstName}</option>)}
              </select>
            </Field>
            <Field label="Espacios curriculares">
              <select className="select" value={onlyPoe ? 'poe' : 'all'} onChange={(e) => setOnlyPoe(e.target.value === 'poe')}>
                <option value="all">Todos los del curso</option>
                <option value="poe">Solo los que tiene en el POE</option>
              </select>
            </Field>
          </div>
        </div>
      )}
      {d && !shown.length && <Empty title={`Nadie tiene materias en el POE de ${instanceLabel(instance).toLowerCase()}`} text="Los docentes agregan a cada estudiante desde la planilla de su materia. Para imprimir fichas en blanco, elegí «Todo el curso»." />}
      {d && shown.length > 0 && <article className="doc-paper rc poe-cards">{shown.map((s) => <PoeCardDocument key={s.id} data={d} student={s} instance={instance} onlyPoe={onlyPoe} />)}</article>}
    </div>
  );
}
