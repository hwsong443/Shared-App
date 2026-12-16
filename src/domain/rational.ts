/**
 * Exact, non-negative-or-signed rational arithmetic on BigInt.
 * Used for every quantity calculation so both phones derive identical results.
 * Rounding happens only in presentation (see `toDecimalString`).
 */
export class Rational {
  readonly n: bigint;
  readonly d: bigint;

  private constructor(n: bigint, d: bigint) {
    this.n = n;
    this.d = d;
  }

  static of(n: bigint | number, d: bigint | number = 1n): Rational {
    let nn = BigInt(n);
    let dd = BigInt(d);
    if (dd === 0n) throw new RangeError('Denominator cannot be zero');
    if (dd < 0n) {
      nn = -nn;
      dd = -dd;
    }
    const g = gcd(abs(nn), dd);
    return new Rational(nn / g, dd / g);
  }

  static readonly ZERO = Rational.of(0n);
  static readonly ONE = Rational.of(1n);

  add(o: Rational): Rational {
    return Rational.of(this.n * o.d + o.n * this.d, this.d * o.d);
  }
  sub(o: Rational): Rational {
    return Rational.of(this.n * o.d - o.n * this.d, this.d * o.d);
  }
  mul(o: Rational): Rational {
    return Rational.of(this.n * o.n, this.d * o.d);
  }
  div(o: Rational): Rational {
    if (o.n === 0n) throw new RangeError('Division by zero');
    return Rational.of(this.n * o.d, this.d * o.n);
  }
  cmp(o: Rational): number {
    const l = this.n * o.d;
    const r = o.n * this.d;
    return l < r ? -1 : l > r ? 1 : 0;
  }
  eq(o: Rational): boolean {
    return this.n === o.n && this.d === o.d;
  }
  isZero(): boolean {
    return this.n === 0n;
  }
  isPositive(): boolean {
    return this.n > 0n;
  }
  isNegative(): boolean {
    return this.n < 0n;
  }
  max(o: Rational): Rational {
    return this.cmp(o) >= 0 ? this : o;
  }
  min(o: Rational): Rational {
    return this.cmp(o) <= 0 ? this : o;
  }

  /** Canonical storage form: "n" or "n/d". */
  toCanonical(): string {
    return this.d === 1n ? this.n.toString() : `${this.n}/${this.d}`;
  }

  /** Decimal for display, rounded half-up to `dp` places, trailing zeros removed. */
  toDecimalString(dp = 2): string {
    const neg = this.n < 0n;
    const n = abs(this.n);
    const scale = 10n ** BigInt(dp);
    let scaled = (n * scale * 2n + this.d) / (this.d * 2n); // round half up
    const intPart = scaled / scale;
    scaled = scaled % scale;
    let frac = scaled.toString().padStart(dp, '0').replace(/0+$/, '');
    if (dp === 0) frac = '';
    const body = frac ? `${intPart}.${frac}` : intPart.toString();
    return neg && body !== '0' ? `-${body}` : body;
  }

  toNumber(): number {
    return Number(this.n) / Number(this.d);
  }
}

function abs(x: bigint): bigint {
  return x < 0n ? -x : x;
}

function gcd(a: bigint, b: bigint): bigint {
  while (b !== 0n) {
    [a, b] = [b, a % b];
  }
  return a === 0n ? 1n : a;
}

const MAX_DIGITS = 12;

/**
 * Parses a user-entered quantity: "160", "0.5", ".5", "1/2", "1 1/2", "1,5" (comma decimal).
 * Returns null for anything that is not a plain non-negative number.
 */
export function parseQuantity(input: string): Rational | null {
  const s = input.trim().replace(/\s+/g, ' ');
  if (!s) return null;
  const mixed = /^(\d{1,6}) (\d{1,6})\/(\d{1,6})$/.exec(s);
  if (mixed) {
    const whole = BigInt(mixed[1]!);
    const den = BigInt(mixed[3]!);
    if (den === 0n) return null;
    return Rational.of(whole * den + BigInt(mixed[2]!), den);
  }
  const frac = /^(\d{1,6})\/(\d{1,6})$/.exec(s);
  if (frac) {
    const den = BigInt(frac[2]!);
    if (den === 0n) return null;
    return Rational.of(BigInt(frac[1]!), den);
  }
  const dec = /^(\d*)(?:[.,](\d+))?$/.exec(s);
  if (dec && (dec[1] || dec[2])) {
    const intDigits = dec[1] ?? '';
    const fracDigits = dec[2] ?? '';
    if (intDigits.length + fracDigits.length > MAX_DIGITS) return null;
    const scale = 10n ** BigInt(fracDigits.length);
    return Rational.of(BigInt(intDigits || '0') * scale + BigInt(fracDigits || '0'), scale);
  }
  return null;
}

/** Parses the canonical storage form written by `toCanonical` (allows a leading minus). */
export function parseCanonical(input: string | null | undefined): Rational | null {
  if (input == null) return null;
  const m = /^(-?\d{1,30})(?:\/(\d{1,30}))?$/.exec(input);
  if (!m) return null;
  const d = m[2] ? BigInt(m[2]) : 1n;
  if (d === 0n) return null;
  return Rational.of(BigInt(m[1]!), d);
}
