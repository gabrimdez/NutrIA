import type { PhotoAnalysis } from '../types';
import { api, ApiError, ConnectionError } from './api';

/** La IA de visión más un arranque en frío del servidor pasan de los 35 s por defecto. */
const PHOTO_API_TIMEOUT_MS = 60_000;

/** Segundo intento solo si puede cambiar el resultado: corte de red, fallo del servidor o respuesta de la IA no válida. */
function isWorthRetrying(error: unknown): boolean {
  if (error instanceof ConnectionError) return error.kind === 'offline';
  if (error instanceof ApiError) return error.status === 422 || error.status >= 500;
  return false;
}

export async function analyzeMealPhoto(imageBase64: string, mimeType: string): Promise<PhotoAnalysis> {
  const send = () =>
    api.post<PhotoAnalysis>(
      '/api/v1/foods/analyze-photo',
      { image_base64: imageBase64, mime_type: mimeType },
      { timeoutMs: PHOTO_API_TIMEOUT_MS },
    );
  try {
    return await send();
  } catch (error) {
    if (!isWorthRetrying(error)) throw error;
    return send();
  }
}
