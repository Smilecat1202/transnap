// Pure, dependency-free text transforms used by the developer text tool.
// Every function works on local strings only — no network, no side effects.
// Functions that can fail throw an Error with a human-readable Chinese message.

export { toTraditional, toSimplified } from "./s2t-map";

/* ----------------------------- JSON ----------------------------- */

function parseJson(input: string): unknown {
  const text = input.trim();
  if (!text) throw new Error("内容为空");
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`JSON 无效：${(error as Error).message}`);
  }
}

/** Pretty-print with the given indentation (spaces). */
export function formatJson(input: string, indent: number): string {
  return JSON.stringify(parseJson(input), null, indent);
}

/** Validate and return the same JSON re-serialized without whitespace. */
export function minifyJson(input: string): string {
  return JSON.stringify(parseJson(input));
}

/* ---------------------------- Base64 ---------------------------- */

/** Encode arbitrary (including non-ASCII) text as Base64. */
export function encodeBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Decode Base64 back to text, correctly handling UTF-8 bytes. */
export function decodeBase64(base64: string): string {
  let binary: string;
  try {
    binary = atob(base64.replace(/\s+/g, ""));
  } catch {
    throw new Error("Base64 无效：含非法字符");
  }
  const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
  try {
    // Fatal mode surfaces invalid UTF-8 instead of silently inserting U+FFFD.
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("解码结果不是有效的 UTF-8 文本");
  }
}

/* ------------------------- URL component ------------------------ */

export function encodeUrl(text: string): string {
  return encodeURIComponent(text);
}

export function decodeUrl(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    throw new Error("URL 编码无效：含非法转义序列");
  }
}

/* --------------------------- Case tools ------------------------- */

const capitalize = (word: string): string =>
  word.charAt(0).toUpperCase() + word.slice(1);

/** Split on whitespace, separators (_-./) and camelCase boundaries. */
function words(input: string): string[] {
  return input
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s_\-./]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
}

export function toUpperCase(text: string): string {
  return text.toUpperCase();
}

export function toLowerCase(text: string): string {
  return text.toLowerCase();
}

/** Capitalize the first letter of each sentence. */
export function toSentenceCase(text: string): string {
  return text
    .toLowerCase()
    .replace(/(^\s*\w|[.!?]\s*\w)/g, (ch) => ch.toUpperCase());
}

/** Capitalize the first letter of every word. */
export function toTitleCase(text: string): string {
  return text.toLowerCase().replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function toCamelCase(text: string): string {
  return words(text)
    .map((w, i) => (i === 0 ? w : capitalize(w)))
    .join("");
}

export function toPascalCase(text: string): string {
  return words(text).map(capitalize).join("");
}

export function toSnakeCase(text: string): string {
  return words(text).join("_");
}

export function toKebabCase(text: string): string {
  return words(text).join("-");
}
