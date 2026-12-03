import { Model, DataTypes, InferAttributes, InferCreationAttributes, CreationOptional } from 'sequelize';
import { sequelize } from '../../config/database';
import type { Attachment } from './communication';
import type { StudentAudience } from '../../services/studentAudience';

/**
 * DOCUMENTOS DEL COLEGIO.
 *  - EnrollmentCertificate: cada constancia de alumno regular emitida. Lleva un código público para verificarla
 *    (QR o sentryx/verificar/CODIGO) y una foto de los datos al momento de emitirla.
 *  - ConsentForm: una conformidad o autorización (reglamento, salida educativa, uso de imagen) para todo el
 *    colegio, niveles o cursos.
 *  - ConsentResponse: la respuesta de cada alumno (la da cualquier familiar). Se crean todas al publicar, en
 *    PENDING, para poder seguir quién falta.
 */

export interface CertificateSnapshot {
  school: { name: string; cue: string | null; address: string | null; logoUrl: string | null };
  student: { firstName: string; lastName: string; dni: string | null };
  level: string;
  division: string;
  year: number;
  city: string | null;
  signer: { name: string | null; role: string | null };
}

export const CERTIFICATE_ISSUERS = ['FAMILIA', 'ESTUDIANTE', 'PERSONAL'] as const;
export type CertificateIssuer = (typeof CERTIFICATE_ISSUERS)[number];

export class EnrollmentCertificate extends Model<InferAttributes<EnrollmentCertificate>, InferCreationAttributes<EnrollmentCertificate>> {
  declare id: CreationOptional<number>;
  declare schoolId: number;
  declare studentId: number;
  declare academicYearId: number;
  declare divisionId: number;
  /** Código de verificación (10 caracteres sin ambiguos, ej: K7QM3-XP2RA). */
  declare code: string;
  /** "Para ser presentada ante…" (opcional). */
  declare presentedTo: string | null;
  declare issuedById: number;
  declare issuedAs: CertificateIssuer;
  declare snapshot: CertificateSnapshot;
  declare createdAt: CreationOptional<Date>;
}

EnrollmentCertificate.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    schoolId: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'School', key: 'id' } },
    studentId: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'Student', key: 'id' } },
    academicYearId: { type: DataTypes.INTEGER, allowNull: false },
    divisionId: { type: DataTypes.INTEGER, allowNull: false },
    code: { type: DataTypes.STRING(16), allowNull: false, unique: true },
    presentedTo: { type: DataTypes.STRING(120), allowNull: true },
    issuedById: { type: DataTypes.INTEGER, allowNull: false },
    issuedAs: { type: DataTypes.STRING(12), allowNull: false },
    snapshot: { type: DataTypes.JSONB, allowNull: false },
    createdAt: DataTypes.DATE,
  },
  {
    sequelize,
    modelName: 'EnrollmentCertificate',
    tableName: 'EnrollmentCertificate',
    updatedAt: false,
    indexes: [{ fields: ['schoolId', 'studentId', 'createdAt'] }],
  }
);

/** ACCEPT: "Leí y acepto" (reglamentos, normas). CHOICE: "Autorizo / No autorizo" (salidas, uso de imagen). */
export const CONSENT_MODES = ['ACCEPT', 'CHOICE'] as const;
export type ConsentMode = (typeof CONSENT_MODES)[number];
export const CONSENT_STATUSES = ['PENDING', 'ACCEPTED', 'DECLINED'] as const;
export type ConsentStatus = (typeof CONSENT_STATUSES)[number];

export class ConsentForm extends Model<InferAttributes<ConsentForm>, InferCreationAttributes<ConsentForm>> {
  declare id: CreationOptional<number>;
  declare schoolId: number;
  declare academicYearId: number;
  declare title: string;
  declare body: string;
  declare attachments: CreationOptional<Attachment[]>;
  declare audience: StudentAudience;
  declare mode: ConsentMode;
  declare dueDate: string | null;
  /** Alumnos a los que se le pidió (foto al publicar). */
  declare students: number;
  declare closedAt: Date | null;
  declare lastRemindedAt: Date | null;
  declare createdById: number;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
}

ConsentForm.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    schoolId: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'School', key: 'id' } },
    academicYearId: { type: DataTypes.INTEGER, allowNull: false },
    title: { type: DataTypes.STRING(160), allowNull: false },
    body: { type: DataTypes.TEXT, allowNull: false },
    attachments: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    audience: { type: DataTypes.JSONB, allowNull: false },
    mode: { type: DataTypes.STRING(10), allowNull: false },
    dueDate: { type: DataTypes.DATEONLY, allowNull: true },
    students: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    closedAt: { type: DataTypes.DATE, allowNull: true },
    lastRemindedAt: { type: DataTypes.DATE, allowNull: true },
    createdById: { type: DataTypes.INTEGER, allowNull: false },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
  },
  { sequelize, modelName: 'ConsentForm', tableName: 'ConsentForm', indexes: [{ fields: ['schoolId', 'createdAt'] }] }
);

export class ConsentResponse extends Model<InferAttributes<ConsentResponse>, InferCreationAttributes<ConsentResponse>> {
  declare id: CreationOptional<number>;
  declare formId: number;
  declare schoolId: number;
  declare studentId: number;
  /** Curso al publicar (para filtrar y para el alcance de quien sigue las respuestas). */
  declare divisionId: number;
  declare status: CreationOptional<ConsentStatus>;
  declare respondedById: number | null;
  declare respondedAt: Date | null;
  declare comment: string | null;
  /** Constancia de la respuesta (cuándo, desde dónde y con qué dispositivo). */
  declare ip: string | null;
  declare userAgent: string | null;
}

ConsentResponse.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    formId: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'ConsentForm', key: 'id' } },
    schoolId: { type: DataTypes.INTEGER, allowNull: false },
    studentId: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'Student', key: 'id' } },
    divisionId: { type: DataTypes.INTEGER, allowNull: false },
    status: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'PENDING' },
    respondedById: { type: DataTypes.INTEGER, allowNull: true },
    respondedAt: { type: DataTypes.DATE, allowNull: true },
    comment: { type: DataTypes.STRING(500), allowNull: true },
    ip: { type: DataTypes.STRING(64), allowNull: true },
    userAgent: { type: DataTypes.STRING(300), allowNull: true },
  },
  {
    sequelize,
    modelName: 'ConsentResponse',
    tableName: 'ConsentResponse',
    timestamps: false,
    indexes: [{ unique: true, fields: ['formId', 'studentId'] }, { fields: ['studentId', 'status'] }, { fields: ['formId', 'divisionId'] }],
  }
);
