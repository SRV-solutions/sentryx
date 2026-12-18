# Ficha de Sentryx para Google Play y App Store

Textos y respuestas para copiar en Play Console y en App Store Connect. Los pasos de las cuentas y de la publicación están en el PDF «Sentryx - Publicar la app en Google Play y App Store».

## Datos generales

| Dato | Valor |
|---|---|
| Nombre de la app | Sentryx |
| Identificador (Android e iOS) | `com.wearesrv.sentryx` |
| Categoría | Educación |
| Precio | Gratis, sin compras dentro de la app y sin anuncios |
| Idioma principal | Español (Latinoamérica) / Español (Argentina) |
| Política de privacidad | https://sentryx.wearesrv.com/privacidad |
| Eliminación de cuenta | https://sentryx.wearesrv.com/eliminar-cuenta |
| Sitio de la app | https://wearesrv.com/sentryx |
| Correo de contacto y soporte | info@wearesrv.com |

Las dos direcciones de `sentryx.wearesrv.com` existen recién cuando se publica la web con estos cambios. Hay que verificarlas abiertas en el navegador antes de enviar la app a revisión.

## Textos

**Subtítulo (App Store, hasta 30 caracteres)**

Colegio y familia conectados

**Descripción corta (Google Play, hasta 80 caracteres)**

Comunicados, mensajes, boletín y asistencia de tu colegio, en el celular.

**Texto promocional (App Store, hasta 170 caracteres)**

Todo lo del colegio en un solo lugar: comunicados con confirmación de lectura, mensajes con la escuela, boletín, asistencia y pagos.

**Palabras clave (App Store, hasta 100 caracteres, separadas por coma)**

colegio,escuela,familias,boletin,asistencia,comunicados,docentes,notas,alumnos,cuotas,preceptor

**Descripción larga (las dos tiendas)**

Sentryx es la plataforma de gestión y comunicación de tu colegio. Con esta aplicación, las familias, los docentes y el equipo del colegio tienen todo en el celular.

Para las familias
- Comunicados del colegio con confirmación de lectura y archivos adjuntos.
- Mensajes directos con la escuela.
- Boletín de cada hijo o hija, con los períodos que el colegio publica.
- Asistencia del año.
- Pagos al colegio: cuotas, matrícula, salidas y campamentos, con el comprobante de la transferencia.
- Conformidades y autorizaciones para firmar.
- Calendario escolar.

Para docentes y preceptoría
- Pase de lista desde el celular, también sin señal: se guarda y se envía solo cuando vuelve la conexión.
- Carga de notas, valoraciones y períodos de diciembre y febrero.
- Comunicados a un curso, a un nivel o a todo el colegio.
- Aulas con publicaciones, archivos y tareas.

Para la conducción y la administración
- Alumnos, familias y personal.
- Boletines, constancias y cierre de año.
- Cobros a las familias y revisión de comprobantes.
- Estadísticas y alertas.

Importante: Sentryx se usa con la cuenta que te da tu colegio. No es posible registrarse por cuenta propia. Si tu colegio todavía no usa Sentryx, escribinos a info@wearesrv.com.

**Novedades de esta versión**

Primera versión de Sentryx para celulares.

## Acceso para los revisores

Las dos tiendas piden un usuario de prueba porque la app no deja entrar sin cuenta.

| Dato | Valor |
|---|---|
| Colegio | Un colegio demo creado desde la consola de Sentryx, con datos inventados |
| Usuario familia | El de una familia del colegio demo |
| Usuario docente | El de un docente del colegio demo |
| Contraseña | La que se defina para la revisión. No dejarla escrita en el repositorio |

Nota para pegar en «Notas para la revisión» (App Store) y en «Acceso a la app» (Google Play):

> Sentryx is used by schools, their staff and families. Accounts are created by each school; there is no sign-up inside the app and there are no purchases. The credentials above belong to a demo school with fictional data. The family account shows announcements, messages, report card, attendance and payments to the school by bank transfer (the app does not process payments). The teacher account also shows attendance taking and grade entry. Sections under the "Más" tab open the school's own web platform inside the app, already signed in.

## Datos que declara la app

Sirve para «Seguridad de los datos» (Google Play) y «Privacidad de la app» (App Store).

| Dato | Se recopila | Para qué | Vinculado a la persona | Se usa para seguimiento o anuncios |
|---|---|---|---|---|
| Nombre | Sí | Funcionamiento de la app | Sí | No |
| Correo electrónico | Sí | Funcionamiento de la app, cuenta | Sí | No |
| Teléfono | Sí, si el colegio lo carga | Funcionamiento de la app | Sí | No |
| Identificadores (ID de usuario) | Sí | Funcionamiento de la app | Sí | No |
| Mensajes dentro de la app | Sí | Funcionamiento de la app | Sí | No |
| Fotos y archivos | Sí, solo los que la persona adjunta | Funcionamiento de la app | Sí | No |
| Otros contenidos del usuario (datos escolares) | Sí | Funcionamiento de la app | Sí | No |
| Identificador del dispositivo para notificaciones | Sí | Notificaciones | Sí | No |
| Información de pagos | No. La app no procesa pagos ni guarda tarjetas | | | |
| Ubicación, contactos, historial de navegación | No | | | |

- Los datos viajan cifrados.
- No se comparten con terceros para fines propios de esos terceros.
- La eliminación se pide en https://sentryx.wearesrv.com/eliminar-cuenta.
- La app no tiene anuncios.

## Público y clasificación

- Público objetivo: de 13 años en adelante. La usan adultos (familias y personal) y estudiantes de nivel Secundario.
- No está dirigida a menores de 13 años: los estudiantes de Inicial y Primario no tienen cuenta.
- Cuestionario de contenido: sin violencia, sin contenido sexual, sin apuestas, sin compras. Hay mensajes entre usuarios, limitados al colegio y moderados por el colegio.

## Gráficos

| Pieza | Tamaño | Estado |
|---|---|---|
| Ícono de la app | 1024 × 1024 | Listo en `assets/icon.png` (el mismo de la web) |
| Ícono para Google Play | 512 × 512 | Listo en `store/icono-google-play-512.png` |
| Gráfico de funciones (Google Play) | 1024 × 500 | Listo en `store/grafico-google-play-1024x500.png` |
| Capturas de celular | Las que pida cada consola al cargar la ficha | Faltan: se sacan con la app instalada desde una compilación de prueba |
| Capturas de iPad | No hacen falta | La app se declara solo para iPhone |

Las capturas se sacan con un usuario del colegio demo, nunca con datos reales de un colegio.
