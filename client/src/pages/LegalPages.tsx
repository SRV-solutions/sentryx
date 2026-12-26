import { ReactNode } from 'react';
import { Link } from 'react-router-dom';

/**
 * Páginas públicas que piden las tiendas de aplicaciones (Google Play y App Store):
 * la política de privacidad y cómo pedir la eliminación de la cuenta. Se ven sin iniciar sesión.
 */
const CONTACT_EMAIL = 'info@wearesrv.com';
const UPDATED = '18 de diciembre de 2026';

const Frame = ({ title, children }: { title: string; children: ReactNode }) => (
  <div style={{ minHeight: '100vh', background: 'var(--bg)', padding: '24px 16px 48px' }}>
    <article className="card card-pad stack prose" style={{ maxWidth: 760, margin: '0 auto', lineHeight: 1.6 }}>
      <div className="row" style={{ gap: 8 }}>
        <img src="https://wearesrv.com/srv-logo-96.webp" alt="" width={28} height={28} />
        <b>Sentryx</b>
        <span className="small muted">· por SRV</span>
      </div>
      <h1 className="h1" style={{ margin: 0 }}>{title}</h1>
      <p className="small muted" style={{ margin: 0 }}>Última actualización: {UPDATED}</p>
      {children}
      <p className="small muted" style={{ marginBottom: 0 }}>
        <Link to="/privacidad">Política de privacidad</Link> · <Link to="/eliminar-cuenta">Eliminar mi cuenta</Link> · <Link to="/login">Ingresar a Sentryx</Link>
      </p>
    </article>
  </div>
);

const H = ({ children }: { children: ReactNode }) => <h2 className="h3" style={{ margin: '12px 0 0' }}>{children}</h2>;
const Mail = () => <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>;

