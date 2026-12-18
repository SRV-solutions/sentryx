import { Router } from 'express';
import * as PlatformController from '../controllers/platform.controller';
import * as PlatformValidator from '../validators/platform.validator';
import * as InvoicesController from '../controllers/invoices.controller';
import * as SupportController from '../controllers/support.controller';
import * as SupportValidator from '../validators/support.validator';
import * as AuditController from '../controllers/audit.controller';
import * as AuditValidator from '../validators/audit.validator';
import { validate } from '../lib/http';
import { authorize } from '../middlewares/authorize';
import { Entity, Action } from '../constants/permissions';

/** Consola de la plataforma Sentryx: colegios y facturación de todos (rol de plataforma SUPERADMIN). */
const router = Router();

router.get('/schools', authorize(Entity.SCHOOLS, Action.READ), PlatformController.listSchools);
router.post('/schools', authorize(Entity.SCHOOLS, Action.CREATE), validate(PlatformValidator.registerSchool), PlatformController.registerSchool);
router.patch('/schools/:id', authorize(Entity.SCHOOLS, Action.UPDATE), validate(PlatformValidator.updateSchool), PlatformController.updateSchool);
router.get('/schools/:id/deletion', authorize(Entity.SCHOOLS, Action.DELETE), validate(PlatformValidator.deletionSummary), PlatformController.getDeletionSummary);
router.delete('/schools/:id', authorize(Entity.SCHOOLS, Action.DELETE), validate(PlatformValidator.deleteSchool), PlatformController.deleteSchool);
// Colegios de demostración (datos ficticios, cuentas @example.com) y acceso de la Representante Legal
router.post('/demo-schools/preview', authorize(Entity.SCHOOLS, Action.CREATE), validate(PlatformValidator.previewDemoSchool), PlatformController.previewDemoSchool);
router.post('/demo-schools', authorize(Entity.SCHOOLS, Action.CREATE), validate(PlatformValidator.createDemoSchool), PlatformController.createDemoSchoolHandler);
router.post('/schools/:id/demo-password', authorize(Entity.SCHOOLS, Action.UPDATE), validate(PlatformValidator.resetDemoPassword), PlatformController.resetDemoPassword);
router.post('/schools/:id/legal-rep-access', authorize(Entity.SCHOOLS, Action.UPDATE), validate(PlatformValidator.legalRepAccess), PlatformController.grantLegalRepAccess);

// Acuerdos comerciales: plan incluido, precio pactado y topes de cada colegio por período
router.get('/schools/:id/contracts', authorize(Entity.SCHOOLS, Action.READ), validate(PlatformValidator.listContracts), PlatformController.listContracts);
router.post('/schools/:id/contracts', authorize(Entity.SCHOOLS, Action.UPDATE), validate(PlatformValidator.createContract), PlatformController.createContract);
router.patch('/contracts/:id', authorize(Entity.SCHOOLS, Action.UPDATE), validate(PlatformValidator.updateContract), PlatformController.updateContract);
router.delete('/contracts/:id', authorize(Entity.SCHOOLS, Action.UPDATE), validate(PlatformValidator.deleteContract), PlatformController.deleteContract);
// Cuentas mensuales de los colegios: se emiten solas; desde acá se registran los pagos
router.get('/invoices', authorize(Entity.PLATFORM_BILLING, Action.READ), validate(PlatformValidator.listInvoices), InvoicesController.listInvoices);
router.patch('/invoices/:id', authorize(Entity.SCHOOLS, Action.UPDATE), validate(PlatformValidator.updateInvoice), InvoicesController.updateInvoice);
router.post('/invoices/:id/pay', authorize(Entity.SCHOOLS, Action.UPDATE), validate(PlatformValidator.payInvoice), InvoicesController.payInvoiceHandler);
router.post('/invoices/:id/cancel', authorize(Entity.SCHOOLS, Action.UPDATE), validate(PlatformValidator.cancelInvoice), InvoicesController.cancelInvoice);
router.post('/invoices/:id/reopen', authorize(Entity.SCHOOLS, Action.UPDATE), validate(PlatformValidator.invoiceAction), InvoicesController.reopenInvoice);
router.post('/invoices/:id/recalculate', authorize(Entity.SCHOOLS, Action.UPDATE), validate(PlatformValidator.invoiceAction), InvoicesController.recalculateInvoiceHandler);
router.get('/superadmins', authorize(Entity.SCHOOLS, Action.CREATE), PlatformController.listSuperadmins);
router.post('/superadmins', authorize(Entity.SCHOOLS, Action.CREATE), validate(PlatformValidator.createSuperadmin), PlatformController.createSuperadmin);
router.get('/billing', authorize(Entity.PLATFORM_BILLING, Action.READ), validate(PlatformValidator.getPlatformBilling), PlatformController.getPlatformBilling);

// Reportes de problemas de los usuarios
router.get('/support-reports', authorize(Entity.SUPPORT_REPORTS, Action.READ), validate(SupportValidator.listReports), SupportController.listReports);
router.patch('/support-reports/:id', authorize(Entity.SUPPORT_REPORTS, Action.UPDATE), validate(SupportValidator.updateReport), SupportController.updateReport);

// Auditoría de toda la plataforma (ingresos, cambios sensibles, IPs)
router.get('/activity', authorize(Entity.PLATFORM_AUDIT, Action.READ), validate(AuditValidator.listActivity), AuditController.listPlatformActivity);

export default router;
