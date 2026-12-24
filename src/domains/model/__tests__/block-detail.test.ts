import { describe, expect, it } from 'vitest';
import { blockDetail } from '../block-detail.js';

const at = '2026-12-20T10:00:00Z';

describe('blockDetail (#1189)', () => {
  it('keeps the reason alone when the block is not a run that stopped', () => {
    const detail = blockDetail({ reason: 'El checklist está vacío', url: 'https://x/issues/1', at });

    expect(detail).toBe('El checklist está vacío');
  });

  it('says the slice, what the run reported and its questions, for the chat', () => {
    const record = {
      reason: 'ronin necesita información para seguir con este issue',
      url: 'https://x/issues/1',
      excerpt: 'Falta el permiso del bucket.',
      waitingFor: 'answer' as const,
      questions: [{ text: '¿Dónde se guarda el CSV?', options: ['En el bucket', 'Se descarga'] }],
      slice: { index: 1, title: 'Exportar a CSV' },
      at,
    };

    const detail = blockDetail(record);

    expect(detail).toBe(
      'ronin necesita información para seguir con este issue, en la parte 2 (Exportar a CSV). Falta el permiso del bucket.\nPreguntas:\n1. ¿Dónde se guarda el CSV? (En el bucket · Se descarga)',
    );
  });

  it('says which checks fail, with their link, and what was tried', () => {
    const record = {
      reason: 'La misma falla se repite',
      url: 'https://x/issues/1',
      excerpt: 'ronin intentó arreglarlo 2 veces.',
      checks: [{ name: 'test', url: 'https://ci.example.com/jobs/1' }, { name: 'lint' }],
      at,
    };

    const detail = blockDetail(record);

    expect(detail).toBe('La misma falla se repite.\nFallan: test (https://ci.example.com/jobs/1), lint.\nronin intentó arreglarlo 2 veces.');
  });
});
