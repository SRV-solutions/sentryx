import { Router } from 'express';
import * as DocumentsController from '../controllers/documents.controller';
import * as DocumentsValidator from '../validators/documents.validator';
import { validate } from '../lib/http';
import { authorize } from '../middlewares/authorize';
import { Entity, Action } from '../constants/permissions';

/**
 * Documentos del colegio.
 * Constancia de alumno regular: familia (sus hijos), estudiante (la propia) o personal con users:update.
 * Conformidades: las piden quienes tienen consents:create; las siguen quienes tienen consents:read; responden las familias.
 */
const router = Router();

router.post('/certificates', validate(DocumentsValidator.createCertificate), DocumentsController.createCertificate);
router.get('/certificates/:code', validate(DocumentsValidator.certificateParam), DocumentsController.getCertificate);

// Familias (antes que /consents/:id).
router.get('/consents/mine', DocumentsController.getMyConsents);
router.post('/consents/:id/respond', validate(DocumentsValidator.respondConsent), DocumentsController.respondConsent);

router.get('/consents', authorize(Entity.CONSENTS, Action.READ), DocumentsController.listConsents);
router.post('/consents/preview', authorize(Entity.CONSENTS, Action.CREATE), validate(DocumentsValidator.previewConsent), DocumentsController.previewConsent);
router.post('/consents', authorize(Entity.CONSENTS, Action.CREATE), validate(DocumentsValidator.createConsent), DocumentsController.createConsent);
router.get('/consents/:id', authorize(Entity.CONSENTS, Action.READ), validate(DocumentsValidator.getConsent), DocumentsController.getConsent);
router.post('/consents/:id/remind', authorize(Entity.CONSENTS, Action.CREATE), validate(DocumentsValidator.consentId), DocumentsController.remindConsent);
router.post('/consents/:id/close', authorize(Entity.CONSENTS, Action.CREATE), validate(DocumentsValidator.consentId), DocumentsController.closeConsent);

export default router;
