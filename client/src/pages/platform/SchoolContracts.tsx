import { FormEvent, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Pencil, Trash2, Handshake, Info, CalendarClock } from 'lucide-react';
import { apiGet, apiSend } from '../../lib/api';
import { Badge, Chips, Empty, ErrorBox, Field, Sheet, Skeleton, useToast } from '../../ui';
import { PLAN_CODES, PLAN_NAMES, ars, type PlanCode } from '../../school/plans';
import { periodLabel, previewCharge, termsLabel, type ContractCharge, type ContractTerms, type PricingMode } from '../../school/contracts';
import { billedMonthsLabel } from '../school/SchoolInvoices';

interface ContractRow extends ContractTerms {
  id: number;
  notes: string | null;
  status: 'ACTIVE' | 'UPCOMING' | 'ENDED';
  estimate: ContractCharge;
  /** Cuenta mensual para pagar: si se emite, qué meses, cuándo vence y el interés por mora. */
  invoicing: boolean;
  billedMonths: number[] | null;
  dueDay: number;
  lateRateMonthly: number;
  paymentInfo: string | null;
}
interface ContractsResponse {
  currentCycle: string;
  usage: { people: number; students: number };
  listPrices: Record<PlanCode, number>;
  contracts: ContractRow[];
}

const STATUS: Record<ContractRow['status'], { label: string; tone: 'ok' | 'info' | undefined }> = {
  ACTIVE: { label: 'Vigente', tone: 'ok' },
  UPCOMING: { label: 'Todavía no empezó', tone: 'info' },
  ENDED: { label: 'Terminado', tone: undefined },
};

/** Número de un campo de texto: vacío = sin valor. */
const num = (v: string) => (v.trim() === '' ? null : Number(v.replace(',', '.')));
const str = (n: number | null) => (n === null ? '' : String(n));

const ALL_MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
/** Ciclo lectivo: de marzo a diciembre (enero y febrero no se facturan). */
const SCHOOL_YEAR = ALL_MONTHS.slice(2);
const MONTH_SHORT = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

const emptyForm = (year: number) => ({
  name: `Lanzamiento ${year}`,
  startCycle: `${year}-01`,
  endCycle: `${year}-12`,
  includedPlan: 'PROFESIONAL' as PlanCode,
  pricingMode: 'PER_PERSON' as PricingMode,
  pricePerPerson: '',
  monthlyAmount: '',
  maxPeople: '',
  extraPersonPrice: '',
  maxStudents: '',
  extraStudentPrice: '',
  notes: '',
  invoicing: false,
  billedMonths: SCHOOL_YEAR,
  dueDay: '15',
  lateRateMonthly: '4',
  paymentInfo: '',
});
type Form = ReturnType<typeof emptyForm>;

const toForm = (c: ContractRow): Form => ({
  name: c.name,
  startCycle: c.startCycle,
  endCycle: c.endCycle,
  includedPlan: c.includedPlan,
  pricingMode: c.pricingMode,
  pricePerPerson: str(c.pricePerPerson),
  monthlyAmount: str(c.monthlyAmount),
  maxPeople: str(c.maxPeople),
  extraPersonPrice: str(c.extraPersonPrice),
  maxStudents: str(c.maxStudents),
  extraStudentPrice: str(c.extraStudentPrice),
  notes: c.notes ?? '',
  invoicing: c.invoicing,
  billedMonths: c.billedMonths?.length ? c.billedMonths : c.invoicing ? ALL_MONTHS : SCHOOL_YEAR,
  dueDay: String(c.dueDay ?? 15),
  lateRateMonthly: String(c.lateRateMonthly ?? 4),
  paymentInfo: c.paymentInfo ?? '',
});

/** Lo que se manda de la cuenta mensual. */
const toInvoicing = (f: Form) => ({
  invoicing: f.invoicing,
  billedMonths: f.billedMonths.length === 12 ? null : f.billedMonths,
  dueDay: Math.min(28, Math.max(1, Math.round(num(f.dueDay) ?? 15))),
  lateRateMonthly: Math.max(0, num(f.lateRateMonthly) ?? 0),
  paymentInfo: f.paymentInfo.trim() || null,
});

