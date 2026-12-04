import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Librerías en archivos propios: cambian poco, así que el celular las descarga una vez y las reutiliza entre
 * versiones (cada deploy solo trae el código de Sentryx que cambió).
 */
const VENDOR_CHUNKS = [
  ['react', /node_modules\/(react|react-dom|scheduler|react-router|react-router-dom)\//],
  ['query', /node_modules\/@tanstack\//],
  // Tiempo real: se carga después de pintar la pantalla (ver context/SocketContext.tsx).
  ['realtime', /node_modules\/(socket\.io-client|socket\.io-parser|engine\.io-client|engine\.io-parser|@socket\.io)\//],
];

const origin = (url) => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

/** Abre la conexión con la API mientras se descarga la app: el primer pedido sale antes (se nota en redes móviles). */
const preconnect = (env) => ({
  name: 'sentryx-preconnect',
  transformIndexHtml() {
    const origins = [...new Set([env.VITE_API_URL, env.VITE_REALTIME_URL].map(origin).filter(Boolean))];
    return origins.map((href) => ({ tag: 'link', attrs: { rel: 'preconnect', href, crossorigin: '' }, injectTo: 'head' }));
  },
});

export default defineConfig(({ mode }) => {
  // Lee los .env de esta carpeta y las variables VITE_ del entorno (en Netlify vienen por ahí).
  const env = loadEnv(mode, fileURLToPath(new URL('.', import.meta.url)), 'VITE_');
  return {
    plugins: [react(), preconnect(env)],
    build: {
      target: 'es2020',
      rollupOptions: {
        output: {
          manualChunks(id) {
            const path = id.split('\\').join('/');
            if (!path.includes('/node_modules/')) return undefined;
            return VENDOR_CHUNKS.find(([, test]) => test.test(path))?.[0];
          },
        },
      },
    },
  };
});
