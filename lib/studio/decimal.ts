/** Exact addition for stored decimal strings. Scientific notation can be
 * produced by the formula evaluator even though form inputs are literals. */
export interface Decimal { units: bigint; scale: number }
const zero = BigInt(0);
const ten = BigInt(10);
const powers: bigint[] = [BigInt(1)];
function power(scale: number) {
  for (let n=powers.length;n<=scale;n++) powers.push(powers[n-1] * ten);
  return powers[scale];
}
export const blankAmount = (): Decimal => ({ units: zero, scale: 0 });

export function decimalValue(value: unknown): Decimal | undefined {
  if (typeof value !== "string" || !value || value.length > 500 || !Number.isFinite(Number(value))) return;
  const parts = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d{1,3}))?$/.exec(value);
  if (!parts || (!parts[2] && !parts[3])) return;
  const fraction = parts[3] ?? "";
  const exponent = Number(parts[4] || 0);
  if (exponent > 308 || exponent < -324) return;
  const scale = fraction.length-exponent;
  let units = BigInt(parts[2] + fraction);
  if (parts[1] === "-") units = -units;
  return { units: scale < 0 ? units*power(-scale) : units, scale: Math.max(0,scale) };
}
export function addAmount(sum: Decimal, value: Decimal, count = 1) {
  if (sum.scale < value.scale) {
    sum.units *= power(value.scale - sum.scale);
    sum.scale = value.scale;
  }
  sum.units += value.units * power(sum.scale - value.scale) * BigInt(count);
}
export function compareAmount(a: Decimal, b: Decimal) {
  const scale = Math.max(a.scale,b.scale);
  const diff = a.units * power(scale-a.scale) - b.units * power(scale-b.scale);
  return diff < zero ? -1 : diff > zero ? 1 : 0;
}

export function amountText({units,scale}: Decimal) {
  if (units === zero) return "0";
  const text = String(units < zero ? -units : units).padStart(scale + 1,"0");
  return (units < zero ? "-" : "") + (scale === 0 ? text :
    (text.slice(0,-scale) + "." + text.slice(-scale)).replace(/0+$/,"").replace(/\.$/,""));
}

/** Display only. Divide after adding and round half away from zero. */
export function amountMean(amount: Decimal, count: number, digits = 4) {
  if (!count) return "";
  const n = (amount.units < zero ? -amount.units : amount.units) * power(digits);
  const d = BigInt(count) * power(amount.scale);
  const units = (n + d / BigInt(2)) / d;
  return amountText({ units: amount.units < zero ? -units : units, scale: digits });
}