const toTerms = (f: Form): ContractTerms => ({
  name: f.name.trim(),
  startCycle: f.startCycle,
  endCycle: f.endCycle,
  includedPlan: f.includedPlan,
  pricingMode: f.pricingMode,
  pricePerPerson: f.pricingMode === 'PER_PERSON' ? num(f.pricePerPerson) : null,
  monthlyAmount: f.pricingMode === 'FLAT' ? num(f.monthlyAmount) : null,
  maxPeople: num(f.maxPeople),
  extraPersonPrice: num(f.maxPeople) ? num(f.extraPersonPrice) : null,
  maxStudents: num(f.maxStudents),
  extraStudentPrice: num(f.maxStudents) ? num(f.extraStudentPrice) : null,
});

const Usage = ({ label, used, max }: { label: string; used: number; max: number | null }) => {
  if (max === null) return null;
  const over = used > max;
  return (
    <div className="stack" style={{ gap: 4 }}>
      <div className="row-between xs">
        <span className="muted">{label}</span>
        <span style={over ? { color: 'var(--danger)', fontWeight: 700 } : undefined}>{used} de {max}{over ? ` · ${used - max} de más` : ''}</span>
      </div>
      <div className="progress"><span style={{ width: `${Math.min(100, (used / max) * 100)}%`, background: over ? 'var(--danger)' : used / max >= 0.9 ? 'var(--accent)' : undefined }} /></div>
    </div>
  );
};

