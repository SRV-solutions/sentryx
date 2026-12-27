import { Router } from 'express';
import * as GradesController from '../controllers/grades.controller';
import * as ReportCardsController from '../controllers/reportCards.controller';
import { requireStaff } from '../middlewares/schoolSession';
import * as GradesValidator from '../validators/grades.validator';
import { validate } from '../lib/http';
import { authorize } from '../middlewares/authorize';
import { Entity, Action } from '../constants/permissions';

const router = Router();

router.get('/my-subjects', GradesController.listMySubjects);
router.get('/sheet', validate(GradesValidator.getGradeSheet), GradesController.getGradeSheet);
router.put('/sheet', authorize(Entity.GRADES, Action.UPDATE), validate(GradesValidator.saveGradeSheet), GradesController.saveGradeSheet);
router.get('/report-card/:id', validate(GradesValidator.getReportCard), GradesController.getReportCard);
router.get('/division-status/:id', authorize(Entity.GRADES, Action.READ), validate(GradesValidator.getDivisionStatus), GradesController.getDivisionStatus);
router.post('/publish', authorize(Entity.REPORT_CARDS, Action.PUBLISH), validate(GradesValidator.publishReportCards), GradesController.publishReportCards);
router.delete('/publish', authorize(Entity.REPORT_CARDS, Action.PUBLISH), validate(GradesValidator.unpublishReportCards), GradesController.unpublishReportCards);

// Boletín configurable: diseño por nivel y criterios por área
router.get('/template/:id', authorize(Entity.REPORT_CARDS, Action.UPDATE), validate(GradesValidator.getTemplate), ReportCardsController.getTemplate);
router.put('/template/:id', authorize(Entity.REPORT_CARDS, Action.UPDATE), validate(GradesValidator.saveTemplate), ReportCardsController.saveTemplate);
router.put('/template/:id/indicators', authorize(Entity.REPORT_CARDS, Action.UPDATE), validate(GradesValidator.saveIndicators), ReportCardsController.saveIndicators);
router.get('/indicators/sheet', requireStaff, validate(GradesValidator.getIndicatorSheet), ReportCardsController.getIndicatorSheet);
router.put('/indicators/sheet', authorize(Entity.GRADES, Action.UPDATE), validate(GradesValidator.saveIndicatorSheet), ReportCardsController.saveIndicatorSheet);
router.put('/report-data/:id', requireStaff, validate(GradesValidator.saveReportData), ReportCardsController.saveReportData);
router.get('/report-cards/archive', authorize(Entity.GRADES, Action.READ), validate(GradesValidator.getReportCardArchive), ReportCardsController.getReportCardArchive);
router.get('/report-cards/division/:id', authorize(Entity.GRADES, Action.READ), validate(GradesValidator.getDivisionReportCards), ReportCardsController.getDivisionReportCards);

export default router;
