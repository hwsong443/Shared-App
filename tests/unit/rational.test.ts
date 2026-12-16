import { describe, expect, it } from 'vitest';
import { Rational, parseCanonical, parseQuantity } from '../../src/domain/rational';
import { formatAmount, formatRecipeAmount } from '../../src/domain/units';

describe('exact quantities', () => {
  it('parses decimals, fractions and mixed numbers', () => {
    expect(parseQuantity('160')!.toCanonical()).toBe('160');
    expect(parseQuantity('0.5')!.toCanonical()).toBe('1/2');
    expect(parseQuantity('.25')!.toCanonical()).toBe('1/4');
    expect(parseQuantity('1,5')!.toCanonical()).toBe('3/2');
    expect(parseQuantity('1/3')!.toCanonical()).toBe('1/3');
    expect(parseQuantity('1 1/2')!.toCanonical()).toBe('3/2');
    expect(parseQuantity('to taste')).toBeNull();
    expect(parseQuantity('-1')).toBeNull();
    expect(parseQuantity('1/0')).toBeNull();
    expect(parseQuantity('')).toBeNull();
  });
  it('is exact: 0.1 + 0.2 = 0.3', () => {
    expect(parseQuantity('0.1')!.add(parseQuantity('0.2')!).eq(parseQuantity('0.3')!)).toBe(true);
  });
  it('round-trips the canonical form', () => {
    expect(parseCanonical('-40')!.toCanonical()).toBe('-40');
    expect(parseCanonical('100/3')!.toDecimalString(2)).toBe('33.33');
    expect(parseCanonical('abc')).toBeNull();
  });
  it('rounds only for presentation', () => {
    expect(Rational.of(2, 3).toDecimalString(2)).toBe('0.67');
    expect(Rational.of(5, 2).toDecimalString(0)).toBe('3');
  });
  it('formats recipe and shopping amounts', () => {
    expect(formatRecipeAmount(parseQuantity('1'), 'whole', null)).toBe('1 whole');
    expect(formatRecipeAmount(parseQuantity('2'), 'slice', null)).toBe('2 slices');
    expect(formatRecipeAmount(parseQuantity('1/2'), 'bunch', null)).toBe('½ bunch');
    expect(formatRecipeAmount(null, '', 'to taste')).toBe('to taste');
    expect(formatAmount(Rational.of(1), 'u:whole', { hideWhole: true })).toBe('1');
    expect(formatAmount(Rational.of(1), 'u:ball')).toBe('1 ball');
  });
});
