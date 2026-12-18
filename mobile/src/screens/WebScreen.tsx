import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BackHandler, Linking, Platform, View } from 'react-native';
import { WebView } from 'react-native-webview';
import type { WebViewMessageEvent, WebViewNavigation } from 'react-native-webview';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import * as WebBrowser from 'expo-web-browser';
import { useAuth } from '../context/AuthContext';
import { useSchool } from '../context/SchoolContext';
import { useTheme } from '../theme';
import { Button, Empty, IconButton, Spinner, toast } from '../ui';
import { apiGet, apiSend } from '../lib/api';
import { APP_VERSION, WEB_URL } from '../config';
import type { RootStackParamList } from '../navigation';

type Props = NativeStackScreenProps<RootStackParamList, 'Web'>;

/** Texto seguro para pegar dentro de un <script>: un literal de JavaScript sin "<" ni saltos raros. */
const LINE_SEP = String.fromCharCode(0x2028);
const PARA_SEP = String.fromCharCode(0x2029);
const jsString = (value: string) => JSON.stringify(value).replace(/</g, '\\u003c').split(LINE_SEP).join('\\u2028').split(PARA_SEP).join('\\u2029');

/**
 * Página de arranque: se carga con la dirección de la web como base, así comparte su almacenamiento.
 * Deja la sesión de la app (la misma, no una nueva), el colegio y el tema, y recién ahí abre la pantalla pedida.
 */
const bootHtml = (opts: { session: string; schoolId: number | null; dark: boolean; url: string; bg: string }) => `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>html,body{margin:0;height:100%;background:${opts.bg}}</style></head><body><script>
try {
  var school = ${jsString(opts.schoolId ? String(opts.schoolId) : '')};
  localStorage.setItem('user', ${jsString(opts.session)});
  if (school) {
    if (localStorage.getItem('sentryx.schoolId') !== school) localStorage.removeItem('sentryx.levelId');
    localStorage.setItem('sentryx.schoolId', school);
  }
  localStorage.setItem('theme', ${jsString(opts.dark ? 'dark' : 'light')});
} catch (e) {}
location.replace(${jsString(opts.url)});
</script></body></html>`;

const isWebUrl = (url: string) => url === WEB_URL || url.startsWith(`${WEB_URL}/`) || url.startsWith(`${WEB_URL}?`) || url.startsWith(`${WEB_URL}#`);

/**
 * Una sección de la web adentro de la app, con la sesión ya iniciada. La web detecta la app por el user agent
 * y oculta su menú: queda solo la pantalla. Lo que no es de Sentryx (enlaces, descargas) se abre en el navegador.
 */
export default function WebScreen({ route, navigation }: Props) {
  const { path, title } = route.params;
  const { user } = useAuth();
  const { schoolId } = useSchool();
  const { colors, dark } = useTheme();
  const web = useRef<WebView<object>>(null);
  const [canGoBack, setCanGoBack] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const currentPath = useRef(path);

  // La página de arranque se arma una vez por intento: si el token se renueva mientras tanto, la pantalla no se recarga.
  const html = useMemo(
    () => bootHtml({ session: JSON.stringify(user), schoolId, dark, url: `${WEB_URL}${path.startsWith('/') ? path : `/${path}`}`, bg: colors.bg }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [attempt, path]
  );

  /** Para imprimir o descargar: abre la web en el navegador del teléfono, ya con la sesión iniciada. */
  const openInBrowser = useCallback(async () => {
    try {
      const { url } = await apiSend<{ url: string }>('POST', '/users/login-link');
      await WebBrowser.openBrowserAsync(url);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'No se pudo abrir el navegador.', true);
    }
  }, []);

  useLayoutEffect(() => {
    navigation.setOptions({
      title: title ?? 'Sentryx',
      headerRight: () => <IconButton icon="external-link" label="Abrir en el navegador para imprimir o descargar" onPress={openInBrowser} />,
    });
  }, [navigation, title, openInBrowser]);

  // Botón Atrás de Android: primero vuelve dentro de la sección; si no hay más, cierra la pantalla.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!canGoBack) return false;
      web.current?.goBack();
      return true;
    });
    return () => sub.remove();
  }, [canGoBack]);

  /** La web quedó sin sesión: se cierra la pantalla y la app comprueba la suya (si también venció, vuelve al ingreso). */
  const sessionEnded = useCallback(() => {
    if (navigation.canGoBack()) navigation.goBack();
    apiGet('/users/me').catch(() => {});
  }, [navigation]);

  const onMessage = useCallback(
    (e: WebViewMessageEvent) => {
      try {
        const msg = JSON.parse(e.nativeEvent.data) as { type?: string; path?: string };
        if (msg.type === 'session-ended') sessionEnded();
        if (msg.type === 'route' && msg.path) {
          currentPath.current = msg.path;
          if (msg.path.startsWith('/login')) sessionEnded();
        }
      } catch {
        /* mensaje que no es de Sentryx */
      }
    },
    [sessionEnded]
  );

  const onNav = useCallback((s: WebViewNavigation) => setCanGoBack(s.canGoBack), []);

  /** Solo la web de Sentryx se queda en la app; el resto (adjuntos, enlaces, teléfonos, correo) sale al sistema. */
  const shouldLoad = useCallback((req: { url: string }) => {
    const { url } = req;
    if (isWebUrl(url) || url.startsWith('about:') || url.startsWith('data:') || url.startsWith('blob:')) return true;
    Linking.openURL(url).catch(() => toast('No se pudo abrir el enlace.', true));
    return false;
  }, []);

  if (!user) return null;
  if (failed)
    return (
      <View style={{ flex: 1, justifyContent: 'center', padding: 24, backgroundColor: colors.bg }}>
        <Empty icon="wifi-off" title="No se pudo abrir" text="Revisá el wifi o los datos e intentá de nuevo." action={<Button title="Reintentar" small onPress={() => (setFailed(false), setAttempt((n) => n + 1))} />} />
      </View>
    );

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <WebView<object>
        key={attempt}
        ref={web}
        source={{ html, baseUrl: WEB_URL }}
        applicationNameForUserAgent={`SentryxApp/${APP_VERSION}`}
        onMessage={onMessage}
        onNavigationStateChange={onNav}
        onShouldStartLoadWithRequest={shouldLoad}
        onError={() => setFailed(true)}
        setSupportMultipleWindows={false}
        startInLoadingState
        renderLoading={() => (
          <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, justifyContent: 'center', backgroundColor: colors.bg }}>
            <Spinner center />
          </View>
        )}
        allowsBackForwardNavigationGestures
        allowsInlineMediaPlayback
        pullToRefreshEnabled
        decelerationRate={Platform.OS === 'ios' ? 'normal' : undefined}
        style={{ flex: 1, backgroundColor: colors.bg }}
      />
    </View>
  );
}
