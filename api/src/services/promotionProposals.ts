/**
 * OK DOCENTE DEL CIERRE DE AÑO (Inicial y Primario): la docente a cargo del curso propone, alumno por alumno,
 * quién sigue y quién vuelve a cursar. La conducción lo ve en la promoción anual y decide.
 */
import { Division, Level, TeachingAssignment, User } from '../models';
import { Entity, Action } from '../constants/permissions';
import { PROPOSAL_LEVEL_TYPES } from '../constants/promotion';
import { canSeeDivision, SchoolSession } from './schoolSession';

const LEVEL_ORDER = ['INICIAL', 'PRIMARIO', 'SECUNDARIO'];

export const needsProposal = (levelType: string) => (PROPOSAL_LEVEL_TYPES as string[]).includes(levelType);

/**
 * Docente a cargo de cada curso: la que designó la conducción; si no designó a nadie, quien dicta más áreas
 * en el curso (con empate, nadie: hay que designarla).
 */
export const homeroomTeachers = async (divisions: Array<Pick<Division, 'id' | 'homeroomTeacherId'>>) => {
  const out = new Map<number, { id: number; name: string; designated: boolean } | null>();
  if (!divisions.length) return out;
  const assignments = (await TeachingAssignment.findAll({
    where: { divisionId: divisions.map((d) => d.id) },
    attributes: ['divisionId', 'teacherId'],
    include: [{ model: User, as: 'Teacher', attributes: ['id', 'firstName', 'lastName'] }],
  })) as Array<TeachingAssignment & { Teacher?: User }>;
  const designatedIds = divisions.map((d) => d.homeroomTeacherId).filter((id): id is number => !!id);
  const designated = new Map((designatedIds.length ? await User.findAll({ where: { id: designatedIds }, attributes: ['id', 'firstName', 'lastName'] }) : []).map((u) => [u.id, u]));
  const nameOf = (u: { firstName: string; lastName: string }) => `${u.firstName} ${u.lastName}`.trim();

  for (const division of divisions) {
    const chosen = division.homeroomTeacherId ? designated.get(division.homeroomTeacherId) : null;
    if (chosen) {
      out.set(division.id, { id: chosen.id, name: nameOf(chosen), designated: true });
      continue;
    }
    const count = new Map<number, { name: string; n: number }>();
    for (const a of assignments) if (a.divisionId === division.id && a.Teacher) count.set(a.Teacher.id, { name: nameOf(a.Teacher), n: (count.get(a.Teacher.id)?.n ?? 0) + 1 });
    const ranked = [...count.entries()].sort((a, b) => b[1].n - a[1].n);
    out.set(division.id, ranked.length && (ranked.length === 1 || ranked[0][1].n > ranked[1][1].n) ? { id: ranked[0][0], name: ranked[0][1].name, designated: false } : null);
  }
  return out;
};

/** Curso dentro del alcance de la conducción (su nivel o toda la institución). */
const inScope = (session: SchoolSession, division: Pick<Division, 'id' | 'levelId'>) => {
  if (session.schoolWide || canSeeDivision(session, division.id)) return true;
  const ownLevels = session.activeLevelId ? session.courseLevelIds : session.scope.levelIds;
  return ownLevels.includes(division.levelId as number);
};

/**
 * Qué puede hacer la persona con la propuesta de un curso. Propone la docente a cargo; la conducción del nivel
 * también puede cargarla (por ejemplo, si la docente está de licencia) y es quien designa a la docente a cargo.
 */
export const proposalAccess = (session: SchoolSession, division: Pick<Division, 'id' | 'levelId'>, homeroomId: number | null) => {
  const leads = inScope(session, division) && (session.can(Entity.SCHOOL, Action.UPDATE) || session.can(Entity.GRADES, Action.UPDATE_ANY));
  const isHomeroom = homeroomId === session.userId;
  return {
    isHomeroom,
    canView: isHomeroom || leads || (inScope(session, division) && session.can(Entity.GRADES, Action.READ)),
    canPropose: isHomeroom || leads,
    canDesignate: session.can(Entity.SCHOOL, Action.UPDATE) || session.courseLevelIds.includes(division.levelId as number),
  };
};

/**
 * ¿Los que siguen su recorrido promueven o egresan? Egresan los del último año del último nivel que tiene el colegio.
 * Se calcula con los cursos del mismo ciclo, sin necesitar que exista el ciclo siguiente.
 */
export const passOutcomeOf = (division: { levelId: number; gradeYear: number; levelType: string }, siblings: Array<{ levelId: number; gradeYear: number }>, levels: Array<Pick<Level, 'id' | 'type'>>) => {
  if (siblings.some((d) => d.levelId === division.levelId && d.gradeYear === division.gradeYear + 1)) return 'PROMOTED' as const;
  return levels.some((l) => LEVEL_ORDER.indexOf(l.type) > LEVEL_ORDER.indexOf(division.levelType)) ? ('PROMOTED' as const) : ('GRADUATED' as const);
};
