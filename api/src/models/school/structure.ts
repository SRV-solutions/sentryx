import {
  Model,
  DataTypes,
  InferAttributes,
  InferCreationAttributes,
  CreationOptional,
  ForeignKey,
  NonAttribute,
} from 'sequelize';
import { sequelize } from '../../config/database';
import { LevelType, LevelSettings, LEVEL_TYPES } from '../../constants/school';

/** Datos que van en los documentos que emite el colegio (constancia de alumno regular). */
export interface DocumentSettings {
  /** Ciudad del pie: "se extiende la presente en {city}, a los…". */
  city?: string | null;
  /** Quién firma (ej: "Prof. Ana Gómez") y su cargo (ej: "Secretaria"). Sin nombre, queda la línea para firma y sello. */
  signerName?: string | null;
  signerRole?: string | null;
  /** Las familias (y los estudiantes con cuenta) la descargan solos. Por defecto, sí. */
  familiesCanIssue?: boolean;
}

/** Datos fiscales del colegio: a nombre de quién sale la factura mensual de SRV. Los carga el equipo de Sentryx. */
export interface SchoolFiscalData {
  cuit: string;
  legalName: string;
  /** Condición frente al IVA: RESPONSABLE_INSCRIPTO | EXENTO | MONOTRIBUTO | CONSUMIDOR_FINAL. */
  ivaCondition: string;
  address: string;
}

export class School extends Model<InferAttributes<School>, InferCreationAttributes<School>> {
  declare id: CreationOptional<number>;
  declare name: string;
  declare slug: string;
  declare cue: string | null;
  declare address: string | null;
  declare phone: string | null;
  declare email: string | null;
  declare logoUrl: string | null;
  /** Tope opcional de almacenamiento del colegio entero, en MB (null = sin tope: manda el espacio del plan de cada persona). */
  declare storageQuotaMb: CreationOptional<number | null>;
  declare active: CreationOptional<boolean>;
  /** Colegio de demostración (datos ficticios, creado desde la consola): no se factura. */
  declare isDemo: CreationOptional<boolean>;
  /** Envíos pausados: no sale ningún mail ni push hacia la gente del colegio (services/outbound.ts). */
  declare outboundPaused: CreationOptional<boolean>;
  /** Constancias: quién firma, en qué ciudad y si las familias pueden emitirlas solas. */
  declare documentSettings: CreationOptional<DocumentSettings | null>;
  declare fiscalData: CreationOptional<SchoolFiscalData | null>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
}

School.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    name: { type: DataTypes.STRING(160), allowNull: false },
    slug: { type: DataTypes.STRING(80), allowNull: false, unique: true },
    cue: { type: DataTypes.STRING(20), allowNull: true },
    address: { type: DataTypes.STRING(200), allowNull: true },
    phone: { type: DataTypes.STRING(40), allowNull: true },
    email: { type: DataTypes.STRING(120), allowNull: true },
    logoUrl: { type: DataTypes.STRING(500), allowNull: true },
    storageQuotaMb: { type: DataTypes.INTEGER, allowNull: true },
    active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    isDemo: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    outboundPaused: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    documentSettings: { type: DataTypes.JSONB, allowNull: true },
    fiscalData: { type: DataTypes.JSONB, allowNull: true },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
  },
  { sequelize, modelName: 'School', tableName: 'School' }
);

export class Level extends Model<InferAttributes<Level>, InferCreationAttributes<Level>> {
  declare id: CreationOptional<number>;
  declare schoolId: ForeignKey<School['id']>;
  declare type: LevelType;
  declare name: string;
  declare settings: LevelSettings;
}

Level.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    type: { type: DataTypes.ENUM(...LEVEL_TYPES), allowNull: false },
    name: { type: DataTypes.STRING(60), allowNull: false },
    settings: { type: DataTypes.JSONB, allowNull: false },
  },
  {
    sequelize,
    modelName: 'Level',
    tableName: 'Level',
    timestamps: false,
    indexes: [{ unique: true, fields: ['schoolId', 'type'] }],
  }
);

export class AcademicYear extends Model<InferAttributes<AcademicYear>, InferCreationAttributes<AcademicYear>> {
  declare id: CreationOptional<number>;
  declare schoolId: ForeignKey<School['id']>;
  declare year: number;
  declare startDate: string;
  declare endDate: string;
  declare isCurrent: CreationOptional<boolean>;
}

