/** Administración → Calificaciones: con qué condiciones se pasa de año en el nivel y con qué nota aprueba quien repite. */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { GraduationCap } from 'lucide-react';
import { apiSend } from '../../../lib/api';
import { Card, useToast } from '../../../ui';
import type { Level, PromotionRule } from '../../../school/types';

interface Form {
  useRule: boolean;
  maxPending: number;
  useHours: boolean;
  heavyHours: number;
  maxHeavyPending: number;
  useRepeater: boolean;
  repeaterGrade: number;
}

const formOf = (level: Level): Form => {
  const rule = level.settings.promotion;
  const reduced = level.settings.repeaterPassingGrade;
  return {
    useRule: rule?.maxPending !== null && rule?.maxPending !== undefined,
    maxPending: rule?.maxPending ?? 2,
    useHours: typeof rule?.heavyHours === 'number' && typeof rule?.maxHeavyPending === 'number',
    heavyHours: rule?.heavyHours ?? 4,
    maxHeavyPending: rule?.maxHeavyPending ?? 1,
    useRepeater: typeof reduced === 'number',
    repeaterGrade: reduced ?? Math.max(level.settings.numericMin, level.settings.passingGrade - 2),
  };
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const PromotionRulesCard = ({ level }: { level: Level }) => {
  const qc = useQueryClient();
  const toast = useToast();
  const [form, setForm] = useState<Form>(() => formOf(level));
  useEffect(() => setForm(formOf(level)), [level.id, level.settings]);
  const dirty = JSON.stringify(form) !== JSON.stringify(formOf(level));
  const number = (v: string) => (v === '' ? 0 : Number(v));

  const save = useMutation({
    mutationFn: () => {
      const promotion: PromotionRule = {
        maxPending: form.useRule ? form.maxPending : null,
        heavyHours: form.useRule && form.useHours ? form.heavyHours : null,
        maxHeavyPending: form.useRule && form.useHours ? form.maxHeavyPending : null,
      };
      return apiSend('PATCH', `/school/levels/${level.id}`, { settings: { promotion, repeaterPassingGrade: form.useRepeater ? form.repeaterGrade : null } });
    },
    onSuccess: () => (qc.invalidateQueries({ queryKey: ['structure'] }), toast('Condiciones de promoción guardadas')),
    onError: (e: Error) => toast(e.message, true),
  });

  // Inicial y Primario: la decisión es pedagógica y la propone la docente a cargo del curso.
  if (level.type !== 'SECUNDARIO') {
    return (
      <Card>
        <div className="row wrap" style={{ gap: 12 }}>
          <GraduationCap size={22} className="accent" />
          <div className="grow" style={{ minWidth: 200 }}>
            <div className="h3">Promoción · {level.name}</div>
            <div className="small muted">
              En {level.name} la docente a cargo de cada curso da el OK alumno por alumno (promueve, egresa o repite) y después la conducción aplica la promoción anual.
            </div>
          </div>
          <Link to="/promocion" className="btn btn-sm btn-ghost">Ver el OK docente</Link>
        </div>
      </Card>
    );
  }

  const invalidGrade = form.useRepeater && form.repeaterGrade >= level.settings.passingGrade;
  return (
    <Card>
      <div className="stack">
        <h2 className="h2 row"><GraduationCap size={20} /> Promoción y repitencia · {level.name}</h2>
        <p className="small muted" style={{ margin: 0 }}>
          Con estas condiciones, al cerrar el año Sentryx sugiere quién pasa y quién repite. Es una sugerencia: la conducción revisa cada caso antes de aplicar la promoción.
        </p>

        <label className="row small" style={{ gap: 8 }}>
          <input type="checkbox" checked={form.useRule} onChange={(e) => setForm({ ...form, useRule: e.target.checked })} />
          Sugerir quién repite según las materias sin aprobar
        </label>
        {form.useRule && (
          <div className="stack" style={{ gap: 10, paddingLeft: 26 }}>
            <label className="row wrap small" style={{ gap: 8 }}>
              Pasa de año con hasta
              <input className="input" type="number" min={0} max={20} step={1} style={{ width: 80 }} value={form.maxPending} onChange={(e) => setForm({ ...form, maxPending: Math.round(number(e.target.value)) })} aria-label="Materias sin aprobar permitidas" />
              {form.maxPending === 1 ? 'materia sin aprobar' : 'materias sin aprobar'}
            </label>
            <label className="row small" style={{ gap: 8 }}>
              <input type="checkbox" checked={form.useHours} onChange={(e) => setForm({ ...form, useHours: e.target.checked })} />
              Mirar también la carga horaria de las materias
            </label>
            {form.useHours && (
              <label className="row wrap small" style={{ gap: 8, paddingLeft: 26 }}>
                De esas, hasta
                <input className="input" type="number" min={0} max={20} step={1} style={{ width: 80 }} value={form.maxHeavyPending} onChange={(e) => setForm({ ...form, maxHeavyPending: Math.round(number(e.target.value)) })} aria-label="Materias de mucha carga permitidas" />
                pueden ser de
                <input className="input" type="number" min={1} max={40} step={0.5} style={{ width: 80 }} value={form.heavyHours} onChange={(e) => setForm({ ...form, heavyHours: number(e.target.value) })} aria-label="Horas semanales" />
                horas semanales o más
              </label>
            )}
            <div className="alert alert-info small">
              <div>
                <b>Cómo queda:</b> con {plural(form.maxPending, 'materia sin aprobar', 'materias sin aprobar')} pasa; con {form.maxPending + 1}, repite.
                {form.useHours && ` Además, repite si adeuda más de ${plural(form.maxHeavyPending, 'materia', 'materias')} de ${form.heavyHours} horas semanales o más.`}
                {' '}Cuentan las que siguen sin aprobar después de diciembre y febrero (POE) y las pendientes de años anteriores.
                {form.useHours && ' La carga horaria de cada materia se carga en Estructura → Materias (tocando la materia).'}
              </div>
            </div>
          </div>
        )}

        <label className="row small" style={{ gap: 8 }}>
          <input type="checkbox" checked={form.useRepeater} onChange={(e) => setForm({ ...form, useRepeater: e.target.checked })} />
          Quien repite aprueba con otra nota las materias que ya había aprobado el año anterior
        </label>
        {form.useRepeater && (
          <div className="stack" style={{ gap: 6, paddingLeft: 26 }}>
            <label className="row wrap small" style={{ gap: 8 }}>
              En esas materias aprueba con
              <input className="input" type="number" min={level.settings.numericMin} max={level.settings.numericMax} step={0.5} style={{ width: 80 }} value={form.repeaterGrade} onChange={(e) => setForm({ ...form, repeaterGrade: number(e.target.value) })} aria-label="Nota de aprobación para repitentes" />
              <span className="muted">(el resto aprueba con {level.settings.passingGrade})</span>
            </label>
            {invalidGrade && <span className="xs" style={{ color: 'var(--danger)' }}>Tiene que ser menor que la nota de aprobación del nivel ({level.settings.passingGrade}).</span>}
            <span className="xs muted">Se aplica sola en el boletín, en el POE y en el cierre de año, materia por materia, mirando lo que aprobó el ciclo anterior.</span>
          </div>
        )}

        <div className="row">
          <button className="btn" disabled={!dirty || save.isPending || invalidGrade} onClick={() => save.mutate()}>{save.isPending ? 'Guardando…' : 'Guardar condiciones'}</button>
        </div>
      </div>
    </Card>
  );
};
