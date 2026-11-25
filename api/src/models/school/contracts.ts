import { Model, DataTypes, InferAttributes, InferCreationAttributes, CreationOptional } from 'sequelize';
import { sequelize } from '../../config/database';
import type { PlanCode } from '../../constants/plans';

export const PRICING_MODES = ['PER_PERSON', 'FLAT'] as const;
export type PricingMode = (typeof PRICING_MODES)[number];

const money = (field: string) => ({
  type: DataTypes.DECIMAL(14, 2),
  allowNull: true,
  get(this: Model) {
    const v = this.getDataValue(field);
    return v === null || v === undefined ? null : Number(v);
  },
});

/**
 * ACUERDO COMERCIAL de un colegio para un período (ej: "Lanzamiento 2027", de enero a diciembre).
 * Lo define el equipo de Sentryx desde la consola. Mientras está vigente:
 *  - todo el colegio tiene incluidas las funciones de `includedPlan` (aunque el plan de la persona sea menor);
 *  - la facturación usa el precio pactado en lugar del precio de lista (services/billing.ts → priceContract);
 *  - los topes dicen hasta cuántas personas y alumnos cubre ese precio y cuánto cuesta el excedente.
 * Los ciclos van como 'YYYY-MM', los dos incluidos. Un colegio no puede tener dos acuerdos en el mismo mes.
 */
export class SchoolContract extends Model<InferAttributes<SchoolContract>, InferCreationAttributes<SchoolContract>> {
  declare id: CreationOptional<number>;
  declare schoolId: number;
  declare name: string;
  declare startCycle: string;
  declare endCycle: string;
  /** Plan cuyas funciones tiene todo el colegio mientras dura el acuerdo. */
  declare includedPlan: PlanCode;
  /** PER_PERSON: precio pactado por persona con acceso. FLAT: monto fijo por mes por todo el colegio. */
  declare pricingMode: PricingMode;
  declare pricePerPerson: number | null;
  declare monthlyAmount: number | null;
  /** Tope de personas con acceso que cubre el precio pactado (null = sin tope). */
  declare maxPeople: number | null;
  /** Precio de cada persona por encima del tope (null = no se cobra, solo se avisa). */
  declare extraPersonPrice: number | null;
  /** Tope de alumnos activos (null = sin tope). */
  declare maxStudents: number | null;
  /** Precio de cada alumno por encima del tope (null = no se cobra, solo se avisa). */
  declare extraStudentPrice: number | null;
  declare notes: string | null;
  declare createdById: number | null;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
}

SchoolContract.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    schoolId: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'School', key: 'id' } },
    name: { type: DataTypes.STRING(80), allowNull: false },
    startCycle: { type: DataTypes.STRING(7), allowNull: false },
    endCycle: { type: DataTypes.STRING(7), allowNull: false },
    includedPlan: { type: DataTypes.STRING(20), allowNull: false },
    pricingMode: { type: DataTypes.STRING(12), allowNull: false },
    pricePerPerson: money('pricePerPerson'),
    monthlyAmount: money('monthlyAmount'),
    maxPeople: { type: DataTypes.INTEGER, allowNull: true },
    extraPersonPrice: money('extraPersonPrice'),
    maxStudents: { type: DataTypes.INTEGER, allowNull: true },
    extraStudentPrice: money('extraStudentPrice'),
    notes: { type: DataTypes.STRING(500), allowNull: true },
    createdById: { type: DataTypes.INTEGER, allowNull: true },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
  },
  { sequelize, modelName: 'SchoolContract', tableName: 'SchoolContract', indexes: [{ fields: ['schoolId', 'startCycle'] }] }
);