export function PrivacyPage() {
  return (
    <Frame title="Política de privacidad">
      <p>
        Sentryx es una plataforma de gestión y comunicación escolar que SRV brinda a colegios. Esta política explica qué datos se tratan en la web
        (sentryx.wearesrv.com) y en la aplicación Sentryx para Android y iPhone, para qué se usan y qué derechos tiene cada persona.
      </p>

      <H>Quién es responsable de los datos</H>
      <p>
        El responsable de los datos de estudiantes, familias y personal es <b>el colegio</b> que usa Sentryx: decide qué se carga y para qué.
        SRV trata esos datos <b>por cuenta del colegio</b>, solo para prestar el servicio, y no los usa con fines propios.
        Las cuentas las crea el colegio; no es posible registrarse por cuenta propia.
      </p>

      <H>Qué datos se tratan</H>
      <ul>
        <li><b>Identificación y contacto:</b> nombre, apellido, DNI, correo electrónico, teléfono y foto de perfil si se carga.</li>
        <li><b>Datos escolares:</b> curso, materias, calificaciones, boletines, asistencia, convivencia, constancias y conformidades.</li>
        <li><b>Comunicaciones:</b> comunicados, mensajes entre la familia y el colegio, y los archivos adjuntos.</li>
        <li><b>Cobros del colegio:</b> los conceptos que el colegio emite y los comprobantes de transferencia que suben las familias. Sentryx no procesa pagos ni guarda datos de tarjetas.</li>
        <li><b>Datos del dispositivo:</b> el identificador para enviar notificaciones, la versión de la app, el tipo de dispositivo, la dirección IP y la fecha del último uso, para la seguridad de la sesión.</li>
        <li><b>Datos de salud:</b> solo si el colegio decide cargarlos en la ficha del estudiante.</li>
      </ul>

      <H>Para qué se usan</H>
      <ul>
        <li>Mostrar a cada persona la información del colegio que le corresponde según su rol.</li>
        <li>Enviar comunicados, mensajes y avisos, incluidas las notificaciones en el celular.</li>
        <li>Mantener la seguridad de las cuentas y registrar las acciones administrativas.</li>
        <li>Dar soporte cuando el colegio o la persona lo piden.</li>
      </ul>
      <p>No se muestran anuncios, no se venden datos y no se usan para publicidad ni para armar perfiles comerciales.</p>

      <H>Con quién se comparten</H>
      <p>
        Los datos solo los ve el personal autorizado del colegio y cada familia respecto de sus hijos. Para funcionar, Sentryx usa proveedores de
        infraestructura que los tratan por cuenta de SRV: alojamiento de la aplicación y la base de datos, almacenamiento de archivos, envío de correos
        y entrega de notificaciones (los servicios de Expo, Google y Apple). Algunos de esos proveedores operan fuera de la Argentina.
      </p>

      <H>Seguridad</H>
      <p>
        La información viaja cifrada, las contraseñas se guardan cifradas de forma irreversible, cada sesión se puede cerrar desde otro dispositivo
        y los accesos están limitados por rol.
      </p>

      <H>Cuánto tiempo se guardan</H>
      <p>
        Mientras el colegio use Sentryx y la persona siga vinculada al colegio. Cuando el colegio deja la plataforma puede pedir una copia de sus datos,
        y después se eliminan. Algunos registros pueden conservarse el tiempo que la ley exige al colegio.
      </p>

      <H>Menores de edad</H>
      <p>
        Los datos de estudiantes los carga el colegio. Las familias acceden con sus propias cuentas. Los estudiantes de nivel Secundario pueden tener una
        cuenta propia cuando el colegio la habilita. Los estudiantes de nivel Inicial y Primario no tienen cuenta.
      </p>

      <H>Tus derechos</H>
      <p>
        Podés pedir acceso, rectificación, actualización o supresión de tus datos según la Ley 25.326 de Protección de Datos Personales. El pedido se hace
        al colegio, que es el responsable, o a SRV en <Mail />, y lo derivamos al colegio. La Agencia de Acceso a la Información Pública es el órgano
        de control y atiende las denuncias y los reclamos por incumplimiento de las normas de protección de datos personales.
      </p>

      <H>Permisos de la aplicación</H>
      <ul>
        <li><b>Notificaciones:</b> para avisarte de comunicados y mensajes. Se pueden desactivar cuando quieras.</li>
        <li><b>Cámara y fotos:</b> solo cuando elegís adjuntar una foto o un archivo, por ejemplo un comprobante.</li>
      </ul>

      <H>Cambios y contacto</H>
      <p>
        Si esta política cambia, se publica acá con la fecha nueva. Consultas: <Mail />.
      </p>
    </Frame>
  );
}

export function DeleteAccountPage() {
  return (
    <Frame title="Eliminar mi cuenta de Sentryx">
      <p>
        Las cuentas de Sentryx las crea y administra cada colegio. Por eso la baja se pide al colegio o a SRV, y no hace falta tener la aplicación instalada.
      </p>

      <H>Cómo pedirla</H>
      <ol>
        <li>Escribí a la secretaría o administración de tu colegio, o a <Mail /> desde el correo con el que ingresás a Sentryx.</li>
        <li>Indicá tu nombre y apellido, el colegio y que querés eliminar tu cuenta.</li>
        <li>Te confirmamos por correo cuando la cuenta quede eliminada. El plazo máximo es de 30 días.</li>
      </ol>

      <H>Qué se elimina</H>
      <ul>
        <li>Tu acceso a la web y a la aplicación, y las sesiones abiertas en todos tus dispositivos.</li>
        <li>Tus datos de contacto, tu foto de perfil y los identificadores de notificaciones de tus dispositivos.</li>
      </ul>

      <H>Qué puede conservar el colegio</H>
      <p>
        El colegio es responsable del legajo escolar. Puede conservar los registros que la normativa educativa le exige guardar, como calificaciones,
        asistencia, boletines y comunicaciones ya enviadas, durante el plazo que corresponda.
      </p>

      <H>Si solo querés dejar de recibir avisos</H>
      <p>
        Podés desactivar las notificaciones desde la aplicación, en «Más», o cerrar la sesión en todos tus dispositivos desde tu perfil, sin eliminar la cuenta.
      </p>
    </Frame>
  );
}
