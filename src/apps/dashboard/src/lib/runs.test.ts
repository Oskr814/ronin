// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { runSlice, runTitle } from './runs.js';

describe("a run's title (#1208)", () => {
  it('says which part it implements, once, and which one any other run is about', () => {
    // Arrange
    const runs = [
      { taskType: 'implement-slice', sliceIndex: 1 },
      { taskType: 'fix-e2e', sliceIndex: 1 },
      { taskType: 'implement-slice' },
      { taskType: 'spike' },
    ];

    // Act
    const titles = runs.map((run) => runTitle(run) + runSlice(run));

    // Assert
    expect(titles).toEqual(['Implementar la parte 2', 'Arreglar e2e, parte 2', 'Implementar una parte', 'Spike']);
  });
});

describe('the runs on a part before it is published (#1220)', () => {
  it('say what they do before publishing it, and which part; on a pull request, as always', () => {
    // Arrange
    const runs = [
      { taskType: 'review-pr', sliceIndex: 1 },
      { taskType: 'fix-findings', sliceIndex: 1 },
      { taskType: 'pr-question', sliceIndex: 1 },
      { taskType: 'review-pr', sliceIndex: 1, prNumber: 52 },
    ];

    // Act
    const titles = runs.map((run) => runTitle(run) + runSlice(run));

    // Assert
    expect(titles).toEqual([
      'Revisar antes de publicar, parte 2',
      'Corregir antes de publicar, parte 2',
      'Analizar antes de publicar, parte 2',
      'Review, parte 2',
    ]);
  });
});
