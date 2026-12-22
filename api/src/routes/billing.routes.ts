import { Router } from 'express';
import * as BillingController from '../controllers/billing.controller';
import * as BillingValidator from '../validators/billing.validator';
import * as FiscalValidator from '../validators/fiscal.validator';
import { validate } from '../lib/http';
import { authorize } from '../middlewares/authorize';
import { Entity, Action } from '../constants/permissions';

const router = Router();

router.get('/billing', authorize(Entity.BILLING, Action.READ), validate(BillingValidator.getSchoolBilling), BillingController.getSchoolBilling);
// Cuentas mensuales del colegio: lo que tiene que pagar, hasta cuándo y con qué interés si se atrasa
router.get('/billing/invoices', authorize(Entity.BILLING, Action.READ), BillingController.listSchoolInvoices);
router.get('/billing/invoices/:id', authorize(Entity.BILLING, Action.READ), validate(BillingValidator.getInvoice), BillingController.getSchoolInvoice);
// El colegio informa que transfirió a la cuenta de SRV (con el comprobante): lo confirma el equipo de Sentryx.
router.post('/billing/invoices/:id/transfer', authorize(Entity.BILLING, Action.READ), validate(FiscalValidator.reportTransfer), BillingController.reportTransfer);

export default router;
