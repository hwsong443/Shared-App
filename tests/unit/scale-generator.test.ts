import { describe, expect, it } from 'vitest';
import { dateKeys, generate } from '../../scripts/scale/generate.mjs';

describe('ten-year workload generator', () => {
  it('matches the agreed volumes', () => {
    const g = generate('u');
    expect(dateKeys()).toHaveLength(3653);
    expect(g.versions).toHaveLength(3653);
    expect(g.meals).toHaveLength(7306);
    expect(g.items).toHaveLength(73060);
    expect(dateKeys().at(-1)).toBe('2026-12-15');
  });
});
