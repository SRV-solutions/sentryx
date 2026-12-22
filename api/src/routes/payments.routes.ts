import { Router } from 'express';
import * as PaymentsController from '../controllers/payments.controller';
import * as PaymentsValidator from '../validators/payments.validator';
import { validate } from '../lib/http';
import { authorize } from '../middlewares/authorize';
import { Entity, Action } from '../constants/permissions';

/**
 * Cobros por transferencia: cuotas, matrícula, salidas, campamentos y otros conceptos (la plata va directo a la cuenta del colegio).
 * Familias: ven lo que deben e informan pagos (GET /payments/mine, POST /payments/proofs).
 * Administración y Representante Legal: emiten los cobros, revisan comprobantes y registran pagos.
 */
const router = Router();

// Cuenta del colegio: la ven todos (las familias la necesitan para transferir); la cambia solo quien tiene payments:manage.
router.get('/payments/account', PaymentsController.getAccount);
router.put('/payments/account', authorize(Entity.PAYMENTS, Action.MANAGE), validate(PaymentsValidator.putAccount), PaymentsController.putAccount);

// Familias
router.get('/payments/mine', PaymentsController.getMine);
router.post('/payments/proofs', validate(PaymentsValidator.createProof), PaymentsController.createProof);

// Quien cobra
router.get('/payments/summary', authorize(Entity.PAYMENTS, Action.READ), PaymentsController.getSummary);
router.get('/payments/charges', authorize(Entity.PAYMENTS, Action.READ), validate(PaymentsValidator.listCharges), PaymentsController.listCharges);
router.post('/payments/charges/:id/mark-paid', authorize(Entity.PAYMENTS, Action.UPDATE), validate(PaymentsValidator.markPaid), PaymentsController.markPaid);
router.post('/payments/charges/:id/cancel', authorize(Entity.PAYMENTS, Action.UPDATE), validate(PaymentsValidator.cancelCharge), PaymentsController.cancelCharge);
// Deuda por alumno: cuánto debe cada uno respecto de lo facturado, y el registro de sus pagos (totales o parciales).
router.get('/payments/debtors', authorize(Entity.PAYMENTS, Action.READ), validate(PaymentsValidator.listDebtors), PaymentsController.listDebtors);
router.get('/payments/students/:id/account', authorize(Entity.PAYMENTS, Action.READ), validate(PaymentsValidator.studentAccount), PaymentsController.getStudentAccount);
router.post('/payments/students/:id/mark-paid', authorize(Entity.PAYMENTS, Action.UPDATE), validate(PaymentsValidator.payStudent), PaymentsController.payStudent);
router.get('/payments/batches', authorize(Entity.PAYMENTS, Action.READ), PaymentsController.listBatches);
router.get('/payments/students', authorize(Entity.PAYMENTS, Action.CREATE), validate(PaymentsValidator.divisionStudents), PaymentsController.listDivisionStudents);
router.post('/payments/batches/preview', authorize(Entity.PAYMENTS, Action.CREATE), validate(PaymentsValidator.previewBatch), PaymentsController.previewBatch);
router.post('/payments/batches', authorize(Entity.PAYMENTS, Action.CREATE), validate(PaymentsValidator.createBatch), PaymentsController.createBatch);
router.post('/payments/batches/:id/cancel', authorize(Entity.PAYMENTS, Action.CREATE), validate(PaymentsValidator.cancelBatch), PaymentsController.cancelBatch);
router.get('/payments/proofs', authorize(Entity.PAYMENTS, Action.READ), validate(PaymentsValidator.listProofs), PaymentsController.listProofs);
router.get('/payments/proofs/:id/file', validate(PaymentsValidator.proofId), PaymentsController.getProofFile);
router.post('/payments/proofs/:id/approve', authorize(Entity.PAYMENTS, Action.UPDATE), validate(PaymentsValidator.proofId), PaymentsController.approveProof);
router.post('/payments/proofs/:id/reject', authorize(Entity.PAYMENTS, Action.UPDATE), validate(PaymentsValidator.rejectProof), PaymentsController.rejectProof);

export default router;
