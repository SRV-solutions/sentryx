/**
 * Boletines de ejemplo de los colegios demo: cada nivel sale con un diseño distinto, ya cargado, para poder
 * abrirlos e imprimirlos apenas se crea el colegio.
 *
 *  - Inicial: informe evaluativo con carátula, mensaje a las familias, informe escrito y criterios con escala de logro.
 *  - Primario: documento completo (carátula, hoja institucional con la escala y su columna de aprobado /
 *    desaprobado, aspectos generales, áreas con criterios y PPI, valoraciones actitudinales, inasistencias, ingreso
 *    y egreso, datos adicionales y firma con el nombre de la docente del curso) con cuatro bimestres numéricos y la
 *    nota final como valoración integral de la docente. De 1º a 3º sale solo el nombre del rango; de 4º en adelante,
 *    "8 - Avanzado".
 *  - Secundario: bimestres agrupados en cuatrimestres con nota de cierre, nota final calculada, observaciones y
 *    un texto propio del colegio.
 *
 * Los textos (criterios, mensajes, observaciones) son de ejemplo y están escritos para el demo: cada colegio
 * carga los suyos desde Administración → Boletín.
 */
import * as M from '../models';
import type { ReportCardConfig } from '../models/school/reportCards';
import { isRegularPeriod } from '../models/school/academics';
import type { LevelType } from '../constants/school';
import { REPORT_CARD_PRESETS } from './reportCards';
import { applyGradingScheme, addFinalPeriod, addSummaryPeriods, suggestRanges } from './academicSetup';
import { nationalHolidays } from './holidays';

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

// ---------------- Notas de ejemplo ----------------

/** Rendimiento de base de un alumno en una materia: la mayoría entre 6 y 9, y alguno en riesgo. */
const demoBase = (studentId: number, subjectId: number) => {
  const h = studentId * 7 + subjectId * 3;
  return h % 11 === 0 ? 4 : 6 + (h % 4);
};
/** Nota de un período (`step` = 0 para el primero): la base con una variación de un punto. */
export const demoNumeric = (studentId: number, subjectId: number, step: number) => clamp(demoBase(studentId, subjectId) + ((studentId + subjectId + step * 2) % 3) - 1, 2, 10);
/** La misma nota llevada a la escala conceptual del nivel (ordenada de mejor a peor). */
export const demoConceptual = (scale: string[], value: number) => scale[clamp(Math.floor((10 - value) / (10 / scale.length)), 0, scale.length - 1)];

const NARRATIVES: Record<string, [string, string]> = {
  Sala: [
    '{n} se integró al grupo con alegría. Disfruta de los juegos en los rincones y de los momentos de ronda, donde cuenta lo que hizo y escucha a sus compañeros. Va ganando autonomía en las rutinas de la sala.',
    '{n} participa con entusiasmo de las propuestas. Avanzó en el uso de los materiales de plástica y en el reconocimiento de su nombre. Comparte los juegos y resuelve las pequeñas diferencias con ayuda de la docente.',
  ],
  Música: [
    '{n} disfruta de las canciones y acompaña con instrumentos de percusión siguiendo el pulso.',
    '{n} reconoce las canciones del repertorio y se anima a cantar frente al grupo.',
  ],
  'Educación Física': [
    '{n} explora distintas formas de desplazarse y participa de los juegos grupales respetando las consignas.',
    '{n} mejoró la coordinación en saltos y lanzamientos. Juega con otros y cuida a sus compañeros.',
  ],
};
const narrativeFor = (subject: string, firstName: string, step: number) =>
  (NARRATIVES[subject]?.[step % 2] ?? '{n} participa con entusiasmo de las propuestas y avanza en su autonomía.').replace('{n}', firstName);

const observationFor = (value: number) =>
  value >= 8 ? 'Se destaca por su participación y su compromiso con la materia.' : value < 6 ? 'Necesita reforzar los contenidos del período. Se sugiere consultar las dudas en clase.' : 'Avanza de manera sostenida. Conviene mantener el ritmo de estudio.';

