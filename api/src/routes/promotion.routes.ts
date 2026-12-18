import { Router } from 'express';
import * as PromotionController from '../controllers/promotion.controller';
import * as PromotionValidator from '../validators/promotion.validator';
import { requireStaff } from '../middlewares/schoolSession';
import { validate } from '../lib/http';
import { authorize } from '../middlewares/authorize';
import { Entity, Action } from '../constants/permissions';

/**
 * Cierre de año: OK docente de promoción (Inicial y Primario) y materias pendientes de los estudiantes.
 * El plan de promoción y su aplicación están en academic.routes.ts.
 */
const router = Router();

// OK docente: propone la docente a cargo del curso o la conducción del nivel (lo controla el controlador).
router.get('/promotions/proposals', requireStaff, PromotionController.listProposalCourses);
router.get('/promotions/proposals/:id', requireStaff, validate(PromotionValidator.getProposal), PromotionController.getProposal);
router.put('/promotions/proposals/:id', requireStaff, validate(PromotionValidator.saveProposal), PromotionController.saveProposal);
router.put('/promotions/proposals/:id/teacher', requireStaff, validate(PromotionValidator.setHomeroomTeacher), PromotionController.setHomeroomTeacher);

// Materias pendientes: las administra la conducción; el docente asignado registra las instancias.
router.get('/pending-subjects/teachers', authorize(Entity.GRADES, Action.UPDATE_ANY), PromotionController.listPendingTeachers);
router.get('/pending-subjects/options', authorize(Entity.GRADES, Action.UPDATE_ANY), validate(PromotionValidator.pendingOptions), PromotionController.pendingOptions);
router.get('/pending-subjects', requireStaff, validate(PromotionValidator.listPending), PromotionController.listPending);
router.post('/pending-subjects', authorize(Entity.GRADES, Action.UPDATE_ANY), validate(PromotionValidator.createPending), PromotionController.createPending);
router.patch('/pending-subjects/:id', requireStaff, validate(PromotionValidator.updatePending), PromotionController.updatePending);
router.delete('/pending-subjects/:id', authorize(Entity.GRADES, Action.UPDATE_ANY), validate(PromotionValidator.deletePending), PromotionController.deletePending);

export default router;
