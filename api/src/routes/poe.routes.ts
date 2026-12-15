import { Router } from 'express';
import * as PoeController from '../controllers/poe.controller';
import * as PoeValidator from '../validators/poe.validator';
import { requireStaff } from '../middlewares/schoolSession';
import { validate } from '../lib/http';
import { authorize } from '../middlewares/authorize';
import { Entity, Action } from '../constants/permissions';

/** Período de Orientación y Evaluación (POE): planilla por materia y ficha volante por estudiante. */
const router = Router();

router.get('/courses', requireStaff, validate(PoeValidator.getPoeCourses), PoeController.listPoeCourses);
router.get('/sheet', requireStaff, validate(PoeValidator.getPoeSheet), PoeController.getPoeSheet);
router.put('/sheet', authorize(Entity.GRADES, Action.UPDATE), validate(PoeValidator.savePoeSheet), PoeController.savePoeSheet);
router.get('/cards/:id', authorize(Entity.GRADES, Action.READ), validate(PoeValidator.getPoeCards), PoeController.getPoeCards);

export default router;