AcademicYear.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    year: { type: DataTypes.INTEGER, allowNull: false },
    startDate: { type: DataTypes.DATEONLY, allowNull: false },
    endDate: { type: DataTypes.DATEONLY, allowNull: false },
    isCurrent: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  },
  {
    sequelize,
    modelName: 'AcademicYear',
    tableName: 'AcademicYear',
    timestamps: false,
    indexes: [{ unique: true, fields: ['schoolId', 'year'] }],
  }
);

export class Division extends Model<InferAttributes<Division>, InferCreationAttributes<Division>> {
  declare id: CreationOptional<number>;
  declare schoolId: ForeignKey<School['id']>;
  declare levelId: ForeignKey<Level['id']>;
  declare academicYearId: ForeignKey<AcademicYear['id']>;
  /** Ej: "3º B", "Sala de 5 Azul". */
  declare name: string;
  declare gradeYear: number;
  declare section: string | null;
  declare shift: string | null;
  /**
   * Docente a cargo del curso (la maestra de grado o de sala): da el OK de promoción de sus alumnos y firma el boletín.
   * Sin designar, se toma a quien dicta más áreas en el curso.
   */
  declare homeroomTeacherId: CreationOptional<number | null>;
  declare Level?: NonAttribute<Level>;
}

Division.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    name: { type: DataTypes.STRING(60), allowNull: false },
    gradeYear: { type: DataTypes.INTEGER, allowNull: false },
    section: { type: DataTypes.STRING(20), allowNull: true },
    shift: { type: DataTypes.STRING(30), allowNull: true },
    homeroomTeacherId: { type: DataTypes.INTEGER, allowNull: true },
  },
  {
    sequelize,
    modelName: 'Division',
    tableName: 'Division',
    timestamps: false,
    indexes: [{ fields: ['schoolId', 'academicYearId'] }, { unique: true, fields: ['academicYearId', 'levelId', 'name'] }],
  }
);

export class Subject extends Model<InferAttributes<Subject>, InferCreationAttributes<Subject>> {
  declare id: CreationOptional<number>;
  declare schoolId: ForeignKey<School['id']>;
  declare levelId: ForeignKey<Level['id']>;
  declare name: string;
  declare code: string | null;
  /** Año al que corresponde (null = todos los años del nivel). */
  declare gradeYear: number | null;
  /** Carga horaria semanal (horas cátedra). La usa la regla de promoción por carga horaria; sin dato, no cuenta como materia de mucha carga. */
  declare weeklyHours: CreationOptional<number | null>;
  declare active: CreationOptional<boolean>;
}

Subject.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    name: { type: DataTypes.STRING(100), allowNull: false },
    code: { type: DataTypes.STRING(20), allowNull: true },
    gradeYear: { type: DataTypes.INTEGER, allowNull: true },
    weeklyHours: { type: DataTypes.DECIMAL(4, 1), allowNull: true, get() { const v = this.getDataValue('weeklyHours'); return v === null || v === undefined ? null : Number(v); } },
    active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  },
  { sequelize, modelName: 'Subject', tableName: 'Subject', timestamps: false, indexes: [{ fields: ['schoolId', 'levelId'] }] }
);

/** Qué docente dicta qué materia en qué división. Base del alcance docente. */
export class TeachingAssignment extends Model<
  InferAttributes<TeachingAssignment>,
  InferCreationAttributes<TeachingAssignment>
> {
  declare id: CreationOptional<number>;
  declare schoolId: ForeignKey<School['id']>;
  declare divisionId: ForeignKey<Division['id']>;
  declare subjectId: ForeignKey<Subject['id']>;
  declare teacherId: ForeignKey<number>;
  declare Division?: NonAttribute<Division>;
  declare Subject?: NonAttribute<Subject>;
}

TeachingAssignment.init(
  { id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true } },
  {
    sequelize,
    modelName: 'TeachingAssignment',
    tableName: 'TeachingAssignment',
    timestamps: false,
    indexes: [
      { unique: true, fields: ['divisionId', 'subjectId', 'teacherId'] },
      { fields: ['teacherId'] },
    ],
  }
);
