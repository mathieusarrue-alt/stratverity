/** Closed UI messages only; backend diagnostics are never display authority. */
export type HealthFailureKey =
  | "health.notEligible"
  | "health.verificationRequired"
  | "health.busy"
  | "health.resultExpired"
  | "health.limitReached"
  | "health.requestRejected"
  | "health.analysisUnavailable";

export function mapHealthFailureKey(status: number | null): HealthFailureKey {
  switch (status) {
    case 401: return "health.verificationRequired";
    case 403: return "health.notEligible";
    case 409: return "health.busy";
    case 410: return "health.resultExpired";
    case 429: return "health.limitReached";
    case 400:
    case 413:
    case 415: return "health.requestRejected";
    default: return "health.analysisUnavailable";
  }
}
