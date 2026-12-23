export type ConfidenceLevel = 'high' | 'medium' | 'low';

const LABEL: Record<ConfidenceLevel, string> = {
  high: 'alta',
  medium: 'media',
  low: 'baja',
};

const LEVEL_BY_TEXT: Record<string, ConfidenceLevel> = {
  high: 'high',
  alta: 'high',
  medium: 'medium',
  media: 'medium',
  low: 'low',
  baja: 'low',
};

/**
 * Confianza que devuelve la IA, en castellano. La escribe un modelo y llega como texto libre:
 * lo que no se reconoce cuenta como baja, para que se revise. `null` si no hay dato o es manual.
 */
export function confidenceLabel(raw: string | null | undefined): string | null {
  const text = raw?.trim().toLowerCase();
  if (!text || text === 'manual') return null;
  return LABEL[LEVEL_BY_TEXT[text] ?? 'low'];
}

/** Etiqueta solo cuando conviene revisar (todo menos la confianza alta). */
export function confidenceToReview(raw: string | null | undefined): string | null {
  const label = confidenceLabel(raw);
  return label === LABEL.high ? null : label;
}
