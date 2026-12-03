import { Request, Response, NextFunction } from 'express';
import { forbidden } from '../lib/http';

/**
 * Lo ÚNICO que una cuenta de familia o de estudiante puede escribir. Todo lo demás (aulas, materias,
 * divisiones, notas, asistencia, comunicados, publicaciones, personas, configuración) queda bloqueado
 * aunque algún endpoint olvidara su chequeo de permiso.
 */
export const NON_STAFF_WRITE_ALLOWLIST: Array<{ method: string; path: RegExp; why: string }> = [
  { method: 'POST', path: /^\/threads$/, why: 'Iniciar una conversación (solo con sus contactos permitidos)' },
  { method: 'POST', path: /^\/threads\/\d+\/messages$/, why: 'Responder en una conversación propia' },
  { method: 'POST', path: /^\/threads\/\d+\/read$/, why: 'Marcar como leída' },
  { method: 'POST', path: /^\/announcements\/\d+\/ack$/, why: 'Confirmar lectura de un comunicado' },
  { method: 'POST', path: /^\/announcements\/personal$/, why: 'Enviar un comunicado a la escuela (solo a sus contactos: docentes, preceptoría, conducción)' },
  { method: 'POST', path: /^\/announcements\/\d+\/reply$/, why: 'Responder un comunicado que lo permite (solo a quien lo envió)' },
  { method: 'PUT', path: /^\/students\/\d+\/email$/, why: 'Cargar el email de la cuenta de su hijo/a o la propia (estudiante)' },
  { method: 'POST', path: /^\/files\/presign$/, why: 'Subir un adjunto para un mensaje' },
  { method: 'POST', path: /^\/files\/\d+\/confirm$/, why: 'Confirmar la subida del adjunto' },
  { method: 'DELETE', path: /^\/files\/\d+$/, why: 'Borrar un archivo propio' },
  { method: 'POST', path: /^\/channels\/\d+\/messages$/, why: 'Escribir en el canal de su curso' },
  { method: 'POST', path: /^\/channels\/\d+\/read$/, why: 'Marcar el canal como leído' },
  { method: 'POST', path: /^\/quiz-assignments\/\d+\/attempt$/, why: 'Responder un juego asignado a su curso (estudiantes)' },
  { method: 'POST', path: /^\/plans\/requests$/, why: 'Pedir un cambio de plan (lo aprueba la Representante Legal)' },
  { method: 'POST', path: /^\/payments\/proofs$/, why: 'Informar el pago de cuotas de sus hijos con el comprobante de la transferencia' },
  { method: 'POST', path: /^\/certificates$/, why: 'Descargar la constancia de alumno regular de sus hijos (o la propia)' },
  { method: 'POST', path: /^\/consents\/\d+\/respond$/, why: 'Aceptar o responder una conformidad por su hijo/a' },
];

export const isAllowedForNonStaff = (method: string, path: string) =>
  NON_STAFF_WRITE_ALLOWLIST.some((r) => r.method === method.toUpperCase() && r.path.test(path));

/** Bloquea toda escritura de familias y estudiantes fuera de la lista anterior. */
export const nonStaffWriteGuard = (req: Request, _res: Response, next: NextFunction) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.schoolSession?.isStaff) return next();
  if (isAllowedForNonStaff(req.method, req.path)) return next();
  next(forbidden('Las cuentas de familias y estudiantes no pueden crear, editar ni eliminar contenido de la institución.'));
};
