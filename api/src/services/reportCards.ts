import { Op } from 'sequelize';
import {
  AcademicYear, Attendance, Division, Enrollment, Grade, GradingPeriod, IndicatorGrade, Level, ReportCardPublication,
  ReportCardTemplate, ReportIndicator, School, Student, StudentReportData, Subject, TeachingAssignment,
} from '../models';
import { ENTRY_EXIT_KEYS } from '../models/school/reportCards';
import type { ReportCardConfig, ScaleBand } from '../models/school/reportCards';
import { User } from '../models';
import type { LevelType } from '../constants/school';
import { isAtRisk, finalSourcesOf, finalGradeOf } from './grades';
import { hasLoweredGrade, priorApprovalsFor, repeaterGradeOf } from './promotionRules';
import { resolveLogo } from './branding';

/**
 * BOLETÍN CONFIGURABLE
 *  - Cada nivel tiene su diseño (ReportCardTemplate): secciones, textos, escala con nombres, firmas.
 *  - Cada área puede tener criterios (ReportIndicator) que se valoran por período, además de la nota del área.
 *  - Sin plantilla guardada, el boletín sale como siempre (DEFAULT_REPORT_CARD_CONFIG).
 */

export const DEFAULT_REPORT_CARD_CONFIG: ReportCardConfig = {
  title: 'Boletín de calificaciones',
  headerLines: [],
  cover: false,
  institutional: { enabled: false, title: 'Nuestra escuela', text: '' },
  bands: [],
  labelOnlyYears: [],
  showScale: false,
  general: { enabled: false, title: 'Aspectos generales', fields: [] },
  additional: { enabled: false, title: 'Datos adicionales', fields: [] },
  ppi: false,
  indicators: true,
  attitudinal: { enabled: true, title: 'Valoraciones actitudinales' },
  attendance: false,
  finalColumn: true,
  observations: true,
  entryExit: false,
  blocks: [],
  signatures: [
    { label: 'Firma docente / preceptor', name: '' },
    { label: 'Firma dirección', name: '' },
    { label: 'Firma familia', name: '' },
  ],
  footer: '',
};

/** Completa lo que falte con los valores por defecto (plantillas guardadas antes de sumar una opción). */
export const mergeConfig = (stored?: Partial<ReportCardConfig> | null): ReportCardConfig => ({
  ...DEFAULT_REPORT_CARD_CONFIG,
  ...(stored ?? {}),
  institutional: { ...DEFAULT_REPORT_CARD_CONFIG.institutional, ...(stored?.institutional ?? {}) },
  general: { ...DEFAULT_REPORT_CARD_CONFIG.general, ...(stored?.general ?? {}) },
  additional: { ...DEFAULT_REPORT_CARD_CONFIG.additional, ...(stored?.additional ?? {}) },
  attitudinal: { ...DEFAULT_REPORT_CARD_CONFIG.attitudinal, ...(stored?.attitudinal ?? {}) },
});

/** Claves de los datos del alumno que usa un diseño: las de sus secciones activas y, si lleva el cuadro, las de ingreso y egreso. */
export const reportDataKeys = (config: ReportCardConfig) =>
  new Set<string>([
    ...(config.general.enabled ? config.general.fields.map((f) => f.key) : []),
    ...(config.additional.enabled ? config.additional.fields.map((f) => f.key) : []),
    ...(config.entryExit ? ENTRY_EXIT_KEYS : []),
  ]);

/** Diseño del nivel. Con academicYearId, el propio de ese ciclo si lo tiene (historial importado con otro formato). */
export const templateFor = async (levelId: number, academicYearId?: number | null) => {
  const rows = await ReportCardTemplate.findAll({ where: { levelId, academicYearId: academicYearId ? { [Op.or]: [null, academicYearId] } : null } });
  const template = rows.find((t) => t.academicYearId !== null) ?? rows[0];
  return { config: mergeConfig(template?.config), isDefault: !template, updatedAt: template?.updatedAt ?? null };
};

