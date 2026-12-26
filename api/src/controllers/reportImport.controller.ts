/** Importación de boletines ya emitidos por el colegio (solo superadmin). */
import { z } from 'zod';
import { asyncHandler, notFound } from '../lib/http';
import { School } from '../models';
import { audit } from '../services/audit';
import { invalidateSchoolSession } from '../services/schoolSession';
import { importReportCourse, importReportTemplate } from '../services/reportImport';
import * as V from '../validators/reportImport.validator';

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
