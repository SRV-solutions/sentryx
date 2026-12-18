import { Model, DataTypes, InferAttributes, InferCreationAttributes, CreationOptional } from 'sequelize';
import { sequelize } from '../../config/database';

/**
 * Período en que una persona tuvo acceso a un colegio (personal, familia o estudiante).
 * Se abre al ganar acceso y se CIERRA (endedAt) al perderlo: nunca se borra. Es la base auditable
 * de la facturación: se cobra a quien tuvo al menos un período que se superpone con el ciclo.
 */
export class AccessPeriod extends Model<InferAttributes<AccessPeriod>, InferCreationAttributes<AccessPeriod>> {
  declare id: CreationOptional<number>;
  declare schoolId: number;
  declare userId: number;
  /** DIRECTIVO | DOCENTE | FAMILIA | ESTUDIANTE (la más alta mientras duró el período). */
  declare category: string;
  declare startedAt: Date;
  declare endedAt: Date | null;
}

AccessPeriod.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    schoolId: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'School', key: 'id' } },
    userId: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'User', key: 'id' } },
    category: { type: DataTypes.STRING(20), allowNull: false },
    startedAt: { type: DataTypes.DATE, allowNull: false },
    endedAt: { type: DataTypes.DATE, allowNull: true },
  },
  {
    sequelize,
    modelName: 'AccessPeriod',
    tableName: 'AccessPeriod',
    timestamps: false,
    indexes: [{ fields: ['schoolId', 'startedAt'] }, { fields: ['schoolId', 'userId'] }],
  }
);

/** Liquidación cerrada de un ciclo (mes): se congela con el precio vigente para que sea auditable. */
export class BillingStatement extends Model<InferAttributes<BillingStatement>, InferCreationAttributes<BillingStatement>> {
  declare id: CreationOptional<number>;
  declare schoolId: number;
  /** 'YYYY-MM' */
  declare cycle: string;
  declare unitPrice: number;
  declare currency: string;
  declare billableUsers: number;
  declare total: number;
  declare lines: object;
  /** Acuerdo comercial aplicado, con su cálculo (ContractCharge). null = precio de lista. */
  declare contract: CreationOptional<object | null>;
  declare closedAt: Date;
}

BillingStatement.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    schoolId: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'School', key: 'id' } },
    cycle: { type: DataTypes.STRING(7), allowNull: false },
    unitPrice: { type: DataTypes.DECIMAL(12, 2), allowNull: false, get() { return Number(this.getDataValue('unitPrice')); } },
    currency: { type: DataTypes.STRING(3), allowNull: false, defaultValue: 'ARS' },
    billableUsers: { type: DataTypes.INTEGER, allowNull: false },
    total: { type: DataTypes.DECIMAL(14, 2), allowNull: false, get() { return Number(this.getDataValue('total')); } },
    lines: { type: DataTypes.JSONB, allowNull: false },
    contract: { type: DataTypes.JSONB, allowNull: true },
    closedAt: { type: DataTypes.DATE, allowNull: false },
  },
  { sequelize, modelName: 'BillingStatement', tableName: 'BillingStatement', timestamps: false, indexes: [{ unique: true, fields: ['schoolId', 'cycle'] }] }
);

export const INVOICE_STATUSES = ['PENDING', 'PAID', 'CANCELLED'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

/**
 * CUENTA MENSUAL de un colegio: lo que tiene que pagarle a Sentryx por un mes, con su vencimiento.
 * Se emite al empezar el mes (a mes iniciado) con las personas con acceso del mes anterior y el precio
 * del acuerdo vigente, y queda congelada: cambiar el acuerdo después no la modifica.
 * No es el comprobante fiscal: la factura la emite SRV por ARCA y acá se anota su número.
 */
export class SchoolInvoice extends Model<InferAttributes<SchoolInvoice>, InferCreationAttributes<SchoolInvoice>> {
  declare id: CreationOptional<number>;
  declare schoolId: number;
  declare contractId: number | null;
  /** Mes que se paga ('YYYY-MM'). */
  declare cycle: string;
  /** Mes cuyas personas con acceso se contaron (el anterior). */
  declare basisCycle: string;
  declare people: number;
  declare amount: number;
  /** Cálculo del cargo (ContractCharge). */
  declare detail: object;
  /** Persona por persona: nombre, categoría, plan e importe. */
  declare lines: object;
  declare issuedAt: Date;
  /** 'YYYY-MM-DD' */
  declare dueDate: string;
  /** Interés por mora en % mensual, copiado del acuerdo al emitir. */
  declare lateRateMonthly: number;
  declare paymentInfo: string | null;
  declare status: CreationOptional<InvoiceStatus>;
  declare paidAt: CreationOptional<string | null>;
  /** Interés cobrado al registrar el pago (0 si se condonó). */
  declare interestAmount: CreationOptional<number | null>;
  declare paidAmount: CreationOptional<number | null>;
  /** Número de la factura emitida por ARCA. */
  declare fiscalNumber: CreationOptional<string | null>;
  declare note: CreationOptional<string | null>;
  declare reminderSentAt: CreationOptional<Date | null>;
  declare overdueNoticeAt: CreationOptional<Date | null>;
  declare closedById: CreationOptional<number | null>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
}

const invoiceMoney = (field: string, allowNull: boolean) => ({
  type: DataTypes.DECIMAL(14, 2),
  allowNull,
  get(this: Model) {
    const v = this.getDataValue(field);
    return v === null || v === undefined ? null : Number(v);
  },
});

SchoolInvoice.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    schoolId: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'School', key: 'id' } },
    contractId: { type: DataTypes.INTEGER, allowNull: true },
    cycle: { type: DataTypes.STRING(7), allowNull: false },
    basisCycle: { type: DataTypes.STRING(7), allowNull: false },
    people: { type: DataTypes.INTEGER, allowNull: false },
    amount: invoiceMoney('amount', false),
    detail: { type: DataTypes.JSONB, allowNull: false },
    lines: { type: DataTypes.JSONB, allowNull: false },
    issuedAt: { type: DataTypes.DATE, allowNull: false },
    dueDate: { type: DataTypes.DATEONLY, allowNull: false },
    lateRateMonthly: { type: DataTypes.DECIMAL(5, 2), allowNull: false, get(this: Model) { return Number(this.getDataValue('lateRateMonthly')); } },
    paymentInfo: { type: DataTypes.STRING(400), allowNull: true },
    status: { type: DataTypes.STRING(12), allowNull: false, defaultValue: 'PENDING' },
    paidAt: { type: DataTypes.DATEONLY, allowNull: true },
    interestAmount: invoiceMoney('interestAmount', true),
    paidAmount: invoiceMoney('paidAmount', true),
    fiscalNumber: { type: DataTypes.STRING(40), allowNull: true },
    note: { type: DataTypes.STRING(300), allowNull: true },
    reminderSentAt: { type: DataTypes.DATE, allowNull: true },
    overdueNoticeAt: { type: DataTypes.DATE, allowNull: true },
    closedById: { type: DataTypes.INTEGER, allowNull: true },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
  },
  { sequelize, modelName: 'SchoolInvoice', tableName: 'SchoolInvoice', indexes: [{ unique: true, fields: ['schoolId', 'cycle'] }, { fields: ['status', 'dueDate'] }] }
);
