import { Model, DataTypes, InferAttributes, InferCreationAttributes, CreationOptional, ForeignKey } from 'sequelize';
import { sequelize } from '../../config/database';
import type { PendingInstance, PendingStatus, ProposalOutcome } from '../../constants/promotion';

/**
 * OK docente para el cierre de año (Inicial y Primario): lo que la docente del curso propone para cada alumno.
 * La conducción lo ve en la promoción anual y decide; es interno del colegio (las familias no lo ven).
 */
export class PromotionProposal extends Model<InferAttributes<PromotionProposal>, InferCreationAttributes<PromotionProposal>> {
  declare id: CreationOptional<number>;
  declare schoolId: ForeignKey<number>;
  declare academicYearId: ForeignKey<number>;
  declare divisionId: ForeignKey<number>;
  declare studentId: ForeignKey<number>;
  declare outcome: ProposalOutcome;
  /** Fundamento u observación para la conducción. */
  declare note: string | null;
  declare proposedById: ForeignKey<number>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
}

PromotionProposal.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    schoolId: { type: DataTypes.INTEGER, allowNull: false },
    academicYearId: { type: DataTypes.INTEGER, allowNull: false },
    divisionId: { type: DataTypes.INTEGER, allowNull: false },
    studentId: { type: DataTypes.INTEGER, allowNull: false },
    outcome: { type: DataTypes.STRING(12), allowNull: false },
    note: { type: DataTypes.TEXT, allowNull: true },
    proposedById: { type: DataTypes.INTEGER, allowNull: false },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
  },
  {
    sequelize,
    modelName: 'PromotionProposal',
    tableName: 'PromotionProposal',
    indexes: [{ unique: true, fields: ['studentId', 'academicYearId'] }, { fields: ['divisionId'] }, { fields: ['schoolId'] }],
  }
);

/**
 * Materia pendiente de un estudiante (promoción acompañada / previa): pasó de año adeudándola y la recupera
 * durante el ciclo con un docente asignado. El historial de instancias queda en el legajo.
 */
export class PendingSubject extends Model<InferAttributes<PendingSubject>, InferCreationAttributes<PendingSubject>> {
  declare id: CreationOptional<number>;
  declare schoolId: ForeignKey<number>;
  declare studentId: ForeignKey<number>;
  declare subjectId: ForeignKey<number>;
  /** Nombre de la materia cuando quedó pendiente (si después se renombra o se quita, el legajo no cambia). */
  declare subjectName: string;
  /** Ciclo en el que la cursó y no la aprobó, y el curso en el que estaba. */
  declare originYearId: ForeignKey<number>;
  declare originDivisionId: ForeignKey<number> | null;
  /** Año del plan de estudios (ej: 2 → "de 2º año"). */
  declare gradeYear: number | null;
  /** Docente que acompaña y evalúa. Sin asignar, solo la conducción puede cargar. */
  declare teacherId: CreationOptional<ForeignKey<number> | null>;
  declare status: CreationOptional<PendingStatus>;
  declare instances: CreationOptional<PendingInstance[]>;
  /** Nota con la que aprobó y cuándo. */
  declare finalGrade: CreationOptional<number | null>;
  declare resolvedOn: CreationOptional<string | null>;
  declare notes: CreationOptional<string | null>;
  declare createdById: ForeignKey<number>;
  declare updatedById: ForeignKey<number>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
}

PendingSubject.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    schoolId: { type: DataTypes.INTEGER, allowNull: false },
    studentId: { type: DataTypes.INTEGER, allowNull: false },
    subjectId: { type: DataTypes.INTEGER, allowNull: false },
    subjectName: { type: DataTypes.STRING(100), allowNull: false },
    originYearId: { type: DataTypes.INTEGER, allowNull: false },
    originDivisionId: { type: DataTypes.INTEGER, allowNull: true },
    gradeYear: { type: DataTypes.INTEGER, allowNull: true },
    teacherId: { type: DataTypes.INTEGER, allowNull: true },
    status: { type: DataTypes.STRING(12), allowNull: false, defaultValue: 'PENDING' },
    instances: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    finalGrade: { type: DataTypes.DECIMAL(5, 2), allowNull: true, get() { const v = this.getDataValue('finalGrade'); return v === null || v === undefined ? null : Number(v); } },
    resolvedOn: { type: DataTypes.DATEONLY, allowNull: true },
    notes: { type: DataTypes.TEXT, allowNull: true },
    createdById: { type: DataTypes.INTEGER, allowNull: false },
    updatedById: { type: DataTypes.INTEGER, allowNull: false },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
  },
  {
    sequelize,
    modelName: 'PendingSubject',
    tableName: 'PendingSubject',
    indexes: [{ unique: true, fields: ['studentId', 'subjectId', 'originYearId'] }, { fields: ['schoolId', 'status'] }, { fields: ['teacherId'] }],
  }
);
