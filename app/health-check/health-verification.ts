/** Explicit email-link transport only. No eligibility grant, body text or retry. */
export type HealthVerificationMode = "initial" | "reverify";

export async function requestHealthEmailVerification(mode: HealthVerificationMode, email: string,
  send: typeof fetch = fetch): Promise<void> {
  try {
    if ((mode !== "initial" && mode !== "reverify") || typeof email !== "string" || !email.trim()) {
      throw new Error("Invalid verification request");
    }
    const options = { method: "POST", credentials: "same-origin", redirect: "error", cache: "no-store",
      headers: { "Content-Type": "application/json" } } as const;
    if (mode === "initial") {
      const session = await send("/api/eligibility/session", { ...options, body: "{}" });
      if (session.status !== 201) throw new Error("Session request refused");
    }
    const response = await send("/api/eligibility/email/request", { ...options, body: JSON.stringify({ email }) });
    if (response.status !== 202) throw new Error("Email request refused");
    // A 202 acknowledges the request only; never consume diagnostic/server text.
  } catch {
    throw new Error("Health verification unavailable");
  }
}
