import { Model, DataTypes, InferAttributes, InferCreationAttributes, CreationOptional, ForeignKey } from 'sequelize';
import { sequelize } from '../../config/database';

/** Etiqueta de un rango de nota numérica: 8 y 9 → "Avanzado". */
export interface ScaleBand {
  label: string;
  min: number;
  max: number;
  /** Texto de la tabla "Descripción de la escala" del boletín. */
  description?: string | null;
  /** Agrupación en la tabla de la escala: "Aprobado", "Desaprobado". Rangos seguidos con el mismo grupo comparten celda. */
  group?: string | null;
}

/** Dato por alumno que define el colegio (pregunta de Sí / No o texto libre). */
export interface ReportField {
  key: string;
  label: string;
  type: 'YESNO' | 'TEXT';
}

/** Claves reservadas de los datos del alumno para el cuadro de ingreso y egreso (las del colegio nunca empiezan con "_"). */
export const ENTRY_EXIT_KEYS = ['_entry_school', '_entry_date', '_exit_date'] as const;

/**
 * Diseño del boletín de un nivel: qué secciones lleva y con qué textos. Lo arma la conducción o secretaría.
 * Todo es opcional: sin plantilla guardada se usa DEFAULT_REPORT_CARD_CONFIG (el boletín simple de siempre).
 */
export interface ReportCardConfig {
  /** Título del documento: "Boletín de calificaciones", "Documento de Evaluación y Calificación"… */
  title: string;
  /** Líneas del encabezado, arriba del nombre del colegio (ministerio, jurisdicción, DIEGEP…). */
  headerLines: string[];
  /** Carátula en hoja aparte con el escudo y los datos del alumno. */
  cover: boolean;
  /** Hoja institucional: ideario, lema, mensaje a las familias. */
  institutional: { enabled: boolean; title: string; text: string };
  /** Rangos de la nota numérica con su nombre (vacío = solo el número). */
  bands: ScaleBand[];
  /** Años o grados donde se imprime solo el nombre del rango, sin el número (primer ciclo conceptual). */
  labelOnlyYears: number[];
  /** Mostrar la tabla que explica la escala. */
  showScale: boolean;
  /** Datos por alumno que carga el colegio: "¿Promocionó con acompañamiento?", "¿Posee apoyos?"… */
  general: { enabled: boolean; title: string; fields: ReportField[] };
  /** Otros datos por alumno que van al final del documento: domicilio, teléfono, cambio de domicilio… */
  additional: { enabled: boolean; title: string; fields: ReportField[] };
  /** Marca de Proyecto Pedagógico Individual (PPI) por área. */
  ppi: boolean;
  /** Criterios de cada área debajo de su nota. */
  indicators: boolean;
  /** Valoraciones que no son de una materia: convivencia, trabajo en el aula. */
  attitudinal: { enabled: boolean; title: string };
  /** Inasistencias de cada período (salen de la asistencia tomada en Sentryx). */
  attendance: boolean;
  /** Columna de nota final. */
  finalColumn: boolean;
  observations: boolean;
  /** Cuadros de ingreso/egreso (con lo cargado en la ficha del alumno) y de cambios de escuela (en blanco, lleva firma). */
  entryExit: boolean;
  /** Textos propios del colegio al final. */
  blocks: Array<{ title: string; text: string }>;
  /** Líneas de firma: cargo o rol y, si quieren, el nombre aclarado. courseTeacher: el nombre sale solo, del docente del curso. */
  signatures: Array<{ label: string; name: string; courseTeacher?: boolean }>;
  footer: string;
}

export class ReportCardTemplate extends Model<InferAttributes<ReportCardTemplate>, InferCreationAttributes<ReportCardTemplate>> {
  declare id: CreationOptional<number>;
  declare schoolId: ForeignKey<number>;
  declare levelId: ForeignKey<number>;
  /** Diseño propio de un ciclo anterior (historial importado con otro formato). null = el diseño del nivel. */
  declare academicYearId: CreationOptional<number | null>;
  declare config: ReportCardConfig;
  declare updatedById: ForeignKey<number>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
}

ReportCardTemplate.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    schoolId: { type: DataTypes.INTEGER, allowNull: false },
    levelId: { type: DataTypes.INTEGER, allowNull: false },
    academicYearId: { type: DataTypes.INTEGER, allowNull: true },
    config: { type: DataTypes.JSONB, allowNull: false },
    updatedById: { type: DataTypes.INTEGER, allowNull: false },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
  },
  { sequelize, modelName: 'ReportCardTemplate', tableName: 'ReportCardTemplate', indexes: [{ unique: true, fields: ['levelId', 'academicYearId'] }] }
);

