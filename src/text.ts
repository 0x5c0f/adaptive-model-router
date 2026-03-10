export function normalizeText(value: unknown): string {
  return String(value ?? "").toLowerCase();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function shouldUseWordBoundary(needle: string): boolean {
  return /^[a-z0-9][a-z0-9 ._-]*$/i.test(needle);
}

export function hasAny(text: string, items: string[]): boolean {
  for (const item of items) {
    const needle = normalizeText(item).trim();
    if (!needle) {
      continue;
    }
    if (shouldUseWordBoundary(needle)) {
      const pattern = new RegExp(`(^|[^\\p{L}\\p{N}_-])${escapeRegExp(needle)}([^\\p{L}\\p{N}_-]|$)`, "iu");
      if (pattern.test(text)) {
        return true;
      }
      continue;
    }
    if (text.includes(needle)) {
      return true;
    }
  }
  return false;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function containsStructuralJoiners(prompt: string): boolean {
  return /(\b(and|then|finally)\b|以及|并且|并给|并说明|最后|同时)/i.test(prompt);
}

export function clipText(value: string, maxChars: number): string {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  return text.length <= maxChars ? text : `${text.slice(0, maxChars).trimEnd()}...`;
}

export function extractRoutingPrompt(value: string): string {
  const text = String(value || "").trim();
  if (!text) {
    return "";
  }
  return text
    .replace(/^sender \(untrusted metadata\):\s*```json[\s\S]*?```\s*/i, "")
    .replace(/^\[[^\]]+\]\s*/i, "")
    .trim();
}

export function sanitizePromptPreview(value: string): string {
  return extractRoutingPrompt(String(value || ""))
    .replace(/\[[^\]]+\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function tokenizePrompt(value: string): string[] {
  const text = sanitizePromptPreview(value).toLowerCase();
  if (!text) {
    return [];
  }
  const tokens = new Set<string>();
  for (const match of text.matchAll(/[\p{Script=Han}]{1,}|[\p{L}\p{N}_-]{2,}/gu)) {
    const part = match[0]?.trim();
    if (!part) continue;
    if (/^[\p{Script=Han}]+$/u.test(part) && part.length > 1) {
      for (let i = 0; i < part.length - 1; i += 1) {
        tokens.add(part.slice(i, i + 2));
      }
      tokens.add(part);
    } else {
      tokens.add(part);
    }
  }
  return [...tokens];
}

export function jaccardSimilarity(left: string[], right: string[]): number {
  if (left.length === 0 || right.length === 0) {
    return 0;
  }
  const a = new Set(left);
  const b = new Set(right);
  let intersection = 0;
  for (const token of a) {
    if (b.has(token)) {
      intersection += 1;
    }
  }
  const union = new Set([...a, ...b]).size;
  return union > 0 ? intersection / union : 0;
}
