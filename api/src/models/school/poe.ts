import { Model, DataTypes, InferAttributes, InferCreationAttributes, CreationOptional, ForeignKey } from 'sequelize';
import { sequelize } from '../../config/database';
import type { PoeBlock, PoeClass, PoeInstance } from '../../constants/poe';

/**
 * Planilla del POE de una materia en un curso: los días de clase de diciembre y de febrero.
 * El curso ya es de un ciclo lectivo, así que hay una sola por curso y materia.
 */
export class PoeSheet extends Model<InferAttributes<PoeSheet>, InferCreationAttributes<PoeSheet>> {
  declare id: CreationOptional<number>;
  declare schoolId: ForeignKey<number>;
  declare divisionId: ForeignKey<number>;
  declare subjectId: ForeignKey<number>;
  declare classes: CreationOptional<Partial<Record<PoeInstance, PoeClass[]>>>;
  declare updatedById: ForeignKey<number>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
}

PoeSheet.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    schoolId: { type: DataTypes.INTEGER, allowNull: false },
    divisionId: { type: DataTypes.INTEGER, allowNull: false },
    subjectId: { type: DataTypes.INTEGER, allowNull: false },
    classes: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    updatedById: { type: DataTypes.INTEGER, allowNull: false },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
  },
  { sequelize, modelName: 'PoeSheet', tableName: 'PoeSheet', indexes: [{ unique: true, fields: ['divisionId', 'subjectId'] }, { fields: ['schoolId'] }] }
);

/** Un estudiante en la planilla: si está acá, tiene esa materia en el POE. */
export class PoeEntry extends Model<InferAttributes<PoeEntry>, InferCreationAttributes<PoeEntry>> {
  declare id: CreationOptional<number>;
  declare schoolId: ForeignKey<number>;
  declare sheetId: ForeignKey<PoeSheet['id']>;
  declare studentId: ForeignKey<number>;
  /** Condición de no regular en esta materia (sale resaltado en la planilla). Vale para las dos instancias. */
  declare notRegular: CreationOptional<boolean>;
  declare blocks: CreationOptional<Partial<Record<PoeInstance, PoeBlock>>>;
  declare updatedById: ForeignKey<number>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
}

PoeEntry.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    schoolId: { type: DataTypes.INTEGER, allowNull: false },
    sheetId: { type: DataTypes.INTEGER, allowNull: false },
    studentId: { type: DataTypes.INTEGER, allowNull: false },
    notRegular: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    blocks: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    updatedById: { type: DataTypes.INTEGER, allowNull: false },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
  },
  { sequelize, modelName: 'PoeEntry', tableName: 'PoeEntry', indexes: [{ unique: true, fields: ['sheetId', 'studentId'] }, { fields: ['studentId'] }] }
);
