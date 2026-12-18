/**
 * La web dentro de la app móvil de Sentryx (pantalla "Web" de la app, un WebView).
 * La app se identifica en el user agent ("SentryxApp/1.2.0") y ya trae su propia navegación,
 * así que acá se ocultan el menú, la barra superior y la barra inferior: queda solo la pantalla.
 */
type AppMessage =
  | { type: 'route'; path: string }
  | { type: 'session-ended' };

declare global {
  interface Window {
    ReactNativeWebView?: { postMessage: (data: string) => void };
  }
}

export const isEmbedded = (): boolean => typeof navigator !== 'undefined' && /SentryxApp\//.test(navigator.userAgent);

/** Avisa a la app (cambio de pantalla, sesión cerrada). Fuera de la app no hace nada. */
export const tellApp = (message: AppMessage) => {
  try {
    window.ReactNativeWebView?.postMessage(JSON.stringify(message));
  } catch {
    /* sin puente: la web sigue funcionando sola */
  }
};