/** Nombre del rango al que pertenece una nota: 8 → "Avanzado". */
export const bandLabel = (bands: ScaleBand[], value: number | null) => {
  if (value === null || !bands.length) return null;
  return bands.find((b) => value >= b.min && value <= b.max)?.label ?? bands.find((b) => Math.round(value) >= b.min && Math.round(value) <= b.max)?.label ?? null;
};

const FAMILY_SIGNATURES = [{ label: 'Firma padre / madre / tutor', name: '' }];

export interface ReportCardPreset {
  key: string;
  label: string;
  /** Para qué niveles se ofrece. */
  levels: LevelType[];
  description: string;
  /** Qué conviene tener configurado en Calificaciones para que el modelo cierre. */
  needs: string;
  config: ReportCardConfig;
}

/**
 * Modelos de partida. Son un punto de arranque: cada colegio los ajusta (los textos de la escala y de los criterios
 * los define la institución según la normativa de su jurisdicción y su gestión).
 */
export const REPORT_CARD_PRESETS: ReportCardPreset[] = [
  {
    key: 'SIMPLE',
    label: 'Simple',
    levels: ['INICIAL', 'PRIMARIO', 'SECUNDARIO'],
    description: 'Una hoja con las materias, las notas de cada período y las firmas.',
    needs: '',
    config: DEFAULT_REPORT_CARD_CONFIG,
  },
  {
    key: 'CABA_PRIMARIA',
    label: 'Primaria · CABA',
    levels: ['PRIMARIO'],
    description: 'Carátula, hoja institucional con la escala, aspectos generales, áreas con criterios y PPI, valoraciones actitudinales, inasistencias e ingreso/egreso.',
    needs: 'Nota numérica de 1 a 10 y cuatro bimestres. La nota final es una valoración integral del docente, no un promedio: activá «Nota final a cargo del docente» en Calificaciones y sale como una columna más (el modelo trae apagado el promedio calculado).',
    config: {
      ...DEFAULT_REPORT_CARD_CONFIG,
      title: 'Documento de Evaluación y Calificación',
      headerLines: ['Ministerio de Educación', 'Gobierno de la Ciudad de Buenos Aires'],
      cover: true,
      institutional: { enabled: true, title: 'Nuestra escuela tiene como ideal', text: '' },
      bands: [
        { label: 'Destacado', min: 10, max: 10, description: 'Se apropió de los contenidos y los integra de manera sobresaliente.', group: 'Aprobado' },
        { label: 'Avanzado', min: 8, max: 9.99, description: 'Se apropió de los contenidos y los integra de manera muy satisfactoria.', group: 'Aprobado' },
        { label: 'Alcanzado', min: 6, max: 7.99, description: 'Se apropió de los contenidos y los integra de manera satisfactoria.', group: 'Aprobado' },
        { label: 'En proceso', min: 4, max: 5.99, description: 'Se apropió de algunos contenidos esenciales; necesita más tiempo y apoyos para avanzar.', group: 'Aprobado' },
        { label: 'No alcanzó los objetivos', min: 1, max: 3.99, description: 'Todavía no se apropió de los contenidos esenciales; requiere acompañamiento específico.', group: 'Desaprobado' },
      ],
      // Primer ciclo (1º a 3º): solo la valoración conceptual.
      labelOnlyYears: [1, 2, 3],
      showScale: true,
      general: {
        enabled: true,
        title: 'Aspectos generales',
        fields: [
          { key: 'promocion', label: '¿Promocionó con acompañamiento?', type: 'YESNO' },
          { key: 'apoyos', label: '¿Posee apoyos / acompañamiento?', type: 'YESNO' },
          { key: 'cuales', label: '¿Cuáles?', type: 'TEXT' },
        ],
      },
      additional: {
        enabled: true,
        title: 'Datos adicionales',
        fields: [
          { key: 'domicilio', label: 'Domicilio', type: 'TEXT' },
          { key: 'telefono', label: 'Teléfono', type: 'TEXT' },
          { key: 'cambio_domicilio', label: 'Cambio de domicilio', type: 'TEXT' },
        ],
      },
      ppi: true,
      attendance: true,
      finalColumn: false,
      entryExit: true,
      signatures: [{ label: 'Director/a', name: '' }, { label: 'Docente', name: '', courseTeacher: true }, ...FAMILY_SIGNATURES, { label: 'Firma del estudiante', name: '' }],
    },
  },
  {
    key: 'CABA_SECUNDARIA',
    label: 'Secundaria · CABA',
    levels: ['SECUNDARIO'],
    description: 'Materias por bimestre y cuatrimestre con nota final, inasistencias, observaciones y firmas de rectoría, preceptoría y familia.',
    needs: 'Cuatro bimestres en dos cuatrimestres: 1º y 3º bimestre con valoración conceptual (En proceso, Suficiente, Avanzado) y nota numérica de 1 a 10 al cierre de cada cuatrimestre. Se acredita con 6.',
    config: {
      ...DEFAULT_REPORT_CARD_CONFIG,
      title: 'Boletín de calificaciones',
      headerLines: ['Ministerio de Educación', 'Gobierno de la Ciudad de Buenos Aires'],
      attendance: true,
      signatures: [{ label: 'Rector/a', name: '' }, { label: 'Preceptor/a', name: '' }, ...FAMILY_SIGNATURES, { label: 'Firma del estudiante', name: '' }],
    },
  },
  {
    key: 'PBA_PRIMARIA',
    label: 'Primaria · Provincia de Buenos Aires',
    levels: ['PRIMARIO'],
    description: 'Áreas por trimestre con criterios, inasistencias, observaciones y firmas.',
    needs: 'Primer ciclo con valoración conceptual y segundo ciclo con nota numérica de 1 a 10 (se aprueba con 7).',
    config: {
      ...DEFAULT_REPORT_CARD_CONFIG,
      title: 'Boletín de calificaciones',
      headerLines: ['Dirección General de Cultura y Educación', 'Provincia de Buenos Aires'],
      attendance: true,
      signatures: [{ label: 'Director/a', name: '' }, { label: 'Maestro/a', name: '' }, ...FAMILY_SIGNATURES],
    },
  },
  {
    key: 'PBA_SECUNDARIA',
    label: 'Secundaria · Provincia de Buenos Aires',
    levels: ['SECUNDARIO'],
    description: 'Materias por cuatrimestre con valoración preliminar y calificación, inasistencias, observaciones y firmas.',
    needs: 'Dos cuatrimestres, cada uno con una valoración preliminar (TEA, TEP, TED) y una calificación numérica de 1 a 10 al cierre. Se aprueba con 7. En Calificaciones: modo mixto, escala conceptual TEA, TEP, TED y renombrar los períodos.',
    config: {
      ...DEFAULT_REPORT_CARD_CONFIG,
      title: 'Boletín de calificaciones',
      headerLines: ['Dirección General de Cultura y Educación', 'Provincia de Buenos Aires'],
      attendance: true,
      signatures: [{ label: 'Director/a', name: '' }, { label: 'Preceptor/a', name: '' }, ...FAMILY_SIGNATURES, { label: 'Firma del estudiante', name: '' }],
    },
  },
  {
    key: 'INICIAL',
    label: 'Inicial · informe',
    levels: ['INICIAL'],
    description: 'Carátula, hoja institucional, informe escrito de cada período y criterios con escala de logro.',
    needs: 'Períodos de tipo informe.',
    config: {
      ...DEFAULT_REPORT_CARD_CONFIG,
      title: 'Informe evaluativo',
      cover: true,
      institutional: { enabled: true, title: 'A las familias', text: '' },
      finalColumn: false,
      attendance: true,
      signatures: [{ label: 'Director/a', name: '' }, { label: 'Docente de sala', name: '' }, ...FAMILY_SIGNATURES],
    },
  },
];

