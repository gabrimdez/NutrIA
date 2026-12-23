import { describe, expect, it } from 'vitest';

import { confidenceLabel, confidenceToReview } from './confidenceLabel';

describe('confidenceLabel', () => {
  it.each([
    ['high', 'alta'],
    ['medium', 'media'],
    ['low', 'baja'],
    [' Medium ', 'media'],
    ['media', 'media'],
  ])('traduce %j a %j', (raw, label) => {
    expect(confidenceLabel(raw)).toBe(label);
  });

  it('trata como baja lo que la IA escriba fuera de lo esperado', () => {
    expect(confidenceLabel('fairly sure')).toBe('baja');
  });

  it('no muestra nada sin dato o en una entrada manual', () => {
    expect(confidenceLabel(undefined)).toBeNull();
    expect(confidenceLabel('manual')).toBeNull();
  });

  it('solo pide revisar si no es alta', () => {
    expect(confidenceToReview('high')).toBeNull();
    expect(confidenceToReview('medium')).toBe('media');
  });
});
