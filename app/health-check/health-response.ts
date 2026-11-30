/** Validate the existing Health JSON contract; never infer or repair a score. */
export type HealthCheckResponse = {
  score: number;
  verdict: "Excellent" | "Bon" | "Moyen" | "À vérifier" | "Critique";
  warnings: string[];
  details: Record<string, unknown>;
  cta: string;
};

const FIELDS = ["score", "verdict", "warnings", "details", "cta"];
const DETAIL_FIELDS = new Set(["malware", "static_checks", "fails", "warnings", "scope", "has_data_source"]);
const invalid = (): never => { throw new Error("Invalid Health response"); };

function record(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function wellFormed(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) return false;
  }
  return true;
}

/** Scope stays free JSON, not an invented scope schema. No body-memory guarantee. */
function jsonValue(value: unknown, ancestors: Set<object>): boolean {
  if (value === null || typeof value === "boolean") return true;
  if (typeof value === "string") return wellFormed(value);
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || (!Array.isArray(value) && !record(value))) return false;
  if (ancestors.has(value)) return false;
  ancestors.add(value);
  try {
    const keys = Reflect.ownKeys(value);
    if (keys.some(key => typeof key !== "string" || !wellFormed(key))) return false;
    if (Array.isArray(value)) {
      // JSON arrays are dense, with no arbitrary extra properties.
      if (keys.length !== value.length + 1) return false;
      for (let index = 0; index < value.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (!descriptor || !descriptor.enumerable || !("value" in descriptor)
            || !jsonValue(descriptor.value, ancestors)) return false;
      }
    } else {
      for (const key of keys) {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor || !descriptor.enumerable || !("value" in descriptor)
            || !jsonValue(descriptor.value, ancestors)) return false;
      }
    }
    return true;
  } finally {
    ancestors.delete(value);
  }
}

const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function verdict(score: number): HealthCheckResponse["verdict"] {
  if (score >= 90) return "Excellent";
  if (score >= 70) return "Bon";
  if (score >= 50) return "Moyen";
  if (score >= 30) return "À vérifier";
  return "Critique";
}

export function parseHealthCheckResponse(value: unknown): HealthCheckResponse {
  try {
    if (!record(value) || !jsonValue(value, new Set())
        || Object.keys(value).length !== FIELDS.length
        || !FIELDS.every(key => Object.hasOwn(value, key))) return invalid();
    const { score, warnings, details } = value;
    if (typeof score !== "number" || !Number.isInteger(score) || score < 0 || score > 100
        || value.verdict !== verdict(score) || !Array.isArray(warnings) || warnings.length > 5
        || warnings.some(warning => typeof warning !== "string") || typeof value.cta !== "string"
        || !record(details) || Object.keys(details).some(key => !DETAIL_FIELDS.has(key))
        || !Object.hasOwn(details, "malware") || !Object.hasOwn(details, "static_checks")
        || !["CLEAN", "SUSPICIOUS", "MALICIOUS"].includes(details.malware as string)
        || !(details.static_checks === "basic" || count(details.static_checks))) return invalid();
    for (const key of ["fails", "warnings"]) {
      if (Object.hasOwn(details, key) && !count(details[key])) return invalid();
    }
    if ((Object.hasOwn(details, "has_data_source") && typeof details.has_data_source !== "boolean")
        || (Object.hasOwn(details, "scope") && !record(details.scope))) return invalid();
    return value as HealthCheckResponse;
  } catch {
    // Keep malformed payloads (including cyclic/direct non-JSON inputs) diagnostic-free.
    return invalid();
  }
}
