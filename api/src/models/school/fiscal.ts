import { Model, DataTypes, InferAttributes, InferCreationAttributes, CreationOptional } from 'sequelize';
import { sequelize } from '../../config/database';
import type { ArcaEnvironment, IssuerIva } from '../../services/arca/catalog';

/**
 * FACTURA ELECTRÓNICA (ARCA).
 *  - ArcaIssuer: quien factura. Uno con schoolId nulo (SRV, que le factura a los colegios) y uno por colegio (que le
 *    factura a sus familias con su propio CUIT y certificado). Los carga solo el equipo de Sentryx.
 *  - FiscalInvoice: cada comprobante pedido a ARCA, con su CAE. PLATFORM = SRV → colegio (por una cuenta mensual);
 *    FAMILY = colegio → familia (por cobros ya pagados).
 *  - PlatformSetting: datos de la plataforma (la cuenta bancaria de SRV para que los colegios transfieran).
 *  - SchoolInvoicePayment: la transferencia que informa un colegio por su cuenta mensual, con el comprobante.
 */
export class ArcaIssuer extends Model<InferAttributes<ArcaIssuer>, InferCreationAttributes<ArcaIssuer>> {
  declare id: CreationOptional<number>;
  /** null = SRV (emisor de la plataforma). */
  declare schoolId: number | null;
  declare cuit: string;
  declare legalName: string;
  declare address: string;
  declare ivaCondition: IssuerIva;
  /** Ingresos Brutos e inicio de actividades: solo se imprimen en el comprobante. */
  declare grossIncome: CreationOptional<string | null>;
  declare activityStart: CreationOptional<string | null>;
  declare pointOfSale: number;
  /** 11 = Factura C · 6 = Factura B (se emite como operación exenta). */
  declare voucherType: number;
  declare environment: ArcaEnvironment;
  /** Apagado: no se emite nada con este emisor (aunque tenga certificado). */
  declare enabled: CreationOptional<boolean>;
  /** Colegios: solo se facturan los cobros pagados desde esta fecha (lo anterior se facturó por fuera). */
  declare invoiceFrom: CreationOptional<string | null>;
  declare certPem: CreationOptional<string | null>;
  /** Clave privada cifrada (services/arca/secret.ts). Nunca sale por la API. */
  declare keySealed: CreationOptional<string | null>;
  declare certFingerprint: CreationOptional<string | null>;
  declare certSubject: CreationOptional<string | null>;
  declare certNotAfter: CreationOptional<Date | null>;
  declare certLoadedAt: CreationOptional<Date | null>;
  /** Ticket de acceso de WSAA vigente (cifrado): ARCA no entrega otro mientras este no venza. */
  declare ticketSealed: CreationOptional<string | null>;
  declare ticketExpiresAt: CreationOptional<Date | null>;
  declare lastTestAt: CreationOptional<Date | null>;
  declare lastTestOk: CreationOptional<boolean | null>;
  declare lastTestMessage: CreationOptional<string | null>;
  declare updatedById: CreationOptional<number | null>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
}

ArcaIssuer.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    schoolId: { type: DataTypes.INTEGER, allowNull: true, unique: true, references: { model: 'School', key: 'id' } },
    cuit: { type: DataTypes.STRING(11), allowNull: false },
    legalName: { type: DataTypes.STRING(160), allowNull: false },
    address: { type: DataTypes.STRING(200), allowNull: false },
    ivaCondition: { type: DataTypes.STRING(24), allowNull: false },
    grossIncome: { type: DataTypes.STRING(40), allowNull: true },
    activityStart: { type: DataTypes.DATEONLY, allowNull: true },
    pointOfSale: { type: DataTypes.INTEGER, allowNull: false },
    voucherType: { type: DataTypes.INTEGER, allowNull: false },
    environment: { type: DataTypes.STRING(14), allowNull: false, defaultValue: 'HOMOLOGACION' },
    enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    invoiceFrom: { type: DataTypes.DATEONLY, allowNull: true },
    certPem: { type: DataTypes.TEXT, allowNull: true },
    keySealed: { type: DataTypes.TEXT, allowNull: true },
    certFingerprint: { type: DataTypes.STRING(100), allowNull: true },
    certSubject: { type: DataTypes.STRING(300), allowNull: true },
    certNotAfter: { type: DataTypes.DATE, allowNull: true },
    certLoadedAt: { type: DataTypes.DATE, allowNull: true },
    ticketSealed: { type: DataTypes.TEXT, allowNull: true },
    ticketExpiresAt: { type: DataTypes.DATE, allowNull: true },
    lastTestAt: { type: DataTypes.DATE, allowNull: true },
    lastTestOk: { type: DataTypes.BOOLEAN, allowNull: true },
    lastTestMessage: { type: DataTypes.STRING(600), allowNull: true },
    updatedById: { type: DataTypes.INTEGER, allowNull: true },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
  },
  { sequelize, modelName: 'ArcaIssuer', tableName: 'ArcaIssuer' }
);

