import { Router } from 'express';
import * as FiscalController from '../controllers/fiscal.controller';
import * as FiscalValidator from '../validators/fiscal.validator';
import { validate } from '../lib/http';
import { authorize } from '../middlewares/authorize';
import { Entity, Action } from '../constants/permissions';

/**
 * Facturas del colegio a las familias por ARCA (con el CUIT y el certificado del colegio, que carga el equipo de Sentryx).
 * Quien cobra emite las facturas de los cobros pagados; la familia ve y descarga las suyas.
 */
const router = Router();

router.get('/fiscal/status', authorize(Entity.PAYMENTS, Action.READ), FiscalController.getStatus);
router.get('/fiscal/pending', authorize(Entity.PAYMENTS, Action.READ), FiscalController.getPending);
router.get('/fiscal/mine', FiscalController.getMine);
router.get('/fiscal/invoices', authorize(Entity.PAYMENTS, Action.READ), validate(FiscalValidator.listInvoices), FiscalController.listInvoices);
router.post('/fiscal/invoices/batch', authorize(Entity.PAYMENTS, Action.UPDATE), validate(FiscalValidator.batchInvoices), FiscalController.batchInvoices);
router.post('/fiscal/invoices', authorize(Entity.PAYMENTS, Action.UPDATE), validate(FiscalValidator.createInvoice), FiscalController.createInvoice);
router.post('/fiscal/invoices/:id/retry', authorize(Entity.PAYMENTS, Action.UPDATE), validate(FiscalValidator.byId), FiscalController.retryInvoice);
router.delete('/fiscal/invoices/:id', authorize(Entity.PAYMENTS, Action.UPDATE), validate(FiscalValidator.byId), FiscalController.discardInvoice);
// El comprobante completo: el control de quién lo ve está en el controlador (personal, facturación o la familia del alumno).
router.get('/fiscal/invoices/:id', validate(FiscalValidator.byId), FiscalController.getInvoice);

export default router;
