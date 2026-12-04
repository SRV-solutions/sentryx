import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { apiSend } from '../lib/api';
import { Field, Sheet, useToast } from '../ui';
import { ENTRY_EXIT_FIELDS } from './types';
import type { ReportCard, ReportField } from './types';

/** El diseño del nivel pide algún dato por alumno (aspectos generales, datos adicionales, ingreso y egreso o PPI). */
export const hasReportData = (config: ReportCard['template']) =>
  !!config && (config.ppi || config.entryExit || (config.general.enabled && config.general.fields.length > 0) || (!!config.additional?.enabled && config.additional.fields.length > 0));

/** Datos del boletín que son del alumno: aspectos generales, datos adicionales, ingreso y egreso, y áreas con PPI. */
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
  const additional = config.additional?.enabled ? config.additional.fields : [];
  const input = (f: ReportField) => (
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
  );
  return (
    <Sheet open onClose={onClose} title={`Datos del boletín · ${card.student.firstName} ${card.student.lastName}`}>
      <div className="stack">
        {fields.length > 0 && additional.length > 0 && <h3 className="h3">{config.general.title || 'Aspectos generales'}</h3>}
        {fields.map(input)}
        {config.ppi && (
          <Field label="Áreas con Proyecto Pedagógico Individual (PPI)" hint="En el boletín, cada área sale con «PPI: Sí» o «PPI: No».">
            <div className="chips" style={{ flexWrap: 'wrap' }}>
              {card.rows.map((r) => (
                <button type="button" key={r.subjectId} className={`chip ${ppi.includes(r.subjectId) ? 'active' : ''}`} onClick={() => setPpi(ppi.includes(r.subjectId) ? ppi.filter((x) => x !== r.subjectId) : [...ppi, r.subjectId])}>{r.subject}</button>
              ))}
            </div>
          </Field>
        )}
        {config.entryExit && (
          <>
            <h3 className="h3">Ingreso y egreso</h3>
            {ENTRY_EXIT_FIELDS.map((f) => (
              <Field key={f.key} label={f.label}>
                <input className="input" maxLength={120} placeholder={f.key === '_entry_school' ? '' : 'dd/mm/aaaa'} value={general[f.key] ?? ''} onChange={(e) => setGeneral({ ...general, [f.key]: e.target.value })} />
              </Field>
            ))}
          </>
        )}
        {additional.length > 0 && <h3 className="h3">{config.additional?.title || 'Datos adicionales'}</h3>}
        {additional.map(input)}
        <button className="btn btn-block" disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Guardando…' : 'Guardar'}</button>
      </div>
    </Sheet>
  );
};