const ContractForm = ({ schoolId, data, editing, onDone }: { schoolId: number; data: ContractsResponse; editing: ContractRow | null; onDone: () => void }) => {
  const qc = useQueryClient();
  const toast = useToast();
  const thisYear = Number(data.currentCycle.slice(0, 4));
  const [f, setF] = useState<Form>(editing ? toForm(editing) : emptyForm(thisYear + 1));
  const [error, setError] = useState('');
  const set = (patch: Partial<Form>) => setF((prev) => ({ ...prev, ...patch }));
  const terms = toTerms(f);
  const preview = previewCharge(terms, data.usage, data.listPrices);
  const priceMissing = f.pricingMode === 'PER_PERSON' ? num(f.pricePerPerson) === null : num(f.monthlyAmount) === null;
  const saving = useMutation({
    mutationFn: () => apiSend(editing ? 'PATCH' : 'POST', editing ? `/platform/contracts/${editing.id}` : `/platform/schools/${schoolId}/contracts`, { ...terms, notes: f.notes.trim() || null, ...toInvoicing(f) }),
    onSuccess: () => {
      ['platform-contracts', 'platform-schools', 'platform-billing', 'platform-invoices', 'billing', 'billing-invoices', 'plan-members'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      toast(editing ? 'Acuerdo actualizado' : 'Acuerdo creado');
      onDone();
    },
    onError: (e: Error) => setError(e.message),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (f.invoicing && !f.billedMonths.length) return setError('Elegí al menos un mes para facturar.');
    setError('');
    saving.mutate();
  };
  const toggleMonth = (m: number) => set({ billedMonths: f.billedMonths.includes(m) ? f.billedMonths.filter((x) => x !== m) : [...f.billedMonths, m].sort((a, b) => a - b) });
  const sameMonths = (list: number[]) => list.length === f.billedMonths.length && list.every((m) => f.billedMonths.includes(m));
  const yearOf = f.startCycle.endsWith('-01') && f.endCycle.endsWith('-12') && f.startCycle.slice(0, 4) === f.endCycle.slice(0, 4) ? Number(f.startCycle.slice(0, 4)) : 0;

  return (
    <form className="stack" onSubmit={submit}>
      <Field label="Nombre del acuerdo"><input className="input" required minLength={3} maxLength={80} value={f.name} onChange={(e) => set({ name: e.target.value })} /></Field>

      <Field label="Período" hint="Los dos meses se incluyen. El acuerdo deja de regir solo cuando termina.">
        <div className="stack" style={{ gap: 8 }}>
          <Chips
            value={yearOf}
            onChange={(y) => y && set({ startCycle: `${y}-01`, endCycle: `${y}-12`, name: /^Lanzamiento \d{4}$/.test(f.name) ? `Lanzamiento ${y}` : f.name })}
            items={[{ value: thisYear, label: `Todo ${thisYear}` }, { value: thisYear + 1, label: `Todo ${thisYear + 1}` }, ...(yearOf === thisYear || yearOf === thisYear + 1 ? [] : [{ value: yearOf, label: 'Otro período' }])]}
          />
          <div className="grid grid-2">
            <input className="input" type="month" required aria-label="Desde" value={f.startCycle} onChange={(e) => set({ startCycle: e.target.value })} />
            <input className="input" type="month" required aria-label="Hasta" min={f.startCycle} value={f.endCycle} onChange={(e) => set({ endCycle: e.target.value })} />
          </div>
        </div>
      </Field>

      <Field label="Plan incluido para todo el colegio" hint="Mientras dure el acuerdo, todas las personas tienen las funciones de este plan.">
        <select className="select" value={f.includedPlan} onChange={(e) => set({ includedPlan: e.target.value as PlanCode })}>
          {PLAN_CODES.map((p) => <option key={p} value={p}>{PLAN_NAMES[p]} · lista {ars(data.listPrices[p])} por persona</option>)}
        </select>
      </Field>

      <Field label="Cómo se cobra">
        <Chips value={f.pricingMode} onChange={(v) => set({ pricingMode: v })} items={[{ value: 'PER_PERSON', label: 'Precio por persona' }, { value: 'FLAT', label: 'Monto fijo por mes' }]} />
      </Field>
      {f.pricingMode === 'PER_PERSON' ? (
        <Field label="Precio por persona, por mes" hint={`Lista del plan ${PLAN_NAMES[f.includedPlan]}: ${ars(data.listPrices[f.includedPlan])}. Para "Profesional al precio del Básico", poné ${ars(data.listPrices.BASICO)}.`}>
          <input className="input" inputMode="decimal" required placeholder={String(data.listPrices.BASICO)} value={f.pricePerPerson} onChange={(e) => set({ pricePerPerson: e.target.value })} />
        </Field>
      ) : (
        <Field label="Monto fijo por mes, por todo el colegio" hint="Se cobra este monto cada mes del período, tenga las personas que tenga dentro de los topes.">
          <input className="input" inputMode="decimal" required placeholder="400000" value={f.monthlyAmount} onChange={(e) => set({ monthlyAmount: e.target.value })} />
        </Field>
      )}

      <h3 className="h3">Topes</h3>
      <p className="xs muted" style={{ marginTop: -8 }}>Hasta cuánto cubre ese precio. Vacío = sin tope. Si no ponés precio para el excedente, pasarse del tope no se cobra: solo se avisa.</p>
      <div className="grid grid-2">
        <Field label="Personas con acceso incluidas" hint={`Hoy: ${data.usage.people}`}><input className="input" inputMode="numeric" value={f.maxPeople} onChange={(e) => set({ maxPeople: e.target.value.replace(/\D/g, '') })} /></Field>
        <Field label="Precio por cada persona de más"><input className="input" inputMode="decimal" disabled={!f.maxPeople} value={f.extraPersonPrice} onChange={(e) => set({ extraPersonPrice: e.target.value })} /></Field>
        <Field label="Alumnos incluidos" hint={`Hoy: ${data.usage.students}`}><input className="input" inputMode="numeric" value={f.maxStudents} onChange={(e) => set({ maxStudents: e.target.value.replace(/\D/g, '') })} /></Field>
        <Field label="Precio por cada alumno de más"><input className="input" inputMode="decimal" disabled={!f.maxStudents} value={f.extraStudentPrice} onChange={(e) => set({ extraStudentPrice: e.target.value })} /></Field>
      </div>

      <h3 className="h3">Cuenta mensual para pagar</h3>
      <label className="row small" style={{ gap: 8, marginTop: -8 }}>
        <input type="checkbox" checked={f.invoicing} onChange={(e) => set({ invoicing: e.target.checked })} />
        <span>Emitir la cuenta de cada mes: el colegio la ve en Facturación el día 1, con el vencimiento y el interés si se atrasa.</span>
      </label>
      {f.invoicing && (
        <div className="stack">
          <Field label="Meses que se facturan" hint="Los meses sin marcar no generan cuenta; la plataforma sigue funcionando igual.">
            <div className="stack" style={{ gap: 8 }}>
              <Chips
                value={sameMonths(SCHOOL_YEAR) ? 'year' : sameMonths(ALL_MONTHS) ? 'all' : 'custom'}
                onChange={(v) => v !== 'custom' && set({ billedMonths: v === 'year' ? SCHOOL_YEAR : ALL_MONTHS })}
                items={[{ value: 'year', label: 'Marzo a diciembre' }, { value: 'all', label: 'Los 12 meses' }, ...(sameMonths(SCHOOL_YEAR) || sameMonths(ALL_MONTHS) ? [] : [{ value: 'custom', label: 'A medida' }])]}
              />
              <div className="row wrap" style={{ gap: 10 }}>
                {ALL_MONTHS.map((m) => (
                  <label key={m} className="row xs" style={{ gap: 4 }}><input type="checkbox" checked={f.billedMonths.includes(m)} onChange={() => toggleMonth(m)} /> {MONTH_SHORT[m - 1]}</label>
                ))}
              </div>
            </div>
          </Field>
          <div className="grid grid-2">
            <Field label="Vence el día" hint="Del mes que se cobra. Entre 1 y 28."><input className="input" inputMode="numeric" required value={f.dueDay} onChange={(e) => set({ dueDay: e.target.value.replace(/\D/g, '').slice(0, 2) })} /></Field>
            <Field label="Interés por mora, % mensual" hint="Proporcional a los días de atraso. 0 = sin interés."><input className="input" inputMode="decimal" required value={f.lateRateMonthly} onChange={(e) => set({ lateRateMonthly: e.target.value })} /></Field>
          </div>
          <Field label="Datos para transferir" hint="Titular, CUIT, banco y CBU o alias. El colegio los ve en cada cuenta."><textarea className="input" rows={3} maxLength={400} value={f.paymentInfo} onChange={(e) => set({ paymentInfo: e.target.value })} /></Field>
          <div className="alert alert-info small">
            <Info size={18} />
            <div>
              Cada cuenta se calcula con las personas que tuvieron acceso el mes anterior y queda fija al emitirse. Si el acuerdo ya rige y este mes se factura, la primera cuenta sale al guardar y
              el colegio recibe el aviso. La factura de ARCA la seguís emitiendo vos: acá anotás su número.
            </div>
          </div>
        </div>
      )}

      <Field label="Notas internas (opcional)" hint="Solo las ve el equipo de Sentryx. Ej: ajuste trimestral acordado, quién firmó."><textarea className="input" rows={2} maxLength={500} value={f.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>

      {!priceMissing && (
        <div className="alert alert-info small">
          <Info size={18} />
          <div>
            Con los números de hoy ({data.usage.people} personas con acceso y {data.usage.students} alumnos) serían <b>{ars(preview.total)} por mes</b>.
            {preview.extraPeople > 0 && <> Incluye {preview.extraPeople} personas de más ({ars(preview.extraPeopleAmount)}).</>}
            {preview.extraStudents > 0 && <> Incluye {preview.extraStudents} alumnos de más ({ars(preview.extraStudentsAmount)}).</>}
            {preview.listTotal > 0 && <> A precio de lista del plan {PLAN_NAMES[f.includedPlan]} serían {ars(preview.listTotal)}{preview.total < preview.listTotal ? `: un ${Math.round((1 - preview.total / preview.listTotal) * 100)}% menos` : ''}.</>}
          </div>
        </div>
      )}
      {error && <div className="alert alert-danger small">{error}</div>}
      <div className="row">
        <button type="button" className="btn btn-ghost" onClick={onDone}>Cancelar</button>
        <button className="btn btn-accent grow" disabled={saving.isPending}>{saving.isPending ? 'Guardando…' : editing ? 'Guardar cambios' : 'Crear acuerdo'}</button>
      </div>
    </form>
  );
};

/** Acuerdos comerciales de un colegio: plan incluido, precio pactado y topes, por período. */
export const SchoolContractsSheet = ({ school, onClose }: { school: { id: number; name: string }; onClose: () => void }) => {
  const qc = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState<ContractRow | 'new' | null>(null);
  const q = useQuery({ queryKey: ['platform-contracts', school.id], queryFn: () => apiGet<ContractsResponse>(`/platform/schools/${school.id}/contracts`) });
  const remove = useMutation({
    mutationFn: (c: ContractRow) => apiSend('DELETE', `/platform/contracts/${c.id}`),
    onSuccess: () => {
      ['platform-contracts', 'platform-schools', 'platform-billing', 'billing', 'plan-members'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      toast('Acuerdo borrado');
    },
    onError: (e: Error) => toast(e.message, true),
  });
  const d = q.data;

  return (
    <Sheet open onClose={onClose} title={editing ? (editing === 'new' ? 'Nuevo acuerdo' : 'Editar acuerdo') : `Acuerdos · ${school.name}`}>
      {q.error && <ErrorBox error={q.error} retry={() => q.refetch()} />}
      {!d && !q.error && <Skeleton count={2} h={110} />}
      {d && editing && <ContractForm schoolId={school.id} data={d} editing={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />}
      {d && !editing && (
        <div className="stack">
          <p className="small muted">Un acuerdo define, para un período, qué plan tiene incluido todo el colegio, cuánto paga y hasta cuántas personas y alumnos cubre. Sin acuerdo, cada persona paga el precio de lista de su plan.</p>
          {!d.contracts.length && <Empty icon={<Handshake size={36} strokeWidth={1.5} />} title="Sin acuerdos" text="Este colegio paga el precio de lista." />}
          {d.contracts.map((c) => (
            <div key={c.id} className="card card-pad stack" style={{ gap: 10, opacity: c.status === 'ENDED' ? 0.65 : 1 }}>
              <div className="row-between">
                <div className="h3">{c.name}</div>
                <Badge tone={STATUS[c.status].tone}>{STATUS[c.status].label}</Badge>
              </div>
              <div className="small">{termsLabel(c)}</div>
              <div className="xs muted">Rige {periodLabel(c)}</div>
              <Usage label="Personas con acceso" used={d.usage.people} max={c.maxPeople} />
              <Usage label="Alumnos" used={d.usage.students} max={c.maxStudents} />
              {c.status !== 'ENDED' && (
                <div className="small">
                  Con los números de hoy: <b>{ars(c.estimate.total)} por mes</b>
                  {c.estimate.listTotal > c.estimate.total && <span className="muted"> · lista {ars(c.estimate.listTotal)}</span>}
                </div>
              )}
              <div className="xs row" style={{ gap: 6 }}>
                <CalendarClock size={14} />
                {c.invoicing
                  ? <span>Cuenta mensual: {billedMonthsLabel(c.billedMonths)} · vence el día {c.dueDay} · mora {c.lateRateMonthly}% mensual{c.paymentInfo ? '' : ' · faltan los datos para transferir'}</span>
                  : <span className="muted">Cuenta mensual apagada: no se le emite nada para pagar.</span>}
              </div>
              {c.notes && <div className="xs muted">Notas: {c.notes}</div>}
              <div className="row wrap">
                <button className="btn btn-sm btn-ghost" onClick={() => setEditing(c)}><Pencil size={14} /> Editar</button>
                <button className="btn btn-sm btn-ghost" style={{ color: 'var(--danger)' }} disabled={remove.isPending} onClick={() => window.confirm(`¿Borrar el acuerdo "${c.name}"? Los meses ya cerrados conservan lo que se cobró.`) && remove.mutate(c)}><Trash2 size={14} /> Borrar</button>
              </div>
            </div>
          ))}
          <button className="btn btn-block" onClick={() => setEditing('new')}><Plus size={18} /> Nuevo acuerdo</button>
        </div>
      )}
    </Sheet>
  );
};