export const FISCAL_KINDS = ['PLATFORM', 'FAMILY'] as const;
export type FiscalKind = (typeof FISCAL_KINDS)[number];
/**
 * PENDING: guardado, todavía sin respuesta de ARCA. AUTHORIZED: con CAE. REJECTED: ARCA lo rechazó (se puede corregir
 * y volver a pedir). ERROR: falló la comunicación; antes de reintentar se consulta si ARCA llegó a autorizarlo.
 */
export const FISCAL_STATUSES = ['PENDING', 'AUTHORIZED', 'REJECTED', 'ERROR'] as const;
export type FiscalStatus = (typeof FISCAL_STATUSES)[number];

export interface FiscalItem { description: string; amount: number }
/** Datos del emisor como estaban al emitir: el comprobante impreso no cambia si después se edita el emisor. */
export interface IssuerSnapshot { cuit: string; legalName: string; address: string; ivaCondition: IssuerIva; grossIncome: string | null; activityStart: string | null }

export class FiscalInvoice extends Model<InferAttributes<FiscalInvoice>, InferCreationAttributes<FiscalInvoice>> {
  declare id: CreationOptional<number>;
  declare issuerId: number;
  /** Colegio al que pertenece: el que la recibe (PLATFORM) o el que la emite (FAMILY). */
  declare schoolId: number;
  declare kind: FiscalKind;
  declare environment: ArcaEnvironment;
  /** PLATFORM: la cuenta mensual facturada. */
  declare schoolInvoiceId: CreationOptional<number | null>;
  /** FAMILY: alumno, cobros pagados que cubre y familiar a nombre de quien sale. */
  declare studentId: CreationOptional<number | null>;
  declare chargeIds: CreationOptional<number[]>;
  declare receiverUserId: CreationOptional<number | null>;
  declare voucherType: number;
  declare pointOfSale: number;
  /** Número pedido a ARCA (último autorizado + 1). Se guarda antes de llamar, para poder reconciliar si se corta. */
  declare number: CreationOptional<number | null>;
  declare docType: number;
  declare docNumber: string;
  declare receiverName: string;
  declare receiverAddress: CreationOptional<string | null>;
  declare receiverIva: number;
  declare amount: number;
  declare items: FiscalItem[];
  declare issueDate: CreationOptional<string | null>;
  declare serviceFrom: string;
  declare serviceTo: string;
  declare paymentDue: string;
  declare status: CreationOptional<FiscalStatus>;
  declare cae: CreationOptional<string | null>;
  declare caeDueDate: CreationOptional<string | null>;
  /** Errores u observaciones de ARCA, tal cual. */
  declare message: CreationOptional<string | null>;
  declare attempts: CreationOptional<number>;
  declare requestedAt: CreationOptional<Date | null>;
  declare authorizedAt: CreationOptional<Date | null>;
  declare issuer: IssuerSnapshot;
  declare createdById: number | null;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
}