type PeriodLike = Pick<M.GradingPeriod, 'id' | 'kind' | 'groupName' | 'summaryOf' | 'isFinal'>;

/**
 * Nota de un alumno en una materia para un período cualquiera del nivel: los períodos comunes salen de
 * `demoNumeric`; el cierre de cuatrimestre promedia sus bimestres y la nota final, todo el año.
 */
export const demoGrade = (o: { periods: PeriodLike[]; period: PeriodLike; studentId: number; subjectId: number; subjectName: string; firstName: string; scale: string[] }) => {
  const regular = o.periods.filter(isRegularPeriod);
  const step = (p: PeriodLike) => regular.findIndex((r) => r.id === p.id);
  const valueOf = (p: PeriodLike) => demoNumeric(o.studentId, o.subjectId, step(p));
  const average = (list: PeriodLike[]) => Math.round(list.reduce((sum, p) => sum + valueOf(p), 0) / Math.max(1, list.length));
  const value = o.period.isFinal ? average(regular) : o.period.summaryOf ? average(regular.filter((r) => r.groupName === o.period.summaryOf)) : valueOf(o.period);
  // Una observación cada tanto, en el segundo período: aparece en la sección "Observaciones" del boletín
  // (en los informes escritos no hace falta: el informe ya lo cuenta).
  const observed = isRegularPeriod(o.period) && o.period.kind !== 'NARRATIVE' && step(o.period) === 1 && (o.studentId + o.subjectId) % 9 === 0;
  return {
    numericValue: o.period.kind === 'NUMERIC' ? value : null,
    conceptualValue: o.period.kind === 'CONCEPTUAL' ? demoConceptual(o.scale, value) : null,
    narrative: o.period.kind === 'NARRATIVE' ? narrativeFor(o.subjectName, o.firstName, Math.max(0, step(o.period))) : null,
    observation: observed ? observationFor(value) : null,
  };
};

// ---------------- Esquema de evaluación de cada nivel ----------------

/**
 * Deja los períodos de cada nivel como los necesita su boletín de ejemplo, todos con fechas (el ciclo repartido en
 * partes iguales): Primario con cuatro bimestres numéricos y «Nota final»; Secundario con la nota de cada cuatrimestre.
 * Se llama antes de cargar notas.
 */
export const setupDemoGrading = async (schoolId: number, year: M.AcademicYear, levels: Partial<Record<LevelType, M.Level>>) => {
  const primario = levels.PRIMARIO;
  if (primario) {
    // Se aprueba con 4, como en la escala del modelo («En proceso» ya es aprobado).
    await primario.update({ settings: { ...primario.settings, gradingMode: 'NUMERIC', passingGrade: 4 } });
    if (year.startDate && year.endDate) await applyGradingScheme(schoolId, year.id, 'BIMESTRAL', suggestRanges(year.startDate, year.endDate, 4), [primario.id]);
  }
  const periods = new Map<LevelType, M.GradingPeriod[]>();
  for (const level of Object.values(levels)) {
    const find = () => M.GradingPeriod.findAll({ where: { levelId: level.id, academicYearId: year.id }, order: [['order', 'ASC']] });
    const regular = (await find()).filter(isRegularPeriod);
    if (year.startDate && year.endDate) {
      const ranges = suggestRanges(year.startDate, year.endDate, regular.length);
      for (const [i, p] of regular.entries()) await p.update(ranges[i]);
    }
    if (level.type === 'SECUNDARIO' && regular.some((p) => p.groupName)) await addSummaryPeriods(schoolId, level.id, year.id);
    if (level.type === 'PRIMARIO' && regular.length) await addFinalPeriod(level, year.id);
    periods.set(level.type, await find());
  }
  return periods;
};

