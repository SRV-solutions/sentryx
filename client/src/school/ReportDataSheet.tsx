import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { apiSend } from '../lib/api';
import { Field, Sheet, useToast } from '../ui';
import type { ReportCard } from './types';

/** Datos del boletín que son del alumno: aspectos generales (según el diseño del nivel) y áreas con PPI. */
export const ReportDataSheet = ({ card, onClose }: { card: ReportCard; onClose: () => void }) => {
  const qc = useQueryClient();
  const toast = useToast();
  const config = card.template!;
  const [general, setGeneral] = useState<Record<string, string>>(card.general ?? {});
  const [ppi, setPpi] = useState<number[]>(card.rows.filter((r) => r.ppi).map((r) => r.subjectId));
  const save = useMutation({
    mutationFn: () => apiSend('PUT', `/school/grades/report-data/${card.student.id}`, { general, ppiSubjectIds: ppi }),
    onSuccess: () => (toast('Datos del boletín guardados'), qc.invalidateQueries({ queryKey: ['report-card', card.student.id] }), onClose()),
    onError: (e: Error) => toast(e.message, true),
  });
  const fields = config.general.enabled ? config.general.fields : [];
  return (
    <Sheet open onClose={onClose} title={`Datos del boletín · ${card.student.firstName} ${card.student.lastName}`}>
      <div className="stack">
        {fields.map((f) => (
          <Field key={f.key} label={f.label}>
            {f.type === 'YESNO' ? (
              <div className="chips">
                {['Sí', 'No'].map((v) => (
                  <button type="button" key={v} className={`chip ${general[f.key] === v ? 'active' : ''}`} onClick={() => setGeneral({ ...general, [f.key]: general[f.key] === v ? '' : v })}>{v}</button>
                ))}
              </div>
            ) : (
              <input className="input" maxLength={300} value={general[f.key] ?? ''} onChange={(e) => setGeneral({ ...general, [f.key]: e.target.value })} />
            )}
          </Field>
        ))}
        {config.ppi && (
          <Field label="Áreas con Proyecto Pedagógico Individual (PPI)" hint="En el boletín, cada área sale con «PPI: Sí» o «PPI: No».">
            <div className="chips" style={{ flexWrap: 'wrap' }}>
              {card.rows.map((r) => (
                <button type="button" key={r.subjectId} className={`chip ${ppi.includes(r.subjectId) ? 'active' : ''}`} onClick={() => setPpi(ppi.includes(r.subjectId) ? ppi.filter((x) => x !== r.subjectId) : [...ppi, r.subjectId])}>{r.subject}</button>
              ))}
            </div>
          </Field>
        )}
        <button className="btn btn-block" disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Guardando…' : 'Guardar'}</button>
      </div>
    </Sheet>
  );
};
