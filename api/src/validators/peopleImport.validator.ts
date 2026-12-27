/** Validaciones (zod) de la importación de personas de un colegio (consola de la plataforma). */
import { z } from 'zod';
import { idParam } from '../lib/http';
import { LEVEL_TYPES } from '../constants/school';
import { STAFF_ROLES } from '../constants/roles';

const name = z.string().trim().min(1).max(80);
const dni = z.string().trim().regex(/^\d{6,12}$/, 'debe tener solo números').nullable();
const person = { firstName: name, lastName: name, dni, email: z.string().trim().toLowerCase().email().max(150).nullable(), phone: z.string().trim().max(40).nullable().optional() };
const course = z.object({ level: z.enum(LEVEL_TYPES), name: z.string().trim().min(1).max(60) });

/** POST /schools/:id/people-import — una tanda; cada fila se guarda por separado y se puede repetir. */
export const importPeople = {
  params: idParam,
  body: z.object({
    students: z
      .array(
        z.object({
          firstName: name,
          lastName: name,
          dni,
          /** Curso del ciclo actual. null = ya no cursa: queda inactivo, con su familia vinculada. */
          division: course.extend({ gradeYear: z.number().int().min(0).max(9), section: z.string().trim().max(20).nullable(), shift: z.string().trim().max(30).nullable() }).nullable(),
          /** Cuenta propia (solo Secundario). */
          account: z.boolean().default(false),
        })
      )
      .max(60)
      .default([]),
    staff: z
      .array(
        z.object({
          ...person,
          roles: z.array(z.object({ role: z.enum(STAFF_ROLES as [string, ...string[]]), level: z.enum(LEVEL_TYPES).nullable(), title: z.string().trim().max(80).nullable() })).min(1).max(4),
          /** Cursos del ciclo ACTUAL a su cargo y materias que da: valen solo para este año. */
          courses: z.array(course.extend({ homeroom: z.boolean(), subjects: z.array(name.max(100)).max(20) })).max(20).default([]),
        })
      )
      .max(60)
      .default([]),
    guardians: z.array(z.object({ ...person, relationship: z.string().trim().min(1).max(40), children: z.array(z.string().regex(/^\d{6,12}$/)).max(12) })).max(60).default([]),
  }),
};
