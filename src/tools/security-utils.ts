// Local security helpers. Password generation uses the platform CSPRNG
// (crypto.getRandomValues) with rejection sampling, so output is unbiased and
// never derived from Math.random. Everything runs offline.

export const LOWERCASE = "abcdefghijklmnopqrstuvwxyz";
export const UPPERCASE = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
export const DIGITS = "0123456789";
export const SYMBOLS = "!@#$%^&*()-_=+[]{};:,.?";
// Glyphs that are easy to confuse when reading a password aloud or by eye.
const AMBIGUOUS = new Set("lI1O0o|`'\"");

export interface PasswordOptions {
  length: number;
  lower: boolean;
  upper: boolean;
  digits: boolean;
  symbols: boolean;
  excludeAmbiguous: boolean;
}

/** Uniform integer in [0, max) via rejection sampling (no modulo bias). */
function randomInt(max: number): number {
  const buffer = new Uint8Array(1);
  const limit = 256 - (256 % max);
  let value: number;
  do {
    crypto.getRandomValues(buffer);
    value = buffer[0];
  } while (value >= limit);
  return value % max;
}

function shuffle(chars: string[]): string[] {
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars;
}

/** Build the active character groups, honouring the ambiguous-glyph filter. */
function activeGroups(options: PasswordOptions): string[] {
  const filter = (set: string) =>
    options.excludeAmbiguous
      ? [...set].filter((ch) => !AMBIGUOUS.has(ch)).join("")
      : set;
  const groups: string[] = [];
  if (options.lower) groups.push(filter(LOWERCASE));
  if (options.upper) groups.push(filter(UPPERCASE));
  if (options.digits) groups.push(filter(DIGITS));
  if (options.symbols) groups.push(filter(SYMBOLS));
  return groups.filter((g) => g.length > 0);
}

/** Generate one password. Throws if no character group is enabled. */
export function generatePassword(options: PasswordOptions): string {
  const length = Math.round(options.length);
  if (length < 4 || length > 128) throw new Error("长度需在 4–128 之间");
  const groups = activeGroups(options);
  if (groups.length === 0) throw new Error("至少选择一种字符");

  const pool = groups.join("");
  const chars: string[] = [];

  // Guarantee one character from every enabled group first.
  for (const group of groups) chars.push(group[randomInt(group.length)]);
  while (chars.length < length) chars.push(pool[randomInt(pool.length)]);

  return shuffle(chars).slice(0, length).join("");
}

export type StrengthLevel = "weak" | "fair" | "strong" | "very-strong";

export interface Strength {
  level: StrengthLevel;
  label: string;
  /** Shannon entropy in bits: length * log2(pool size). */
  entropy: number;
}

/** Estimate strength from the effective pool size and length. */
export function estimateStrength(options: PasswordOptions): Strength {
  const poolSize = activeGroups(options).join("").length;
  const entropy = Math.round(options.length * Math.log2(poolSize) * 10) / 10;
  let level: StrengthLevel;
  if (entropy < 40) level = "weak";
  else if (entropy < 60) level = "fair";
  else if (entropy < 80) level = "strong";
  else level = "very-strong";
  const label = {
    weak: "弱",
    fair: "中等",
    strong: "强",
    "very-strong": "很强",
  }[level];
  return { level, label, entropy };
}
