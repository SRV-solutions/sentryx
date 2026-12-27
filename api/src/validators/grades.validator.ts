/** Validaciones (zod) de las rutas de grades. */
import { z } from 'zod';
import { idParam } from '../lib/http';

export const sheetQuery = z.object({ divisionId: z.coerce.number().int(), subjectId: z.coerce.number().int() });

export const saveBody = z.object({
  divisionId: z.number().int(),
  subjectId: z.number().int(),
  periodId: z.number().int(),
  entries: z
    .array(
      z.object({
        studentId: z.number().int(),
        numericValue: z.number().nullish(),
        conceptualValue: z.string().max(40).nullish(),
        narrative: z.string().max(5000).nullish(),
        observation: z.string().max(500).nullish(),
      })
    )
    .min(1)
    .max(80),
});

/** GET /sheet */
export const getGradeSheet = { query: sheetQuery };

/** PUT /sheet */
export const saveGradeSheet = { body: saveBody };

/** GET /report-card/:id */
export const getReportCard = { params: idParam, query: z.object({ yearId: z.coerce.number().int().optional() }) };

/** GET /division-status/:id */
export const getDivisionStatus = { params: idParam };

/** POST /publish */
export const publishReportCards = { body: z.object({ divisionId: z.number().int(), periodId: z.number().int(), notifyFamilies: z.boolean().default(true) }) };

/** DELETE /publish */
export const unpublishReportCards = { body: z.object({ divisionId: z.number().int(), periodId: z.number().int() }) };

// ---------------- Boletín configurable ----------------

const band = z
  .object({ label: z.string().trim().min(1).max(40), min: z.number().min(0).max(100), max: z.number().min(0).max(100), description: z.string().trim().max(400).nullish(), group: z.string().trim().max(40).nullish() })
  .refine((b) => b.min <= b.max, 'En cada rango, "desde" no puede ser mayor que "hasta".');

const reportFields = z.array(z.object({ key: z.string().regex(/^[a-z0-9][a-z0-9_]{0,29}$/), label: z.string().trim().min(1).max(120), type: z.enum(['YESNO', 'TEXT']) })).max(12);

export const reportCardConfig = z
  .object({
    title: z.string().trim().min(2).max(120),
    headerLines: z.array(z.string().trim().min(1).max(120)).max(4),
    cover: z.boolean(),
    institutional: z.object({ enabled: z.boolean(), title: z.string().trim().max(120), text: z.string().trim().max(6000) }),
    bands: z.array(band).max(10),
    labelOnlyYears: z.array(z.number().int().min(0).max(9)).max(10),
    showScale: z.boolean(),
    general: z.object({ enabled: z.boolean(), title: z.string().trim().max(80), fields: reportFields }),
    // Opcional: los diseños guardados antes de sumar esta sección no lo traen.
    additional: z.object({ enabled: z.boolean(), title: z.string().trim().max(80), fields: reportFields }).default({ enabled: false, title: 'Datos adicionales', fields: [] }),
    ppi: z.boolean(),
    indicators: z.boolean(),
    attitudinal: z.object({ enabled: z.boolean(), title: z.string().trim().max(80) }),
    attendance: z.boolean(),
    finalColumn: z.boolean(),
    observations: z.boolean(),
    entryExit: z.boolean(),
    blocks: z.array(z.object({ title: z.string().trim().max(120), text: z.string().trim().min(1).max(4000) })).max(6),
    signatures: z.array(z.object({ label: z.string().trim().min(1).max(60), name: z.string().trim().max(80), courseTeacher: z.boolean().optional() })).max(6),
    footer: z.string().trim().max(300),
  })
  .refine((c) => {
    const keys = [...c.general.fields, ...c.additional.fields].map((f) => f.key);
    return new Set(keys).size === keys.length;
  }, 'Hay dos datos del alumno con la misma clave.');

/** GET /template/:id (id = nivel) */
export const getTemplate = { params: idParam };

/** PUT /template/:id */
export const saveTemplate = { params: idParam, body: z.object({ config: reportCardConfig }) };

/**
 * PUT /template/:id/indicators: guarda la lista completa de un grupo de criterios, en el orden recibido.
 * subjectId = materia · subjectId y parentId null = áreas actitudinales · parentId = criterios de un área actitudinal.
 */
export const saveIndicators = {
  params: idParam,
  body: z.object({
    subjectId: z.number().int().nullable(),
    parentId: z.number().int().nullable(),
    gradeYear: z.number().int().min(0).max(9).nullable(),
    items: z.array(z.object({ id: z.number().int().optional(), text: z.string().trim().min(2).max(400) })).max(40),
  }),
};

export const indicatorSheetQuery = z.object({ divisionId: z.coerce.number().int(), subjectId: z.coerce.number().int().optional() });

/** GET /indicators/sheet: sin subjectId, las valoraciones actitudinales del curso. */
export const getIndicatorSheet = { query: indicatorSheetQuery };

export const indicatorSaveBody = z.object({
  divisionId: z.number().int(),
  subjectId: z.number().int().nullable(),
  periodId: z.number().int(),
  entries: z
    .array(z.object({ studentId: z.number().int(), indicatorId: z.number().int(), numericValue: z.number().nullish(), conceptualValue: z.string().max(40).nullish() }))
    .min(1)
    .max(2500),
});

/** PUT /indicators/sheet */
export const saveIndicatorSheet = { body: indicatorSaveBody };

/** PUT /report-data/:id (id = alumno) */
export const saveReportData = {
  params: idParam,
  body: z.object({ general: z.record(z.string().regex(/^[a-z0-9_]{1,30}$/), z.string().trim().max(300)), ppiSubjectIds: z.array(z.number().int()).max(40) }),
};

/** GET /report-cards/division/:id */
export const getDivisionReportCards = { params: idParam };

/** GET /report-cards/archive: sin yearId, el ciclo actual. */
export const reportCardArchiveQuery = z.object({ yearId: z.coerce.number().int().positive().optional() });
export const getReportCardArchive = { query: reportCardArchiveQuery };
