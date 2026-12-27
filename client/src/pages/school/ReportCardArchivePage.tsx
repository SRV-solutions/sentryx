import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, Printer, Search } from 'lucide-react';
import { apiGet } from '../../lib/api';
import { Badge, Empty, ErrorBox, PageHeader, Skeleton } from '../../ui';

interface Archive {
  years: Array<{ id: number; year: number; isCurrent: boolean }>;
  yearId: number | null;
  divisions: Array<{ id: number; name: string; level: string; students: Array<{ id: number; firstName: string; lastName: string; dni: string | null; active: boolean }> }>;
}

const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Boletines de todos los ciclos: se elige el año, después el curso y el alumno. */
export default function ReportCardArchivePage() {
  const [params, setParams] = useSearchParams();
  const yearId = Number(params.get('ciclo')) || null;
  const openId = Number(params.get('curso')) || null;
  const [search, setSearch] = useState('');
  const q = useQuery({ queryKey: ['report-card-archive', yearId], queryFn: () => apiGet<Archive>(`/school/grades/report-cards/archive${yearId ? `?yearId=${yearId}` : ''}`), placeholderData: keepPreviousData });
  const data = q.data;
  const year = data?.years.find((y) => y.id === data.yearId);
  // El año y el curso quedan en la dirección: al volver de un boletín se sigue donde estaba.
  const go = (next: { ciclo?: number | null; curso?: number | null }) => {
    const p = new URLSearchParams();
    if (next.ciclo) p.set('ciclo', String(next.ciclo));
    if (next.curso) p.set('curso', String(next.curso));
    setParams(p, { replace: true });
  };
  const words = plain(search).split(/[\s,]+/).filter(Boolean);
  const divisions = (data?.divisions ?? [])
    .map((d) => ({ ...d, found: words.length ? d.students.filter((s) => words.every((w) => plain(`${s.lastName} ${s.firstName} ${s.dni ?? ''}`).includes(w))) : d.students }))
    .filter((d) => !words.length || d.found.length);
  const levels = [...new Set(divisions.map((d) => d.level))];

  return (
    <div className="stack">
      <PageHeader title="Boletines" subtitle="Elegí el año para ver los cursos y los boletines de ese ciclo." />
      {q.error && <ErrorBox error={q.error} retry={() => q.refetch()} />}
      {q.isLoading && <Skeleton count={5} h={64} />}
      {data && (
        <>
          <div className="chips" role="group" aria-label="Ciclo lectivo">
            {data.years.map((y) => (
              <button type="button" key={y.id} className={`chip ${y.id === data.yearId ? 'active' : ''}`} aria-pressed={y.id === data.yearId} onClick={() => go({ ciclo: y.isCurrent ? null : y.id })}>
                {y.year}{y.isCurrent ? ' · actual' : ''}
              </button>
            ))}
          </div>
          <div style={{ position: 'relative' }}>
            <Search size={18} style={{ position: 'absolute', left: 14, top: 14 }} className="muted" />
            <input className="input" style={{ paddingLeft: 42 }} placeholder={`Buscar un alumno en ${year?.year ?? 'el ciclo'}`} aria-label="Buscar un alumno" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          {!divisions.length && <Empty title={words.length ? 'Ningún alumno con ese nombre en este año' : 'No hay cursos en este año'} text={words.length ? 'Probá con otro año.' : undefined} />}
          {levels.map((level) => (
            <section key={level} className="stack" style={{ gap: 8 }}>
              <h2 className="h2">{level}</h2>
              <div className="card list" style={{ overflow: 'hidden' }}>
                {divisions.filter((d) => d.level === level).map((d) => {
                  const open = !!words.length || openId === d.id;
                  return (
                    <div key={d.id} style={{ borderBottom: '1px solid var(--border)' }}>
                      <div className="row-between" style={{ padding: '10px 14px', gap: 8 }}>
                        <button type="button" className="row grow" style={{ background: 'none', border: 0, padding: 0, minHeight: 40, cursor: 'pointer', color: 'inherit', textAlign: 'left', gap: 8 }} aria-expanded={open} onClick={() => go({ ciclo: yearId, curso: openId === d.id ? null : d.id })}>
                          {open ? <ChevronDown size={18} className="muted" /> : <ChevronRight size={18} className="muted" />}
                          <span><b>{d.name}</b> <span className="xs muted">{d.students.length} {d.students.length === 1 ? 'alumno' : 'alumnos'}</span></span>
                        </button>
                        {d.students.length > 0 && <Link to={`/boletines/curso/${d.id}`} className="btn btn-sm btn-ghost" aria-label={`Ver e imprimir todos los boletines de ${d.name}`}><Printer size={16} /> Todos</Link>}
                      </div>
                      {open && d.found.map((s) => (
                        <Link key={s.id} to={`/boletin/${s.id}${year && !year.isCurrent ? `?ciclo=${year.id}` : ''}`} className="list-item" style={{ paddingLeft: 40 }}>
                          <div className="grow">
                            <div className="truncate">{s.lastName}, {s.firstName}</div>
                            {s.dni && <div className="xs muted">DNI {s.dni}</div>}
                          </div>
                          {!s.active && <Badge>Ya no cursa</Badge>}
                          <ChevronRight size={16} className="muted" />
                        </Link>
                      ))}
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </>
      )}
    </div>
  );
}
