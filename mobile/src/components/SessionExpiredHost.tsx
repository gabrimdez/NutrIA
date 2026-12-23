import { useEffect } from 'react';
import { router } from 'expo-router';
import { queryClient } from '../lib/queryClient';
import { useAuthStore } from '../store/authStore';

/** Cuando el servidor da la sesión por terminada, quita los datos guardados de la pantalla y lleva a entrar de nuevo. */
export function SessionExpiredHost() {
  const sessionExpired = useAuthStore((s) => s.sessionExpired);

  useEffect(() => {
    if (!sessionExpired) return;
    queryClient.clear();
    if (router.canDismiss()) router.dismissAll();
    router.replace('/auth/login');
  }, [sessionExpired]);

  return null;
}
