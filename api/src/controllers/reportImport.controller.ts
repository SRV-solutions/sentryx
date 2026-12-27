/** Importación de boletines ya emitidos y de personas de un colegio (solo superadmin). */
import { z } from 'zod';
import { asyncHandler, notFound } from '../lib/http';
import { School } from '../models';
import { audit } from '../services/audit';
import { invalidateSchoolSession } from '../services/schoolSession';
import { importReportCourse, importReportTemplate } from '../services/reportImport';
import { importPeople as importPeopleBatch } from '../services/peopleImport';
import { reconcileAccess } from '../services/billing';
import * as V from '../validators/reportImport.validator';
import * as P from '../validators/peopleImport.validator';

const schoolOf = async (id: unknown) => {
  const school = await School.findByPk(Number(id), { attributes: ['id'] });
  if (!school) throw notFound('Ese colegio no existe.');
  return school;
};

// PUT /schools/:id/report-import/template
export const importTemplate = asyncHandler(async (req, res) => {
  const school = await schoolOf(req.params.id);
  const body = req.body as z.infer<typeof V.importTemplate.body>;
  await importReportTemplate(school.id, req.user!.id, body);
  await audit({ schoolId: school.id, userId: req.user!.id, entity: 'ReportCardTemplate', action: 'import', after: { year: body.year, level: body.level, title: body.config.title } });
  invalidateSchoolSession();
  res.json({ ok: true });
});

// POST /schools/:id/report-import/course
export const importCourse = asyncHandler(async (req, res) => {
  const school = await schoolOf(req.params.id);
  const body = req.body as z.infer<typeof V.importCourse.body>;
  const result = await importReportCourse(school.id, req.user!.id, body);
  await audit({ schoolId: school.id, userId: req.user!.id, entity: 'Division', entityId: result.divisionId, action: 'import-report-cards', after: { year: body.year, ...result } });
  invalidateSchoolSession();
  res.json(result);
});

// POST /schools/:id/people-import
export const importPeople = asyncHandler(async (req, res) => {
  const school = await schoolOf(req.params.id);
  const body = req.body as z.infer<typeof P.importPeople.body>;
  const result = await importPeopleBatch(school.id, req.user!.id, body);
  await audit({ schoolId: school.id, userId: req.user!.id, entity: 'UserRole', action: 'import', after: { students: body.students.length, staff: body.staff.length, guardians: body.guardians.length, created: result.created, failed: result.errors.length } });
  invalidateSchoolSession();
  await reconcileAccess(school.id);
  res.json(result);
});
