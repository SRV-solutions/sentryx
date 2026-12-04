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
