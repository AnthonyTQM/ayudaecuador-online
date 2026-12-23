const FOLIO = /DON-EC-\d{8}-[A-F0-9]{4}/i;

/** Extrae el folio de una etiqueta escrita a mano o de un enlace QR escaneado. */
export function findFolio(text: string): string | null {
  return text.match(FOLIO)?.[0].toUpperCase() ?? null;
}

/** Acepta el código de la etiqueta con o sin guion, o embebido en «#lote-FOLIO.CÓDIGO». */
export function findDeliveryCode(text: string): string | null {
  const inLink = text.match(/DON-EC-\d{8}-[A-F0-9]{4}\.([A-Z0-9]{8})\b/i);
  const clean = inLink?.[1] ?? text.replace(/[\s-]/g, '');
  return /^[A-Z0-9]{8}$/i.test(clean) ? clean.toUpperCase() : null;
}

export function formatDeliveryCode(code: string): string {
  const clean = code.replace(/[\s-]/g, '').toUpperCase();
  return clean.length === 8 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean;
}