FiscalInvoice.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    issuerId: { type: DataTypes.INTEGER, allowNull: false },
    schoolId: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'School', key: 'id' } },
    kind: { type: DataTypes.STRING(10), allowNull: false },
    environment: { type: DataTypes.STRING(14), allowNull: false },
    schoolInvoiceId: { type: DataTypes.INTEGER, allowNull: true },
    studentId: { type: DataTypes.INTEGER, allowNull: true },
    chargeIds: { type: DataTypes.ARRAY(DataTypes.INTEGER), allowNull: false, defaultValue: [] },
    receiverUserId: { type: DataTypes.INTEGER, allowNull: true },
    voucherType: { type: DataTypes.INTEGER, allowNull: false },
    pointOfSale: { type: DataTypes.INTEGER, allowNull: false },
    number: { type: DataTypes.INTEGER, allowNull: true },
    docType: { type: DataTypes.INTEGER, allowNull: false },
    docNumber: { type: DataTypes.STRING(20), allowNull: false },
    receiverName: { type: DataTypes.STRING(160), allowNull: false },
    receiverAddress: { type: DataTypes.STRING(200), allowNull: true },
    receiverIva: { type: DataTypes.INTEGER, allowNull: false },
    amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false, get(this: Model) { return Number(this.getDataValue('amount')); } },
    items: { type: DataTypes.JSONB, allowNull: false },
    issueDate: { type: DataTypes.DATEONLY, allowNull: true },
    serviceFrom: { type: DataTypes.DATEONLY, allowNull: false },
    serviceTo: { type: DataTypes.DATEONLY, allowNull: false },
    paymentDue: { type: DataTypes.DATEONLY, allowNull: false },
    status: { type: DataTypes.STRING(12), allowNull: false, defaultValue: 'PENDING' },
    cae: { type: DataTypes.STRING(20), allowNull: true },
    caeDueDate: { type: DataTypes.DATEONLY, allowNull: true },
    message: { type: DataTypes.STRING(800), allowNull: true },
    attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    requestedAt: { type: DataTypes.DATE, allowNull: true },
    authorizedAt: { type: DataTypes.DATE, allowNull: true },
    issuer: { type: DataTypes.JSONB, allowNull: false },
    createdById: { type: DataTypes.INTEGER, allowNull: true },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
  },
  {
    sequelize,
    modelName: 'FiscalInvoice',
    tableName: 'FiscalInvoice',
    indexes: [{ fields: ['schoolId', 'kind', 'status'] }, { fields: ['issuerId', 'status'] }, { fields: ['studentId'] }, { fields: ['schoolInvoiceId'] }],
  }
);

/** Datos de la plataforma guardados por clave (ej: 'srvAccount', la cuenta bancaria de SRV). */
export class PlatformSetting extends Model<InferAttributes<PlatformSetting>, InferCreationAttributes<PlatformSetting>> {
  declare key: string;
  declare value: object;
  declare updatedById: CreationOptional<number | null>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
}

PlatformSetting.init(
  {
    key: { type: DataTypes.STRING(40), primaryKey: true },
    value: { type: DataTypes.JSONB, allowNull: false },
    updatedById: { type: DataTypes.INTEGER, allowNull: true },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
  },
  { sequelize, modelName: 'PlatformSetting', tableName: 'PlatformSetting' }
);

export const TRANSFER_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'] as const;
export type TransferStatus = (typeof TRANSFER_STATUSES)[number];

/** Transferencia que informa el colegio por una cuenta mensual de Sentryx. La confirma o rechaza el equipo de Sentryx. */
export class SchoolInvoicePayment extends Model<InferAttributes<SchoolInvoicePayment>, InferCreationAttributes<SchoolInvoicePayment>> {
  declare id: CreationOptional<number>;
  declare schoolId: number;
  declare invoiceId: number;
  declare amount: number;
  declare paidOn: string;
  declare operationNumber: string | null;
  declare fileId: number | null;
  declare note: string | null;
  declare status: CreationOptional<TransferStatus>;
  declare reportedById: number;
  declare reviewedById: CreationOptional<number | null>;
  declare reviewedAt: CreationOptional<Date | null>;
  declare rejectReason: CreationOptional<string | null>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
}

SchoolInvoicePayment.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    schoolId: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'School', key: 'id' } },
    invoiceId: { type: DataTypes.INTEGER, allowNull: false },
    amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false, get(this: Model) { return Number(this.getDataValue('amount')); } },
    paidOn: { type: DataTypes.DATEONLY, allowNull: false },
    operationNumber: { type: DataTypes.STRING(60), allowNull: true },
    fileId: { type: DataTypes.INTEGER, allowNull: true },
    note: { type: DataTypes.STRING(500), allowNull: true },
    status: { type: DataTypes.STRING(12), allowNull: false, defaultValue: 'PENDING' },
    reportedById: { type: DataTypes.INTEGER, allowNull: false },
    reviewedById: { type: DataTypes.INTEGER, allowNull: true },
    reviewedAt: { type: DataTypes.DATE, allowNull: true },
    rejectReason: { type: DataTypes.STRING(300), allowNull: true },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
  },
  { sequelize, modelName: 'SchoolInvoicePayment', tableName: 'SchoolInvoicePayment', indexes: [{ fields: ['invoiceId'] }, { fields: ['status', 'createdAt'] }] }
);