/**
 * Criterio (indicador) del boletín.
 *  - De una materia: subjectId con valor, parentId null.
 *  - Área actitudinal ("Convivencia"): subjectId y parentId null. También lleva nota propia.
 *  - Criterio de un área actitudinal: parentId = id del área.
 * gradeYear null = vale para todos los años del nivel.
 */
export class ReportIndicator extends Model<InferAttributes<ReportIndicator>, InferCreationAttributes<ReportIndicator>> {
  declare id: CreationOptional<number>;
  declare schoolId: ForeignKey<number>;
  declare levelId: ForeignKey<number>;
  declare subjectId: ForeignKey<number> | null;
  declare parentId: ForeignKey<number> | null;
  declare gradeYear: number | null;
  declare text: string;
  declare order: number;
  /** Quitado del diseño pero con notas cargadas: se conserva para los boletines ya emitidos. */
  declare active: CreationOptional<boolean>;
}

ReportIndicator.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    schoolId: { type: DataTypes.INTEGER, allowNull: false },
    levelId: { type: DataTypes.INTEGER, allowNull: false },
    subjectId: { type: DataTypes.INTEGER, allowNull: true },
    parentId: { type: DataTypes.INTEGER, allowNull: true },
    gradeYear: { type: DataTypes.INTEGER, allowNull: true },
    text: { type: DataTypes.STRING(400), allowNull: false },
    order: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  },
  { sequelize, modelName: 'ReportIndicator', tableName: 'ReportIndicator', timestamps: false, indexes: [{ fields: ['levelId'] }, { fields: ['subjectId'] }] }
);

/** Valoración de un criterio para un alumno en un período. updatedById: quién la cargó por última vez. */
export class IndicatorGrade extends Model<InferAttributes<IndicatorGrade>, InferCreationAttributes<IndicatorGrade>> {
  declare id: CreationOptional<number>;
  declare schoolId: ForeignKey<number>;
  declare indicatorId: ForeignKey<number>;
  declare studentId: ForeignKey<number>;
  declare divisionId: ForeignKey<number>;
  declare periodId: ForeignKey<number>;
  declare numericValue: number | null;
  declare conceptualValue: string | null;
  declare updatedById: ForeignKey<number>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
}

IndicatorGrade.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    schoolId: { type: DataTypes.INTEGER, allowNull: false },
    indicatorId: { type: DataTypes.INTEGER, allowNull: false },
    studentId: { type: DataTypes.INTEGER, allowNull: false },
    divisionId: { type: DataTypes.INTEGER, allowNull: false },
    periodId: { type: DataTypes.INTEGER, allowNull: false },
    numericValue: {
      type: DataTypes.DECIMAL(4, 2),
      allowNull: true,
      get() {
        const v = this.getDataValue('numericValue');
        return v === null || v === undefined ? null : Number(v);
      },
    },
    conceptualValue: { type: DataTypes.STRING(40), allowNull: true },
    updatedById: { type: DataTypes.INTEGER, allowNull: false },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
  },
  {
    sequelize,
    modelName: 'IndicatorGrade',
    tableName: 'IndicatorGrade',
    indexes: [{ unique: true, fields: ['indicatorId', 'studentId', 'periodId'] }, { fields: ['divisionId', 'periodId'] }, { fields: ['studentId'] }],
  }
);

/** Datos del boletín que son del alumno en un ciclo: aspectos generales y áreas con PPI. */
export class StudentReportData extends Model<InferAttributes<StudentReportData>, InferCreationAttributes<StudentReportData>> {
  declare id: CreationOptional<number>;
  declare schoolId: ForeignKey<number>;
  declare studentId: ForeignKey<number>;
  declare academicYearId: ForeignKey<number>;
  /** clave del campo (de general o additional, o una de ENTRY_EXIT_KEYS) → respuesta. */
  declare general: Record<string, string>;
  declare ppiSubjectIds: number[];
  /** Inasistencias por período (id → faltas) importadas de un boletín ya emitido. Con ellas no se usa la asistencia diaria. */
  declare absences: CreationOptional<Record<string, number> | null>;
  declare updatedById: ForeignKey<number>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
}

StudentReportData.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    schoolId: { type: DataTypes.INTEGER, allowNull: false },
    studentId: { type: DataTypes.INTEGER, allowNull: false },
    academicYearId: { type: DataTypes.INTEGER, allowNull: false },
    general: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    ppiSubjectIds: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    absences: { type: DataTypes.JSONB, allowNull: true },
    updatedById: { type: DataTypes.INTEGER, allowNull: false },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
  },
  { sequelize, modelName: 'StudentReportData', tableName: 'StudentReportData', indexes: [{ unique: true, fields: ['studentId', 'academicYearId'] }] }
);
