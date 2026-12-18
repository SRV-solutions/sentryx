import { Op } from 'sequelize';
import { Grade, Enrollment } from '../models';
import { LevelSettings, PeriodKind } from '../constants/school';
import { badRequest } from '../lib/http';

export interface GradeEntry {
  studentId: number;
  numericValue?: number | null;
  conceptualValue?: string | null;
  narrative?: string | null;
  observation?: string | null;
}

/** Valida una nota según el tipo de período y la escala del nivel. Devuelve los campos a guardar. */
export const normalizeEntry = (entry: GradeEntry, kind: PeriodKind, settings: LevelSettings) => {
  const out = { numericValue: null as number | null, conceptualValue: null as string | null, narrative: null as string | null };
  if (kind === 'NUMERIC' && entry.numericValue !== null && entry.numericValue !== undefined) {
    const v = Number(entry.numericValue);
    if (Number.isNaN(v) || v < settings.numericMin || v > settings.numericMax)
      throw badRequest(`Nota fuera de rango (${settings.numericMin} a ${settings.numericMax}).`);
    out.numericValue = Math.round(v * 100) / 100;
  }
  if (kind === 'CONCEPTUAL' && entry.conceptualValue) {
    if (!settings.conceptualScale.includes(entry.conceptualValue))
      throw badRequest(`Valor conceptual inválido. Opciones: ${settings.conceptualScale.join(', ')}.`);
    out.conceptualValue = entry.conceptualValue;
  }
  if (kind === 'NARRATIVE' && entry.narrative) out.narrative = entry.narrative.trim().slice(0, 5000);
  return out;
};

export const isEmpty = (g: { numericValue: number | null; conceptualValue: string | null; narrative: string | null }) =>
  g.numericValue === null && !g.conceptualValue && !g.narrative;

/** "En riesgo": numérica por debajo de la aprobación o conceptual en el último escalón de la escala. */
export const isAtRisk = (
  g: { numericValue: number | null; conceptualValue: string | null },
  settings: LevelSettings
) =>
  (g.numericValue !== null && g.numericValue < settings.passingGrade) ||
  (!!g.conceptualValue && g.conceptualValue === settings.conceptualScale[settings.conceptualScale.length - 1]);

/**
 * De dónde sale la nota final anual de una materia: del período «Nota final» que carga la docente (valoración integral)
 * o, si el nivel no lo tiene, del promedio de las notas de cuatrimestre (o de los períodos numéricos si no hay).
 */
export interface FinalSources {
  finalPeriodId: number | null;
  sourceIds: number[];
}
export const finalSourcesOf = (periods: Array<{ id: number; kind: PeriodKind; summaryOf?: string | null; isFinal?: boolean | null }>): FinalSources => {
  const summaries = periods.filter((p) => p.summaryOf).map((p) => p.id);
  const numerics = periods.filter((p) => p.kind === 'NUMERIC' && !p.summaryOf && !p.isFinal).map((p) => p.id);
  return { finalPeriodId: periods.find((p) => p.isFinal)?.id ?? null, sourceIds: summaries.length ? summaries : numerics };
};

/** Nota final de una materia a partir de sus notas por período. Promedio: solo si están todas las notas que lo forman. */
export const finalGradeOf = (
  byPeriod: Record<number, { numericValue: number | null; conceptualValue: string | null } | undefined>,
  sources: FinalSources
): number | string | null => {
  if (sources.finalPeriodId !== null) {
    const manual = byPeriod[sources.finalPeriodId];
    return manual?.numericValue ?? manual?.conceptualValue ?? null;
  }
  const numerics = sources.sourceIds.map((id) => byPeriod[id]?.numericValue).filter((v): v is number => v !== null && v !== undefined);
  if (!sources.sourceIds.length || numerics.length !== sources.sourceIds.length) return null;
  return Math.round((numerics.reduce((a, b) => a + b, 0) / numerics.length) * 100) / 100;
};

/** Avance de carga por asignación y período: cuántos alumnos tienen nota. */
export const completionFor = async (divisionIds: number[], academicYearId: number) => {
  if (!divisionIds.length) return { loaded: [], students: new Map<number, number>() };
  const [counts, enrolled] = await Promise.all([
    Grade.findAll({
      where: { divisionId: { [Op.in]: divisionIds } },
      attributes: ['divisionId', 'subjectId', 'periodId', [Grade.sequelize!.fn('COUNT', Grade.sequelize!.col('id')), 'n']],
      group: ['divisionId', 'subjectId', 'periodId'],
      raw: true,
    }) as unknown as Promise<Array<{ divisionId: number; subjectId: number; periodId: number; n: string }>>,
    Enrollment.findAll({
      where: { divisionId: { [Op.in]: divisionIds }, academicYearId, status: 'ACTIVE' },
      attributes: ['divisionId', [Enrollment.sequelize!.fn('COUNT', Enrollment.sequelize!.col('id')), 'n']],
      group: ['divisionId'],
      raw: true,
    }) as unknown as Promise<Array<{ divisionId: number; n: string }>>,
  ]);
  return {
    loaded: counts.map((c) => ({ ...c, n: Number(c.n) })),
    students: new Map(enrolled.map((e) => [e.divisionId, Number(e.n)])),
  };
};
