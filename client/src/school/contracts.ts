import { PLAN_NAMES, type PlanCode } from './plans';

/**
 * Acuerdo comercial de un colegio (lo define el equipo de Sentryx en Plataforma → Colegios).
 * `ContractCharge` es el acuerdo ya calculado para un mes: lo manda la API en la facturación.
 * Espejo de api/src/services/contracts.ts.
 */
export type PricingMode = 'PER_PERSON' | 'FLAT';

export interface ContractTerms {
  name: string;
  startCycle: string;
  endCycle: string;
  includedPlan: PlanCode;
  pricingMode: PricingMode;
  pricePerPerson: number | null;
  monthlyAmount: number | null;
  maxPeople: number | null;
  extraPersonPrice: number | null;
  maxStudents: number | null;
  extraStudentPrice: number | null;
}

export interface ContractCharge extends ContractTerms {
  id: number;
  people: number;
  students: number;
  base: number;
  extraPeople: number;
  extraPeopleAmount: number;
  extraStudents: number;
  extraStudentsAmount: number;
  upgradesAmount: number;
  total: number;
  listTotal: number;
}

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
/** '2027-03' → 'mar 2027' */
export const cycleLabel = (cycle: string) => `${MONTHS[Number(cycle.slice(5)) - 1]} ${cycle.slice(0, 4)}`;
export const periodLabel = (c: { startCycle: string; endCycle: string }) =>
  c.startCycle.slice(0, 4) === c.endCycle.slice(0, 4) && c.startCycle.endsWith('-01') && c.endCycle.endsWith('-12')
    ? `todo ${c.startCycle.slice(0, 4)}`
    : `${cycleLabel(c.startCycle)} a ${cycleLabel(c.endCycle)}`;

const money = (n: number) => n.toLocaleString('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 });

/** "Plan Profesional para todos · $660 por persona" */
export const termsLabel = (c: ContractTerms) =>
  `Plan ${PLAN_NAMES[c.includedPlan]} para todo el colegio · ${c.pricingMode === 'FLAT' ? `${money(c.monthlyAmount ?? 0)} fijos por mes` : `${money(c.pricePerPerson ?? 0)} por persona`}`;

/** Mismo cálculo que la API, para mostrar la cuenta mientras se arma el acuerdo. */
export const previewCharge = (c: ContractTerms, usage: { people: number; students: number }, listPrices: Record<PlanCode, number>) => {
  const covered = c.maxPeople === null ? usage.people : Math.min(usage.people, c.maxPeople);
  const extraPeople = usage.people - covered;
  const extraStudents = c.maxStudents === null ? 0 : Math.max(0, usage.students - c.maxStudents);
  const base = c.pricingMode === 'FLAT' ? c.monthlyAmount ?? 0 : covered * (c.pricePerPerson ?? 0);
  const extraPeopleAmount = extraPeople * (c.extraPersonPrice ?? 0);
  const extraStudentsAmount = extraStudents * (c.extraStudentPrice ?? 0);
  return {
    base,
    extraPeople,
    extraPeopleAmount,
    extraStudents,
    extraStudentsAmount,
    total: base + extraPeopleAmount + extraStudentsAmount,
    listTotal: usage.people * (listPrices[c.includedPlan] ?? 0),
  };
};
