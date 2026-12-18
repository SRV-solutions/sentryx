import { Model, DataTypes, InferAttributes, InferCreationAttributes, CreationOptional } from 'sequelize';
import { sequelize } from '../../config/database';

/**
 * COBRO DE CUOTAS POR TRANSFERENCIA. La plata va directo a la cuenta del colegio: Sentryx nunca la toca.
 *  - PaymentAccount: los datos para transferir (uno por colegio; solo la Representante Legal los cambia).
 *  - FeeBatch: una emisión ("Cuota de marzo", "Matrícula 2027", "Campamento de 5º") para todo el colegio, niveles, cursos
 *    o alumnos puntuales. Un cobro en varias cuotas son varias emisiones, una por vencimiento.
 *  - FeeCharge: lo que debe cada alumno por cada emisión (o un cargo suelto).
 *  - PaymentProof: el comprobante que sube una familia por una o varias cuotas; Administración lo aprueba o rechaza.
 */

const money = (field: string) => ({
  type: DataTypes.DECIMAL(14, 2),
  allowNull: false,
  get(this: Model) {
    return Number(this.getDataValue(field));
  },
});

export class PaymentAccount extends Model<InferAttributes<PaymentAccount>, InferCreationAttributes<PaymentAccount>> {
  declare id: CreationOptional<number>;
  declare schoolId: number;
  /** Titular de la cuenta (razón social del colegio o de la entidad propietaria). */
  declare holder: string;
  declare cuit: string;
  declare bank: string;
  /** CBU (banco) o CVU (billetera virtual), 22 dígitos. */
  declare cbu: string | null;
  declare alias: string | null;
  /** Indicaciones para las familias (ej: "Poné el nombre del alumno en el concepto"). */
  declare instructions: string | null;
  declare updatedById: number | null;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
}

PaymentAccount.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    schoolId: { type: DataTypes.INTEGER, allowNull: false, unique: true, references: { model: 'School', key: 'id' } },
    holder: { type: DataTypes.STRING(160), allowNull: false },
    cuit: { type: DataTypes.STRING(20), allowNull: false },
    bank: { type: DataTypes.STRING(80), allowNull: false },
    cbu: { type: DataTypes.STRING(30), allowNull: true },
    alias: { type: DataTypes.STRING(60), allowNull: true },
    instructions: { type: DataTypes.STRING(500), allowNull: true },
    updatedById: { type: DataTypes.INTEGER, allowNull: true },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
  },
  { sequelize, modelName: 'PaymentAccount', tableName: 'PaymentAccount' }
);

/**
 * Tipo de cargo: separa lo programático (cuota, matrícula) de lo demás, como piden ARCA y los contadores.
 * SALIDA agrupa salidas, campamentos y viajes; OTRO es cualquier concepto que el colegio necesite cobrar.
 */
export const FEE_KINDS = ['CUOTA', 'MATRICULA', 'SALIDA', 'EXTRAPROGRAMATICA', 'OTRO'] as const;
export type FeeKind = (typeof FEE_KINDS)[number];

/** A quién se emite: todo el colegio, niveles, cursos o alumnos puntuales (ej: los que van al campamento) del ciclo actual. */
export interface FeeAudience {
  type: 'SCHOOL' | 'LEVEL' | 'DIVISION' | 'STUDENTS';
  ids: number[];
}

export class FeeBatch extends Model<InferAttributes<FeeBatch>, InferCreationAttributes<FeeBatch>> {
  declare id: CreationOptional<number>;
  declare schoolId: number;
  declare concept: string;
  declare kind: FeeKind;
  declare amount: number;
  declare dueDate: string;
  declare audience: FeeAudience;
  /** Cuántos cargos generó. */
  declare charges: number;
  declare cancelledAt: Date | null;
  declare createdById: number;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
}

FeeBatch.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    schoolId: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'School', key: 'id' } },
    concept: { type: DataTypes.STRING(120), allowNull: false },
    kind: { type: DataTypes.STRING(20), allowNull: false },
    amount: money('amount'),
    dueDate: { type: DataTypes.DATEONLY, allowNull: false },
    audience: { type: DataTypes.JSONB, allowNull: false },
    charges: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    cancelledAt: { type: DataTypes.DATE, allowNull: true },
    createdById: { type: DataTypes.INTEGER, allowNull: false },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
  },
  { sequelize, modelName: 'FeeBatch', tableName: 'FeeBatch', indexes: [{ fields: ['schoolId', 'createdAt'] }] }
);

