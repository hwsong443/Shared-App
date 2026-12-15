import { describe, expect, it } from 'vitest';
import { draftsEqual, emptyDraft, hasErrors, headFieldsFromVersion, matchesSearch, moveItem, sortHeads, validateDraft, versionFromDraft, type RecipeDraft } from '../../src/domain/recipe';

const lemonOrzo = (): RecipeDraft => ({
  name: '  Lemon   orzo ',
  servings: 2,
  minutes: '15',
  ingredients: [
    { id: 'a', name: 'Orzo', qty: '160', unit: 'g', text: null },
    { id: 'b', name: 'Lemon', qty: '1', unit: 'whole', text: null },
    { id: 'c', name: 'Baby spinach', qty: '80', unit: 'g', text: null },
    { id: 'd', name: 'Feta', qty: '60', unit: 'g', text: null },
    { id: 'e', name: '', qty: '', unit: 'g', text: null },
  ],
  steps: [
    { id: 's1', text: 'Boil the orzo until tender, then drain.' },
    { id: 's2', text: 'Wilt the spinach with the lemon zest.' },
    { id: 's3', text: 'Finish with lemon juice and feta.' },
  ],
});

describe('recipe drafts', () => {
  it('accepts Lemon orzo and ignores the blank trailing row', () => {
    const d = lemonOrzo();
    expect(validateDraft(d)).toEqual({});
    const v = versionFromDraft(d, { versionId: 'v1', recipeId: 'r1', uid: 'u' });
    expect(v.name).toBe('Lemon orzo');
    expect(v.ingredients).toHaveLength(4);
    expect(v.steps).toHaveLength(3);
    const head = headFieldsFromVersion(v);
    expect(head.ingredientCount).toBe(4);
    expect(matchesSearch(head, 'spinach')).toBe(true);
    expect(matchesSearch(head, 'LEMON fet')).toBe(true);
    expect(matchesSearch(head, 'chicken')).toBe(false);
  });
  it('requires meaningful input', () => {
    const e = validateDraft(emptyDraft());
    expect(hasErrors(e)).toBe(true);
    expect(e.name).toBeTruthy();
    expect(e.minutes).toBeTruthy();
    expect(e.ingredients).toBeTruthy();
    expect(e.steps).toBeTruthy();
  });
  it('rejects bad quantities but allows decimals and “to taste”', () => {
    const d = lemonOrzo();
    d.ingredients[0]!.qty = 'lots';
    d.ingredients[1] = { id: 'b', name: 'Salt', qty: null, unit: '', text: 'to taste' };
    d.ingredients[2]!.qty = '0.75';
    const e = validateDraft(d);
    expect(Object.keys(e.rows ?? {})).toEqual(['a']);
  });
  it('rejects zero/fractional servings', () => {
    expect(validateDraft({ ...lemonOrzo(), servings: 0 }).servings).toBeTruthy();
    expect(validateDraft({ ...lemonOrzo(), servings: 1.5 }).servings).toBeTruthy();
  });
  it('never truncates long content silently', () => {
    const d = lemonOrzo();
    d.steps[0]!.text = 'x'.repeat(5000);
    expect(validateDraft(d).stepRows?.s1).toBeTruthy();
  });
  it('sorts alphabetically and reorders accessibly', () => {
    expect(sortHeads([{ id: '2', nameKey: 'tomato soup' }, { id: '1', nameKey: 'burrata toast' }]).map((h) => h.id)).toEqual(['1', '2']);
    expect(moveItem(['a', 'b', 'c'], 2, 1)).toEqual(['a', 'c', 'b']);
    expect(moveItem(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
  });
  it('detects dirty drafts', () => {
    const a = lemonOrzo();
    expect(draftsEqual(a, lemonOrzo())).toBe(true);
    expect(draftsEqual(a, { ...lemonOrzo(), minutes: '16' })).toBe(false);
  });
});