/**
 * Períodos que las familias ya ven publicados: el primero y los que terminaron (con su nota de cuatrimestre).
 * El resto queda sin publicar, para mostrar en vivo «Publicar boletín a familias».
 */
export const demoPublishedPeriods = (periods: M.GradingPeriod[], today = new Date().toISOString().slice(0, 10)) =>
  periods.filter((p, i) => !p.isFinal && (i === 0 || (!!p.endDate && p.endDate < today)));

/**
 * Días de clase salteados de los meses anteriores (uno cada dos semanas, sin feriados), para que el boletín
 * muestre inasistencias en todos los períodos y no solo en las últimas semanas. `before` = primer día ya cubierto.
 */
export const demoEarlierSchoolDays = (year: M.AcademicYear, before: string) => {
  if (!year.startDate) return [];
  const holidays = new Set(nationalHolidays(year.year).filter((h) => h.kind !== 'EFEMERIDE').map((h) => h.date));
  const out: string[] = [];
  const d = new Date(`${year.startDate}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 4);
  for (; out.length < 24; d.setUTCDate(d.getUTCDate() + 13)) {
    while (d.getUTCDay() === 0 || d.getUTCDay() === 6 || holidays.has(d.toISOString().slice(0, 10))) d.setUTCDate(d.getUTCDate() + 1);
    const date = d.toISOString().slice(0, 10);
    if (date >= before || (year.endDate && date > year.endDate)) break;
    out.push(date);
  }
  return out;
};

// ---------------- Diseño, criterios y valoraciones ----------------

const preset = (key: string): ReportCardConfig => JSON.parse(JSON.stringify(REPORT_CARD_PRESETS.find((p) => p.key === key)!.config));
const FOOTER = 'Colegio de demostración: los datos de este documento son ficticios.';

/** Diseño de ejemplo de cada nivel, a partir de los modelos que ofrece el editor. */
export const demoReportConfig = (level: LevelType, names: { director?: string; rector?: string; preceptor?: string } = {}): ReportCardConfig => {
  if (level === 'INICIAL') {
    return {
      ...preset('INICIAL'),
      institutional: {
        enabled: true,
        title: 'A las familias',
        text: 'Este informe cuenta cómo vivió cada niña y cada niño el período: sus juegos, sus vínculos y sus aprendizajes.\n\nNo es una calificación. Es una mirada que acompaña el recorrido de cada uno, con sus tiempos y sus modos de aprender. Los invitamos a leerlo en familia y a conversar con la docente de la sala cuando lo necesiten.\n\n(Texto de ejemplo: cada colegio escribe el suyo.)',
      },
      footer: FOOTER,
    };
  }
  if (level === 'PRIMARIO') {
    const base = preset('CABA_PRIMARIA');
    return {
      ...base,
      institutional: {
        ...base.institutional,
        text: 'Formar personas curiosas, solidarias y responsables, capaces de aprender con otros y de cuidar lo que es de todos.\n\nAcompañamos a cada estudiante para que encuentre su mejor manera de aprender y llegue tan lejos como pueda.\n\n(Texto de ejemplo: cada colegio escribe el suyo.)',
      },
      signatures: base.signatures.map((s) => (s.label === 'Director/a' ? { ...s, name: names.director ?? '' } : s)),
      footer: FOOTER,
    };
  }
  const base = preset('CABA_SECUNDARIA');
  return {
    ...base,
    blocks: [
      {
        title: 'Cómo leer este boletín',
        text: 'Cada cuatrimestre tiene dos bimestres. El primero se informa con una valoración conceptual y el segundo con una nota numérica. El cuatrimestre cierra con una nota de 1 a 10 y la nota final es el promedio de los dos cuatrimestres. La materia se aprueba con 6 o más.\n\n(Texto de ejemplo: cada colegio escribe el suyo.)',
      },
    ],
    signatures: base.signatures.map((s) => (s.label === 'Rector/a' ? { ...s, name: names.rector ?? '' } : s.label === 'Preceptor/a' ? { ...s, name: names.preceptor ?? '' } : s)),
    footer: FOOTER,
  };
};

interface CriteriaSpec {
  /** Criterios por materia (por nombre). */
  subjects: Record<string, string[]>;
  /** Áreas que no son una materia, cada una con sus criterios. */
  attitudinal: Array<{ area: string; items: string[] }>;
}
const DEMO_CRITERIA: Partial<Record<LevelType, CriteriaSpec>> = {
  INICIAL: {
    subjects: {
      Sala: [
        'Participa de los juegos y de las propuestas de la sala.',
        'Se expresa con palabras y cuenta lo que le pasa.',
        'Explora materiales y disfruta de las actividades de plástica.',
        'Gana autonomía en las rutinas de higiene y de orden.',
      ],
    },
    attitudinal: [{ area: 'Vínculos y convivencia', items: ['Comparte los materiales y espera su turno.', 'Se integra al grupo y respeta los acuerdos de la sala.'] }],
  },
  PRIMARIO: {
    subjects: {
      'Prácticas del Lenguaje': ['Lee con fluidez y comprende lo que lee.', 'Escribe textos claros y revisa la ortografía.', 'Se expresa oralmente y escucha a los demás.'],
      Matemática: ['Resuelve problemas eligiendo una estrategia.', 'Opera con números y explica cómo lo hizo.', 'Reconoce figuras y usa medidas.'],
      'Ciencias Naturales': ['Observa, se hace preguntas y registra lo que encuentra.', 'Relaciona lo aprendido con el cuidado del ambiente y de la salud.'],
      'Ciencias Sociales': ['Ubica hechos en el tiempo y en el espacio.', 'Compara formas de vida de distintas épocas y lugares.'],
    },
    attitudinal: [
      { area: 'Convivencia', items: ['Respeta las normas acordadas en el grupo.', 'Resuelve los conflictos dialogando.'] },
      { area: 'Trabajo en el aula', items: ['Cumple con las tareas y trae sus materiales.', 'Trabaja con autonomía y pide ayuda cuando la necesita.'] },
    ],
  },
};

export interface DemoReportStudent { id: number; divisionId: number; level: LevelType; /** Posición dentro del curso (0 = el primero). */ seat: number }

/**
 * Carga el diseño del boletín de cada nivel, sus criterios y las valoraciones de todos los alumnos. En Primario
 * suma los aspectos generales y un alumno por curso con apoyos y PPI en Matemática.
 */
export const addDemoReportCards = async (o: {
  schoolId: number;
  year: M.AcademicYear;
  levels: Partial<Record<LevelType, M.Level>>;
  periods: Map<LevelType, M.GradingPeriod[]>;
  subjects: M.Subject[];
  students: DemoReportStudent[];
  /** Docente de cada curso (carga las valoraciones actitudinales). */
  homeroomOf: Map<number, number>;
  authorId: number;
  names?: { director?: string; rector?: string; preceptor?: string; /** Nombre del colegio: va en «Escuela en la que inició el año». */ school?: string };
  bulk: (model: never, rows: object[]) => Promise<unknown>;
}) => {
  const grades: object[] = [];
  for (const level of Object.values(o.levels)) {
    await M.ReportCardTemplate.create({ schoolId: o.schoolId, levelId: level.id, config: demoReportConfig(level.type, o.names), updatedById: o.authorId });
    const spec = DEMO_CRITERIA[level.type];
    if (!spec) continue;

    // Criterios de cada materia y áreas actitudinales (el área primero: sus criterios la referencian).
    const indicators: Array<{ id: number; subjectId: number | null; attitudinal: boolean }> = [];
    for (const [name, items] of Object.entries(spec.subjects)) {
      for (const subject of o.subjects.filter((s) => s.levelId === level.id && s.name === name)) {
        for (const [order, text] of items.entries()) {
          const row = await M.ReportIndicator.create({ schoolId: o.schoolId, levelId: level.id, subjectId: subject.id, parentId: null, gradeYear: null, text, order });
          indicators.push({ id: row.id, subjectId: subject.id, attitudinal: false });
        }
      }
    }
    for (const [areaOrder, group] of spec.attitudinal.entries()) {
      const area = await M.ReportIndicator.create({ schoolId: o.schoolId, levelId: level.id, subjectId: null, parentId: null, gradeYear: null, text: group.area, order: areaOrder });
      indicators.push({ id: area.id, subjectId: null, attitudinal: true });
      for (const [order, text] of group.items.entries()) {
        const row = await M.ReportIndicator.create({ schoolId: o.schoolId, levelId: level.id, subjectId: null, parentId: area.id, gradeYear: null, text, order });
        indicators.push({ id: row.id, subjectId: null, attitudinal: true });
      }
    }

    // Valoración de cada criterio en los períodos comunes (el cierre de cuatrimestre y la nota final no llevan criterios).
    const regular = (o.periods.get(level.type) ?? []).filter(isRegularPeriod);
    const scale = level.settings.conceptualScale;
    for (const student of o.students.filter((s) => s.level === level.type)) {
      const author = o.homeroomOf.get(student.divisionId) ?? o.authorId;
      for (const [step, period] of regular.entries()) {
        for (const indicator of indicators) {
          // Cerca de la nota del área; en lo actitudinal, casi todos bien. En los informes (Inicial) la escala es de
          // logro y acompaña el tono del informe escrito: entre «En proceso» y «Logrado».
          const near = indicator.subjectId
            ? clamp(demoNumeric(student.id, indicator.subjectId, step) + ((student.id + indicator.id) % 3) - 1, 2, 10)
            : 6 + ((student.id + indicator.id + step) % 5);
          const value = period.kind === 'NARRATIVE' ? clamp(near + 2, 5, 10) : near;
          grades.push({
            schoolId: o.schoolId, indicatorId: indicator.id, studentId: student.id, divisionId: student.divisionId, periodId: period.id,
            numericValue: period.kind === 'NUMERIC' ? value : null,
            conceptualValue: period.kind === 'NUMERIC' ? null : demoConceptual(scale, value),
            updatedById: author,
          });
        }
      }
    }
  }
  await o.bulk(M.IndicatorGrade as never, grades);

  // Datos del alumno en Primario: aspectos generales (un alumno por curso con apoyos y Proyecto Pedagógico Individual
  // en Matemática), ingreso al colegio y datos adicionales. Domicilios y teléfonos inventados.
  const primario = o.levels.PRIMARIO;
  if (primario) {
    const math = o.subjects.find((s) => s.levelId === primario.id && s.name === 'Matemática');
    const entryDate = o.year.startDate ? o.year.startDate.split('-').reverse().join('/') : '';
    const STREETS = ['Los Aromos', 'Las Acacias', 'Los Ceibos', 'Los Jazmines', 'Las Magnolias', 'Los Tilos', 'Los Paraísos'];
    await o.bulk(
      M.StudentReportData as never,
      o.students
        .filter((s) => s.level === 'PRIMARIO')
        .map((s) => {
          const supported = s.seat === 4;
          return {
            schoolId: o.schoolId, studentId: s.id, academicYearId: o.year.id,
            general: {
              promocion: 'No', apoyos: supported ? 'Sí' : 'No', ...(supported ? { cuales: 'Maestra de apoyo a la inclusión' } : {}),
              ...(o.names?.school ? { _entry_school: o.names.school } : {}), ...(entryDate ? { _entry_date: entryDate } : {}),
              domicilio: `${STREETS[s.id % STREETS.length]} ${100 + ((s.id * 37) % 1900)} (domicilio de ejemplo)`,
              telefono: `11 5555-${String(1000 + ((s.id * 13) % 9000))}`,
            },
            ppiSubjectIds: supported && math ? [math.id] : [],
            updatedById: o.authorId,
          };
        })
    );
  }
};
