import { createContext, useContext, useEffect, useState, ReactNode } from 'react';
import type { Socket } from 'socket.io-client';
import { useQueryClient } from '@tanstack/react-query';
import { API_URL, verifySession } from '../lib/api';
import { useAuth } from './AuthContext';

/** Servidor de tiempo real (en producción es un servicio aparte de la API). */
const REALTIME_URL: string = import.meta.env.VITE_REALTIME_URL || API_URL;

const SocketContext = createContext<Socket | null>(null);

/**
 * Un único socket por sesión. Reconecta solo (cambio de wifi a datos, celular bloqueado) y,
 * al reconectar, refresca chats, contadores y notificaciones para no perder nada de lo que llegó mientras tanto.
 * La librería de tiempo real se descarga aparte, después de pintar la pantalla: no demora la apertura de la app.
 */
export const SocketProvider = ({ children }: { children: ReactNode }) => {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [socket, setSocket] = useState<Socket | null>(null);

  useEffect(() => {
    const token = user?.token;
    if (!token) return;
    let s: Socket | null = null;
    let cancelled = false;
    // Al volver a la app (desbloquear el celular) se verifica que todo esté al día.
    const onVisible = () => {
      if (document.visibilityState === 'visible' && s && !s.connected) s.connect();
    };
    document.addEventListener('visibilitychange', onVisible);
    import('socket.io-client')
      .then(({ io }) => {
        if (cancelled) return;
        const created = io(REALTIME_URL, { auth: { token }, transports: ['websocket', 'polling'], reconnectionDelayMax: 10_000 });
        s = created;
        let wasConnected = false;
        created.on('connect', () => {
          // Si el servidor no pudo recuperar la sesión, puede haber eventos perdidos: se resincroniza.
          if (wasConnected && !created.recovered) {
            ['threads', 'thread', 'badge', 'notifications', 'announcements', 'dashboard'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
          }
          wasConnected = true;
        });
        // Cerraron sesiones o cambió la contraseña: se verifica al instante (si esta quedó cerrada, va al login).
        // La espera deja que el dispositivo que cambió la contraseña guarde antes su token nuevo.
        created.on('session:check', () => setTimeout(() => verifySession(true), 1500));
        // El servidor rechazó el token al reconectar (sesión cerrada o vencida).
        created.on('connect_error', () => verifySession());
        setSocket(created);
      })
      // Sin la librería (corte de red al descargarla) la app sigue andando: los contadores se actualizan por consulta.
      .catch(() => {});
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      s?.disconnect();
      setSocket(null);
    };
  }, [user?.token, qc]);

  return <SocketContext.Provider value={socket}>{children}</SocketContext.Provider>;
};

export const useSocket = () => useContext(SocketContext);

/** Suscribe un handler a un evento del socket compartido. */
export const useSocketEvent = <T,>(event: string, handler: (payload: T) => void) => {
  const socket = useSocket();
  useEffect(() => {
    if (!socket) return;
    socket.on(event, handler);
    return () => {
      socket.off(event, handler);
    };
  }, [socket, event, handler]);
};
