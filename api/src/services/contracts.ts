/**
 * Acuerdos comerciales por colegio (models/school/contracts.ts): cuál rige en un mes y cuánto da.
 * `priceContract` es una función pura: la usan la facturación, la consola y las estimaciones.
 */
import { Op } from 'sequelize';
import { SchoolContract } from '../models';
import { PlanCode, planPrice, planRank } from '../constants/plans';

/** Mes en curso ('YYYY-MM') en la zona horaria de facturación. */
export { cycleOf } from '../lib/cycles';

/** Acuerdo que rige en ese mes (null si no hay). */
export const contractFor = (schoolId: number, cycle: string) =>
  SchoolContract.findOne({ where: { schoolId, startCycle: { [Op.lte]: cycle }, endCycle: { [Op.gte]: cycle } } });

export const higherPlan = (a: PlanCode, b: PlanCode): PlanCode => (planRank(a) >= planRank(b) ? a : b);

/** Lo que una persona paga de más por tener, a pedido, un plan superior al incluido: la diferencia de lista. */
export const upgradeSurcharge = (personal: PlanCode, included: PlanCode) =>
  planRank(personal) > planRank(included) ? planPrice(personal) - planPrice(included) : 0;

export type ContractTerms = Pick<
  SchoolContract,
  'id' | 'name' | 'startCycle' | 'endCycle' | 'includedPlan' | 'pricingMode' | 'pricePerPerson' | 'monthlyAmount' | 'maxPeople' | 'extraPersonPrice' | 'maxStudents' | 'extraStudentPrice'
>;

export interface ContractCharge {
  id: number;
  name: string;
  startCycle: string;
  endCycle: string;
  includedPlan: PlanCode;
  pricingMode: 'PER_PERSON' | 'FLAT';
  pricePerPerson: number | null;
  monthlyAmount: number | null;
  maxPeople: number | null;
  extraPersonPrice: number | null;
  maxStudents: number | null;
  extraStudentPrice: number | null;
  /** Personas con acceso en el mes y alumnos activos, que es lo que se compara con los topes. */
  people: number;
  students: number;
  /** Precio pactado: el monto fijo, o las personas cubiertas por el precio por persona. */
  base: number;
  extraPeople: number;
  extraPeopleAmount: number;
  extraStudents: number;
  extraStudentsAmount: number;
  /** Suma de lo que pagan de más quienes pidieron un plan superior al incluido. */
  upgradesAmount: number;
  total: number;
  /** Lo que saldría sin acuerdo, con todos en el plan incluido a precio de lista. */
  listTotal: number;
}

const round = (n: number) => Math.round(n * 100) / 100;

/** Cuánto se cobra en un mes con este acuerdo. */
export const priceContract = (c: ContractTerms, usage: { people: number; students: number; upgradesAmount?: number }): ContractCharge => {
  const { people, students } = usage;
  const upgradesAmount = usage.upgradesAmount ?? 0;
  const covered = c.maxPeople === null ? people : Math.min(people, c.maxPeople);
  const extraPeople = people - covered;
  const extraStudents = c.maxStudents === null ? 0 : Math.max(0, students - c.maxStudents);
  const base = c.pricingMode === 'FLAT' ? c.monthlyAmount ?? 0 : covered * (c.pricePerPerson ?? 0);
  const extraPeopleAmount = extraPeople * (c.extraPersonPrice ?? 0);
  const extraStudentsAmount = extraStudents * (c.extraStudentPrice ?? 0);
  return {
    id: c.id,
    name: c.name,
    startCycle: c.startCycle,
    endCycle: c.endCycle,
    includedPlan: c.includedPlan,
    pricingMode: c.pricingMode,
    pricePerPerson: c.pricePerPerson,
    monthlyAmount: c.monthlyAmount,
    maxPeople: c.maxPeople,
    extraPersonPrice: c.extraPersonPrice,
    maxStudents: c.maxStudents,
    extraStudentPrice: c.extraStudentPrice,
    people,
    students,
    base: round(base),
    extraPeople,
    extraPeopleAmount: round(extraPeopleAmount),
    extraStudents,
    extraStudentsAmount: round(extraStudentsAmount),
    upgradesAmount: round(upgradesAmount),
    total: round(base + extraPeopleAmount + extraStudentsAmount + upgradesAmount),
    listTotal: round(people * planPrice(c.includedPlan) + upgradesAmount),
  };
};
