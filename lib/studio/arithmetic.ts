import { amountText } from "./decimal.ts";
import { requireThat } from "./validation.ts";

// A finite input has at most 1,000 characters and contains only literals and
// four arithmetic operators. Every operation combines two disjoint subtrees.
// Keep a fraction for the entire expression, including intermediate divisions.
type Fraction = { n: bigint; d: bigint };
const zero = BigInt(0), one = BigInt(1), two = BigInt(2), five = BigInt(5), ten = BigInt(10);
const limit = BigInt(Number.MAX_VALUE);
const invalid = "Invalid calculation or division by zero";
const tooLong = "Calculation result exceeds 500 characters";
const abs = (n: bigint) => n < zero ? -n : n;

function checked(n: bigint, d: bigint): Fraction {
  requireThat(d !== zero && abs(n) <= limit * abs(d), invalid);
  return d < zero ? { n: -n, d: -d } : { n, d };
}

function combine(a: Fraction, op: string, b: Fraction): Fraction {
  switch (op) {
    case "+": return checked(a.n * b.d + b.n * a.d, a.d * b.d);
    case "-": return checked(a.n * b.d - b.n * a.d, a.d * b.d);
    case "*": return checked(a.n * b.n, a.d * b.d);
    default: return checked(a.n * b.d, a.d * b.n);
  }
}

function gcd(a: bigint, b: bigint) {
  while (b !== zero) [a, b] = [b, a % b];
  return a;
}

/** Reduced denominators made of twos and fives terminate. For recurring
 * fractions round once, at the 14th significant fractional digit. Always
 * return a plain decimal the next step can read, never a float exponent. */
function result({ n, d }: Fraction) {
  if (n % d === zero) return String(n / d);
  const magnitude = abs(n);
  let rest = d / gcd(magnitude, d);
  let scale = 0;
  while (rest !== one) {
    if (rest % ten === zero) rest /= ten;
    else if (rest % five === zero) rest /= five;
    else if (rest % two === zero) rest /= two;
    else break;
    scale++;
  }
  const recurring = rest !== one;
  if (recurring) {
    scale = 14;
    let fraction = magnitude % d * ten;
    while (fraction < d) {
      fraction *= ten;
      scale++;
    }
  }
  requireThat(scale <= 500, tooLong);
  const units = (magnitude * ten ** BigInt(scale) + (recurring ? d / two : zero)) / d;
  const text = amountText({ units: n < zero ? -units : units, scale });
  requireThat(text.length <= 500, tooLong);
  return text;
}

export function calculate(input: string): string {
  requireThat(input.length <= 1000, "Calculation is too long");
  const tokens = input.match(/\d+(?:\.\d*)?|\.\d+|[^\s]/gu) ?? [];
  let pos = 0;
  function expression(depth: number, level = 0): Fraction {
    requireThat(depth <= 32, "Calculation is too deeply nested");
    const token = tokens[pos++];
    let value: Fraction;
    if (token === "(") {
      value = expression(depth + 1);
      requireThat(tokens[pos++] === ")", "Missing closing parenthesis");
    } else if (token === "+" || token === "-") {
      value = expression(depth + 1, 3);
      if (token === "-") value = { n: -value.n, d: value.d };
    } else {
      requireThat(token && /\d/.test(token), "Expected a number");
      const [whole, fraction = ""] = token.split(".");
      value = checked(BigInt(whole + fraction), ten ** BigInt(fraction.length));
    }
    while (pos < tokens.length) {
      const op = tokens[pos];
      const rank = op === "+" || op === "-" ? 1 : op === "*" || op === "/" ? 2 : 0;
      if (rank <= level) break;
      pos++;
      value = combine(value, op, expression(depth + 1, rank));
    }
    return value;
  }
  const value = expression(0);
  requireThat(pos === tokens.length, "Use numbers, parentheses and + - * / only");
  return result(value);
}
