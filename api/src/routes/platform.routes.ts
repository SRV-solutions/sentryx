import { Router } from 'express';
import * as PlatformController from '../controllers/platform.controller';
import * as PlatformValidator from '../validators/platform.validator';
import * as InvoicesController from '../controllers/invoices.controller';
import * as ArcaController from '../controllers/arca.controller';
import * as FiscalValidator from '../validators/fiscal.validator';
import * as SupportController from '../controllers/support.controller';
import * as SupportValidator from '../validators/support.validator';
import * as AuditController from '../controllers/audit.controller';
import * as AuditValidator from '../validators/audit.validator';
import * as ReportImportController from '../controllers/reportImport.controller';
import * as ReportImportValidator from '../validators/reportImport.validator';
import * as PeopleImportValidator from '../validators/peopleImport.validator';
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
// Eliminar un usuario de todo Sentryx: mismo permiso que eliminar colegios (solo superadmin).
router.get('/users/:id/deletion', authorize(Entity.SCHOOLS, Action.DELETE), validate(PlatformValidator.userDeletion), PlatformController.getUserDeletion);
router.delete('/users/:id', authorize(Entity.SCHOOLS, Action.DELETE), validate(PlatformValidator.deleteUser), PlatformController.deleteUserAccount);
// Colegios de demostración (datos ficticios, cuentas @example.com) y acceso de la Representante Legal
router.post('/demo-schools/preview', authorize(Entity.SCHOOLS, Action.CREATE), validate(PlatformValidator.previewDemoSchool), PlatformController.previewDemoSchool);
router.post('/demo-schools', authorize(Entity.SCHOOLS, Action.CREATE), validate(PlatformValidator.createDemoSchool), PlatformController.createDemoSchoolHandler);
router.post('/schools/:id/demo-password', authorize(Entity.SCHOOLS, Action.UPDATE), validate(PlatformValidator.resetDemoPassword), PlatformController.resetDemoPassword);
router.post('/schools/:id/legal-rep-access', authorize(Entity.SCHOOLS, Action.UPDATE), validate(PlatformValidator.legalRepAccess), PlatformController.grantLegalRepAccess);
// Historial de boletines de un colegio: diseño de cada nivel y ciclo, y después un curso por pedido
router.put('/schools/:id/report-import/template', authorize(Entity.SCHOOLS, Action.UPDATE), validate(ReportImportValidator.importTemplate), ReportImportController.importTemplate);
router.post('/schools/:id/report-import/course', authorize(Entity.SCHOOLS, Action.UPDATE), validate(ReportImportValidator.importCourse), ReportImportController.importCourse);
// Alumnos, personal y familias que vienen de otra plataforma: sin mails ni avisos
router.post('/schools/:id/people-import', authorize(Entity.SCHOOLS, Action.UPDATE), validate(PeopleImportValidator.importPeople), ReportImportController.importPeople);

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
// Factura electrónica de ARCA: emisores (SRV y cada colegio), datos fiscales de los colegios y cuenta bancaria de SRV
router.get('/arca', authorize(Entity.PLATFORM_BILLING, Action.READ), ArcaController.getArca);
router.put('/arca/account', authorize(Entity.SCHOOLS, Action.UPDATE), validate(FiscalValidator.putSrvAccount), ArcaController.putSrvAccount);
router.put('/arca/issuers/:scope', authorize(Entity.SCHOOLS, Action.UPDATE), validate(FiscalValidator.putIssuer), ArcaController.putIssuer);
router.post('/arca/issuers/:scope/test', authorize(Entity.SCHOOLS, Action.UPDATE), validate(FiscalValidator.testIssuer), ArcaController.testIssuer);
router.put('/schools/:id/fiscal-data', authorize(Entity.SCHOOLS, Action.UPDATE), validate(FiscalValidator.putSchoolFiscalData), ArcaController.putSchoolFiscalData);
router.post('/invoices/:id/fiscal', authorize(Entity.SCHOOLS, Action.UPDATE), validate(FiscalValidator.byId), ArcaController.issueInvoiceFiscal);
router.get('/fiscal-invoices/:id', authorize(Entity.PLATFORM_BILLING, Action.READ), validate(FiscalValidator.byId), ArcaController.getFiscalInvoice);
// Transferencias que informan los colegios por su cuenta mensual
router.get('/invoice-payments/:id/file', authorize(Entity.PLATFORM_BILLING, Action.READ), validate(FiscalValidator.byId), ArcaController.getTransferFile);
router.post('/invoice-payments/:id/approve', authorize(Entity.SCHOOLS, Action.UPDATE), validate(FiscalValidator.approveTransfer), ArcaController.approveTransfer);
router.post('/invoice-payments/:id/reject', authorize(Entity.SCHOOLS, Action.UPDATE), validate(FiscalValidator.rejectTransfer), ArcaController.rejectTransfer);
router.get('/superadmins', authorize(Entity.SCHOOLS, Action.CREATE), PlatformController.listSuperadmins);
router.post('/superadmins', authorize(Entity.SCHOOLS, Action.CREATE), validate(PlatformValidator.createSuperadmin), PlatformController.createSuperadmin);
router.get('/billing', authorize(Entity.PLATFORM_BILLING, Action.READ), validate(PlatformValidator.getPlatformBilling), PlatformController.getPlatformBilling);

// Reportes de problemas de los usuarios
router.get('/support-reports', authorize(Entity.SUPPORT_REPORTS, Action.READ), validate(SupportValidator.listReports), SupportController.listReports);
router.patch('/support-reports/:id', authorize(Entity.SUPPORT_REPORTS, Action.UPDATE), validate(SupportValidator.updateReport), SupportController.updateReport);

// Auditoría de toda la plataforma (ingresos, cambios sensibles, IPs)
router.get('/activity', authorize(Entity.PLATFORM_AUDIT, Action.READ), validate(AuditValidator.listActivity), AuditController.listPlatformActivity);

export default router;