// ---------------- Criterios ----------------

/** Criterios que le tocan a un curso: primero los generales del nivel y después los propios de su año, cada grupo en su orden. */
export const indicatorsForDivision = async (division: Pick<Division, 'levelId' | 'gradeYear'>, onlyActive = true) =>
  (
    await ReportIndicator.findAll({
      where: { levelId: division.levelId, gradeYear: { [Op.or]: [null, division.gradeYear] }, ...(onlyActive ? { active: true } : {}) } as never,
      order: [['order', 'ASC'], ['id', 'ASC']],
    })
  ).sort((a, b) => Number(a.gradeYear !== null) - Number(b.gradeYear !== null));

type CellValue = { numericValue: number | null; conceptualValue: string | null };

// ---------------- Armado del boletín ----------------

/**
 * Boletines de un grupo de alumnos de un mismo curso (uno solo desde la ficha, todos al imprimir el curso).
 * Las familias y los estudiantes reciben solo los períodos publicados.
 */
export const buildReportCards = async (opts: { divisionId: number; studentIds: number[]; onlyPublished: boolean }) => {
  const division = await Division.findByPk(opts.divisionId, { include: [{ model: Level }] });
  if (!division?.Level || !opts.studentIds.length) return [];
  const level = division.Level;

  const [school, year, periods, assignments, grades, publications, template, levelIndicators, indicatorGrades, reportData, students] = await Promise.all([
    School.findByPk(division.schoolId as number, { attributes: ['id', 'name', 'cue', 'address', 'logoUrl'] }),
    AcademicYear.findByPk(division.academicYearId as number, { attributes: ['id', 'year', 'isCurrent'] }),
    GradingPeriod.findAll({ where: { levelId: level.id, academicYearId: division.academicYearId }, order: [['order', 'ASC']] }),
    TeachingAssignment.findAll({ where: { divisionId: division.id }, include: [{ model: Subject, attributes: ['id', 'name'] }, { model: User, as: 'Teacher', attributes: ['id', 'firstName', 'lastName'] }] }),
    Grade.findAll({ where: { studentId: opts.studentIds, divisionId: division.id } }),
    ReportCardPublication.findAll({ where: { divisionId: division.id }, attributes: ['periodId', 'publishedAt'], raw: true }),
    templateFor(level.id, division.academicYearId as number),
    indicatorsForDivision(division, false),
    IndicatorGrade.findAll({ where: { studentId: opts.studentIds, divisionId: division.id } }),
    StudentReportData.findAll({ where: { studentId: opts.studentIds, academicYearId: division.academicYearId } }),
    Student.findAll({ where: { id: opts.studentIds }, attributes: ['id', 'firstName', 'lastName', 'dni'], order: [['lastName', 'ASC'], ['firstName', 'ASC']] }),
  ]);
  const config = template.config;

  const publishedIds = new Set(publications.map((p) => p.periodId as number));
  const visiblePeriods = opts.onlyPublished ? periods.filter((p) => publishedIds.has(p.id)) : periods;
  const visibleIds = new Set(visiblePeriods.map((p) => p.id));

  // Inasistencias por período: suma del valor en faltas dentro de las fechas de cada período (no las notas de cierre).
  const datedPeriods = visiblePeriods.filter((p) => !p.summaryOf && !p.isFinal && p.startDate && p.endDate);
  const absences = config.attendance && datedPeriods.length
    ? await Attendance.findAll({
        where: {
          studentId: opts.studentIds,
          divisionId: division.id,
          status: { [Op.ne]: 'PRESENTE' },
          date: { [Op.between]: [datedPeriods.map((p) => p.startDate!).sort()[0], datedPeriods.map((p) => p.endDate!).sort().slice(-1)[0]] },
        },
        attributes: ['studentId', 'date', 'value', 'justified'],
      })
    : [];

  const subjectNames = new Map<number, string>();
  assignments.forEach((a) => a.Subject && subjectNames.set(a.Subject.id, a.Subject.name));
  // Materias con notas en el curso pero sin docente asignado (boletines importados): también salen, con su nombre.
  const subjectOfIndicator = new Map(levelIndicators.filter((i) => i.subjectId !== null).map((i) => [i.id, i.subjectId as number]));
  const gradedSubjects = new Set([...grades.map((g) => g.subjectId as number), ...indicatorGrades.flatMap((g) => subjectOfIndicator.get(g.indicatorId as number) ?? [])]);
  const unnamed = [...gradedSubjects].filter((id) => !subjectNames.has(id));
  if (unnamed.length) (await Subject.findAll({ where: { id: unnamed }, attributes: ['id', 'name'] })).forEach((s) => subjectNames.set(s.id, s.name));
  // En un ciclo anterior salen los criterios con los que se evaluó a ese curso, no los que se agregaron después.
  const usedIndicators = year?.isCurrent
    ? null
    : new Set((await IndicatorGrade.findAll({ where: { divisionId: division.id }, attributes: ['indicatorId'], group: ['indicatorId'], raw: true })).map((g) => g.indicatorId as number));
  const indicators = usedIndicators
    ? levelIndicators.filter((i) => usedIndicators.has(i.id) || levelIndicators.some((c) => c.parentId === i.id && usedIndicators.has(c.id)))
    : levelIndicators;
  /** Nota final: la que carga la docente (valoración integral) si el nivel la tiene; si no, el promedio. */
  const finalSources = finalSourcesOf(periods);
  // Quien repite aprueba con otra nota las materias que ya había aprobado (si el nivel lo configuró).
  const reducedGrade = repeaterGradeOf(level.settings);
  const priorApprovals = await priorApprovalsFor(division, opts.studentIds);
  const logoUrl = school ? await resolveLogo(school) : null;
  const dataKeys = reportDataKeys(config);
  // Docente del curso: quien dicta más áreas en él (la maestra de grado en Primaria e Inicial). Con empate, ninguno.
  const perTeacher = new Map<number, { name: string; count: number }>();
  assignments.forEach((a) => {
    const t = (a as unknown as { Teacher?: { id: number; firstName: string; lastName: string } }).Teacher;
    if (t) perTeacher.set(t.id, { name: `${t.firstName} ${t.lastName}`.trim(), count: (perTeacher.get(t.id)?.count ?? 0) + 1 });
  });
  const ranked = [...perTeacher.values()].sort((a, b) => b.count - a.count);
  // Si la conducción designó a la docente a cargo del curso, es ella.
  const homeroom = division.homeroomTeacherId ? await User.findByPk(division.homeroomTeacherId, { attributes: ['firstName', 'lastName'] }) : null;
  const courseTeacher = homeroom ? `${homeroom.firstName} ${homeroom.lastName}`.trim() : ranked.length && (ranked.length === 1 || ranked[0].count > ranked[1].count) ? ranked[0].name : null;
  const round = (n: number) => Math.round(n * 100) / 100;

  return students.map((student) => {
    const mine = grades.filter((g) => g.studentId === student.id);
    const mineIndicators = indicatorGrades.filter((g) => g.studentId === student.id && visibleIds.has(g.periodId as number));
    const data = reportData.find((d) => d.studentId === student.id);

    const cellsOf = (indicatorId: number) => {
      const cells: Record<number, CellValue> = {};
      mineIndicators.filter((g) => g.indicatorId === indicatorId).forEach((g) => (cells[g.periodId as number] = { numericValue: g.numericValue, conceptualValue: g.conceptualValue }));
      return cells;
    };
    /** Un criterio dado de baja solo aparece si este alumno ya tenía una valoración. */
    const shown = (list: ReportIndicator[]) =>
      list.map((i) => ({ id: i.id, text: i.text, active: i.active, grades: cellsOf(i.id) })).filter((i) => i.active || Object.keys(i.grades).length).map(({ active: _a, ...rest }) => rest);

    const subjects = new Map(subjectNames);
    mine.forEach((g) => !subjects.has(g.subjectId as number) && subjects.set(g.subjectId as number, 'Materia'));
    const rows = [...subjects.entries()]
      .sort((a, b) => a[1].localeCompare(b[1], 'es'))
      .map(([subjectId, name]) => {
        const lowered = reducedGrade !== null && hasLoweredGrade(priorApprovals, student.id, subjectId, name);
        const passing = lowered ? { ...level.settings, passingGrade: reducedGrade! } : level.settings;
        const byPeriod: Record<number, { numericValue: number | null; conceptualValue: string | null; narrative: string | null; observation: string | null; atRisk: boolean }> = {};
        mine
          .filter((g) => g.subjectId === subjectId && visibleIds.has(g.periodId as number))
          .forEach((g) => {
            byPeriod[g.periodId as number] = { numericValue: g.numericValue, conceptualValue: g.conceptualValue, narrative: g.narrative, observation: g.observation, atRisk: isAtRisk(g, passing) };
          });
        // La valoración integral puede ser numérica o conceptual; las familias la ven recién cuando se publica.
        const final = finalGradeOf(byPeriod, finalSources);
        return {
          subjectId,
          subject: name,
          grades: byPeriod,
          final,
          finalApproved: typeof final === 'number' ? final >= passing.passingGrade : null,
          /** Repite y ya había aprobado esta materia: aprueba con esta nota (si no, no viene). */
          ...(lowered ? { passingGrade: reducedGrade! } : {}),
          ppi: config.ppi && !!data?.ppiSubjectIds?.includes(subjectId),
          indicators: config.indicators ? shown(indicators.filter((i) => i.subjectId === subjectId)) : [],
        };
      });

    const attitudinal = config.attitudinal.enabled
      ? indicators
          .filter((i) => i.subjectId === null && i.parentId === null)
          .map((area) => ({ id: area.id, text: area.text, active: area.active, grades: cellsOf(area.id), indicators: shown(indicators.filter((i) => i.parentId === area.id)) }))
          .filter((a) => a.active || Object.keys(a.grades).length || a.indicators.length)
          .map(({ active: _a, ...rest }) => rest)
      : [];

    const myAbsences = absences.filter((a) => a.studentId === student.id);
    const imported = Object.entries(data?.absences ?? {}).filter(([periodId]) => visibleIds.has(Number(periodId)));
    const attendance = config.attendance
      ? imported.length
        ? { byPeriod: Object.fromEntries(imported.map(([periodId, total]) => [periodId, { total }])) as Record<number, { total: number; unjustified?: number }>, total: round(imported.reduce((s, [, n]) => s + n, 0)) }
        : {
          byPeriod: Object.fromEntries(
            datedPeriods.map((p) => {
              const inPeriod = myAbsences.filter((a) => a.date >= p.startDate! && a.date <= p.endDate!);
              return [p.id, { total: round(inPeriod.reduce((s, a) => s + Number(a.value), 0)), unjustified: round(inPeriod.filter((a) => !a.justified).reduce((s, a) => s + Number(a.value), 0)) }];
            })
          ) as Record<number, { total: number; unjustified?: number }>,
          total: round(myAbsences.filter((a) => datedPeriods.some((p) => a.date >= p.startDate! && a.date <= p.endDate!)).reduce((s, a) => s + Number(a.value), 0)),
        }
      : null;

    return {
      student: { id: student.id, firstName: student.firstName, lastName: student.lastName, dni: student.dni },
      academicYearId: division.academicYearId as number,
      year: year?.year ?? null,
      school: { name: school?.name ?? '', cue: school?.cue ?? null, address: school?.address ?? null, logoUrl },
      division: { id: division.id, name: division.name, shift: division.shift, gradeYear: division.gradeYear, teacher: courseTeacher },
      level: { id: level.id, name: level.name, type: level.type, settings: level.settings },
      periods: visiblePeriods.map((p) => ({ id: p.id, name: p.name, groupName: p.groupName, kind: p.kind, closed: !!p.closedAt, published: publishedIds.has(p.id), summaryOf: p.summaryOf ?? null, isFinal: !!p.isFinal })),
      finalMode: (finalSources.finalPeriodId !== null ? 'MANUAL' : 'AVERAGE') as 'MANUAL' | 'AVERAGE',
      rows,
      attitudinal,
      general: Object.fromEntries(Object.entries(data?.general ?? {}).filter(([k]) => dataKeys.has(k))),
      attendance,
      template: config,
    };
  });
};

/** Boletín de un alumno en un ciclo (el actual o uno anterior: conserva su historial al pasar de grado). */
export const buildReportCard = async (opts: { studentId: number; academicYearId: number; onlyPublished: boolean }) => {
  const enrollment = await Enrollment.findOne({ where: { studentId: opts.studentId, academicYearId: opts.academicYearId }, attributes: ['divisionId'] });
  if (!enrollment) return null;
  const [card] = await buildReportCards({ divisionId: enrollment.divisionId as number, studentIds: [opts.studentId], onlyPublished: opts.onlyPublished });
  return card ?? null;
};
