import { Router } from 'express';
import * as PublicController from '../controllers/public.controller';
import { verifyCertificate } from '../controllers/documents.controller';
import { certificateParam } from '../validators/documents.validator';
import { validate } from '../lib/http';
import { certificateVerifyLimiter } from '../middlewares/rateLimits';

const router = Router();

router.get('/schools/:slug', PublicController.getPublicSchool);
// Quien recibe una constancia de alumno regular la verifica con el código (sin cuenta).
router.get('/certificates/:code', certificateVerifyLimiter, validate(certificateParam), verifyCertificate);

export default router;
