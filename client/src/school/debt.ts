/**
 * Cobranzas: cuánto debe un alumno, el mensaje para la familia y el enlace de WhatsApp.
 * Funciones puras (sin React) para poder probarlas solas.
 */

export interface DebtCharge { id: number; concept: string; amount: number; dueDate: string; status: 'PENDING' | 'IN_REVIEW' | 'PAID' | 'CANCELLED' }
export interface DebtAccount { holder: string; cuit?: string; bank?: string; cbu: string | null; alias: string | null }

/** "$ 180.000" con espacio común (el de Intl es de no separación y se ve raro al pegarlo en otros lados). */
export const plainMoney = (n: number) => n.toLocaleString('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 2 }).replace(/,00$/, '').replace(/ /g, ' ');
const dayMonth = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const cents = (rows: DebtCharge[]) => rows.reduce((s, c) => s + Math.round(c.amount * 100), 0);

/**
 * Lo pendiente de un alumno separado como lo reclama cobranzas: meses anteriores, este mes y lo que vence más
 * adelante (que todavía no se reclama). Lo que está en revisión (ya mandaron comprobante) va aparte.
 */
export const debtBreakdown = (charges: DebtCharge[], today: string) => {
  const month = today.slice(0, 7);
  const open = charges.filter((c) => c.status === 'PENDING').sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.id - b.id);
  const previous = open.filter((c) => c.dueDate.slice(0, 7) < month);
  const current = open.filter((c) => c.dueDate.slice(0, 7) === month);
  const upcoming = open.filter((c) => c.dueDate.slice(0, 7) > month);
  return {
    previous, current, upcoming,
    previousAmount: cents(previous) / 100,
    currentAmount: cents(current) / 100,
    upcomingAmount: cents(upcoming) / 100,
    /** Lo que se reclama hoy: meses anteriores más este mes. */
    dueAmount: (cents(previous) + cents(current)) / 100,
    inReviewAmount: cents(charges.filter((c) => c.status === 'IN_REVIEW')) / 100,
  };
};

/** El mensaje para la familia. Devuelve '' si no hay nada para reclamar (nada vencido ni que venza este mes). */
export const debtMessage = (input: {
  school: string;
  student: { firstName: string; lastName: string; division?: string | null };
  charges: DebtCharge[];
  today: string;
  account?: DebtAccount | null;
}) => {
  const { school, student, charges, today, account } = input;
  const b = debtBreakdown(charges, today);
  if (!b.dueAmount) return '';
  const what =
    b.previousAmount && b.currentAmount
      ? `tienen pendiente ${plainMoney(b.previousAmount)} de meses anteriores más ${plainMoney(b.currentAmount)} de este mes, con un total de *${plainMoney(b.dueAmount)}*`
      : b.previousAmount
        ? `tienen pendiente *${plainMoney(b.previousAmount)}* de meses anteriores`
        : `tienen pendiente *${plainMoney(b.currentAmount)}* de este mes`;
  const items = [...b.previous, ...b.current];
  const shown = items.slice(0, 8);
  const lines = [
    `Hola, familia ${student.lastName}. Les escribimos de ${school} por los pagos de ${student.firstName} ${student.lastName}${student.division ? ` (${student.division})` : ''}.`,
    '',
    `Según nuestros registros, ${what}.`,
  ];
  if (items.length > 1) {
    lines.push('', 'Detalle:');
    for (const c of shown) lines.push(`- ${c.concept}: ${plainMoney(c.amount)} (${c.dueDate < today ? 'venció' : 'vence'} el ${dayMonth(c.dueDate)})`);
    if (items.length > shown.length) lines.push(`- y ${items.length - shown.length} más`);
  } else {
    lines.push(`Corresponde a ${items[0].concept} (${items[0].dueDate < today ? 'venció' : 'vence'} el ${dayMonth(items[0].dueDate)}).`);
  }
  if (b.inReviewAmount) lines.push('', `Ya recibimos un comprobante por ${plainMoney(b.inReviewAmount)} que estamos revisando: no está incluido en ese total.`);
  const to = account?.alias ? `al alias ${account.alias}` : account?.cbu ? `al CBU ${account.cbu}` : '';
  lines.push(
    '',
    to
      ? `Pueden transferir ${to} (${account!.holder}) y subir el comprobante en Sentryx, en la sección Pagos.`
      : 'Pueden acercarse a administración para regularizarlo.',
    'Si ya lo pagaron, avísennos y lo revisamos. Muchas gracias.'
  );
  return lines.join('\n');
};

/**
 * Teléfono argentino como lo quiere WhatsApp: 54 9 + característica + número, sin 0 ni 15.
 * Acepta "11 2345-6789", "011 15 2345 6789", "+54 9 11 2345-6789", "(0221) 15-456-7890"…
 * Devuelve null si no alcanza para armar el número (por ejemplo, sin característica).
 * Un número de otro país se respeta si viene con "+" y su código.
 */
export const waNumber = (phone: string | null | undefined): string | null => {
  if (!phone) return null;
  const raw = phone.trim();
  let d = raw.replace(/\D/g, '');
  if (!d) return null;
  const international = raw.startsWith('+') || d.startsWith('00');
  if (d.startsWith('00')) d = d.slice(2);
  if (international && !d.startsWith('54')) return d.length >= 8 && d.length <= 15 ? d : null;
  if (d.startsWith('54') && (international || d.length >= 12)) d = d.slice(2);
  if (d.startsWith('9') && d.length >= 11) d = d.slice(1);
  d = d.replace(/^0+/, '');
  if (d.length === 12) {
    // característica (2 a 4 dígitos) + 15 + número: se saca el 15
    const at = d.startsWith('11') ? 2 : d.slice(3, 5) === '15' ? 3 : d.slice(4, 6) === '15' ? 4 : -1;
    if (at < 0) return null;
    d = d.slice(0, at) + d.slice(at + 2);
  }
  // Con 10 dígitos está completo, salvo "15 2345 6789": le falta la característica y no se puede adivinar.
  return d.length === 10 && !d.startsWith('15') ? `549${d}` : null;
};

/**
 * Enlace que abre el chat con el mensaje ya escrito. En la computadora va directo a WhatsApp Web; en el celular
 * (o dentro de la app) usa wa.me, que abre la aplicación de WhatsApp.
 */
export const waUrl = (number: string, text: string, userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : '') =>
  /Android|iPhone|iPad|iPod|SentryxApp\//i.test(userAgent)
    ? `https://wa.me/${number}?text=${encodeURIComponent(text)}`
    : `https://web.whatsapp.com/send?phone=${number}&text=${encodeURIComponent(text)}`;

/** Lo que lleva el QR de transferencia: alias (o CBU), monto y titular, en texto para leer con la cámara. */
export const transferText = (account: DebtAccount, amount?: number) =>
  [
    `Transferencia a ${account.holder}`,
    account.alias ? `Alias: ${account.alias}` : null,
    !account.alias && account.cbu ? `CBU: ${account.cbu}` : null,
    amount && amount > 0 ? `Monto: ${plainMoney(amount)}` : null,
    account.cuit ? `CUIT: ${account.cuit}` : null,
    account.bank ? `Banco: ${account.bank}` : null,
  ]
    .filter(Boolean)
    .join('\n');
