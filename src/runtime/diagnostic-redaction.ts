const SECRET_PARAMETER =
  /(?:key|token|secret|password|authorization|credential|signature)/i;

function redactUrl(raw: string): string {
  try {
    const url = new URL(raw);
    let changed = false;
    if (url.username || url.password) {
      url.username = "REDACTED";
      url.password = "";
      changed = true;
    }
    for (const key of [...url.searchParams.keys()]) {
      if (SECRET_PARAMETER.test(key)) {
        url.searchParams.set(key, "REDACTED");
        changed = true;
      }
    }
    if (url.hash.includes("=")) {
      const fragment = new URLSearchParams(url.hash.slice(1));
      let changedFragment = false;
      for (const key of [...fragment.keys()]) {
        if (SECRET_PARAMETER.test(key)) {
          fragment.set(key, "REDACTED");
          changedFragment = true;
        }
      }
      if (changedFragment) {
        url.hash = fragment.toString();
        changed = true;
      }
    }
    return changed ? url.toString() : raw;
  } catch {
    return "[REDACTED INVALID URL]";
  }
}

/** Best-effort protection for diagnostic prose; never a replacement for secret isolation. */
export function redactDiagnosticText(text: string): string {
  return (
    text
      .replace(
        /-----BEGIN ([A-Z ]*PRIVATE KEY)-----[\s\S]*?-----END \1-----/g,
        "[REDACTED PRIVATE KEY]",
      )
      // Parse complete URLs before token replacement can introduce spaces into them.
      .replace(/https?:\/\/[^\s<>"']+/gi, redactUrl)
      // Cookie values may contain arbitrary names and multiple semicolon-separated secrets.
      // Discard the remainder of that line rather than risk exposing a later cookie.
      .replace(/\b((?:set-cookie|cookie)\s*:)[^\r\n]*/gi, "$1 [REDACTED]")
      .replace(
        /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi,
        "[REDACTED AUTHORIZATION]",
      )
      .replace(
        /\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|glpat-[A-Za-z0-9_-]{16,}|AKIA[A-Z0-9]{16})\b/g,
        "[REDACTED TOKEN]",
      )
      .replace(
        /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
        "[REDACTED JWT]",
      )
      .replace(
        /((?:[A-Z0-9_]*(?:API[_-]?KEY|ACCESS[_-]?TOKEN|REFRESH[_-]?TOKEN|SECRET|PASSWORD|CLIENT[_-]?SECRET)|authorization|cookie|set-cookie)\s*["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;\r\n}]+)/gi,
        "$1[REDACTED]",
      )
  );
}