export const CHARGE_STATUSES = ['PENDING', 'IN_REVIEW', 'PAID', 'CANCELLED'] as const;
export type ChargeStatus = (typeof CHARGE_STATUSES)[number];
export const PAID_VIA = ['TRANSFER', 'CASH', 'OTHER'] as const;
export type PaidVia = (typeof PAID_VIA)[number];

export class FeeCharge extends Model<InferAttributes<FeeCharge>, InferCreationAttributes<FeeCharge>> {
  declare id: CreationOptional<number>;
  declare schoolId: number;
  declare studentId: number;
  declare batchId: number | null;
  declare concept: string;
  declare kind: FeeKind;
  declare amount: number;
  declare dueDate: string;
  /** PENDING → IN_REVIEW (subieron comprobante) → PAID; o CANCELLED (beca, error, baja). */
  declare status: CreationOptional<ChargeStatus>;
  declare paidAt: Date | null;
  declare paidVia: PaidVia | null;
  /** Comprobante aprobado que la saldó (si fue por transferencia informada en la plataforma). */
  declare proofId: number | null;
  /** Nota de quien registró el pago o la anulación. */
  declare note: string | null;
  declare createdById: number;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
}

FeeCharge.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    schoolId: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'School', key: 'id' } },
    studentId: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'Student', key: 'id' } },
    batchId: { type: DataTypes.INTEGER, allowNull: true },
    concept: { type: DataTypes.STRING(120), allowNull: false },
    kind: { type: DataTypes.STRING(20), allowNull: false },
    amount: money('amount'),
    dueDate: { type: DataTypes.DATEONLY, allowNull: false },
    status: { type: DataTypes.STRING(12), allowNull: false, defaultValue: 'PENDING' },
    paidAt: { type: DataTypes.DATE, allowNull: true },
    paidVia: { type: DataTypes.STRING(12), allowNull: true },
    proofId: { type: DataTypes.INTEGER, allowNull: true },
    note: { type: DataTypes.STRING(300), allowNull: true },
    createdById: { type: DataTypes.INTEGER, allowNull: false },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
  },
  {
    sequelize,
    modelName: 'FeeCharge',
    tableName: 'FeeCharge',
    indexes: [{ fields: ['schoolId', 'status', 'dueDate'] }, { fields: ['studentId', 'status'] }, { fields: ['batchId'] }],
  }
);

export const PROOF_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'] as const;
export type ProofStatus = (typeof PROOF_STATUSES)[number];

export class PaymentProof extends Model<InferAttributes<PaymentProof>, InferCreationAttributes<PaymentProof>> {
  declare id: CreationOptional<number>;
  declare schoolId: number;
  /** Quien informó el pago (un familiar). */
  declare payerId: number;
  /** Cuotas que cubre la transferencia (pueden ser de varios hijos). */
  declare chargeIds: number[];
  declare amount: number;
  declare paidOn: string;
  /** Número de operación o de comprobante del banco: sirve para detectar comprobantes repetidos. */
  declare operationNumber: string | null;
  declare fileId: number;
  declare note: string | null;
  declare status: CreationOptional<ProofStatus>;
  declare reviewedById: number | null;
  declare reviewedAt: Date | null;
  declare rejectReason: string | null;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
}

PaymentProof.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    schoolId: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'School', key: 'id' } },
    payerId: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'User', key: 'id' } },
    chargeIds: { type: DataTypes.ARRAY(DataTypes.INTEGER), allowNull: false, defaultValue: [] },
    amount: money('amount'),
    paidOn: { type: DataTypes.DATEONLY, allowNull: false },
    operationNumber: { type: DataTypes.STRING(60), allowNull: true },
    fileId: { type: DataTypes.INTEGER, allowNull: false },
    note: { type: DataTypes.STRING(500), allowNull: true },
    status: { type: DataTypes.STRING(12), allowNull: false, defaultValue: 'PENDING' },
    reviewedById: { type: DataTypes.INTEGER, allowNull: true },
    reviewedAt: { type: DataTypes.DATE, allowNull: true },
    rejectReason: { type: DataTypes.STRING(300), allowNull: true },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
  },
  {
    sequelize,
    modelName: 'PaymentProof',
    tableName: 'PaymentProof',
    indexes: [{ fields: ['schoolId', 'status', 'createdAt'] }, { fields: ['payerId'] }, { fields: ['schoolId', 'operationNumber'] }],
  }
);
