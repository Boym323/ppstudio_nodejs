export function getSafeErrorLogFields(error: unknown) {
  const candidateName = error instanceof Error ? error.name : "UnknownError";
  const errorType = /^[A-Za-z][A-Za-z0-9_.-]{0,119}$/.test(candidateName)
    ? candidateName
    : "UnknownError";
  const stack = error instanceof Error && error.stack
    ? error.stack
      .split("\n")
      .slice(1)
      .filter((line) => /^\s+at\s/.test(line))
      .join("\n")
      .replace(/(\/(?:rezervace\/(?:sprava|storno)|admin\/pozvanka)\/)[^/?\s)]+/gi, "$1[redacted]")
      .replace(/(\/rezervace\/akce\/[^/?\s)]+\/)[^/?\s)]+/gi, "$1[redacted]")
      .replace(/([?&](?:code|voucher|token|token_auth|email|e-mail|phone|telefon)=)[^&#\s]*/gi, "$1[redacted]")
      .replace(/\bPP-\d{4}-[A-Z2-9]{6}\b/gi, "[voucher-redacted]")
      .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[email-redacted]")
      .slice(0, 4000)
    : undefined;

  return { errorType, ...(stack ? { stack } : {}) };
}
