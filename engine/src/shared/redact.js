// @ts-check

/**
 * High-confidence leak token pattern sources for strict secret scanning.
 */
export const LEAK_PATTERNS = {
  githubToken: /\b(ghp_[a-zA-Z0-9]{36,}|github_pat_[a-zA-Z0-9_]{22,}|gho_[a-zA-Z0-9]{36,}|ghs_[a-zA-Z0-9]{36,}|ghr_[a-zA-Z0-9]{36,})\b/g,
  sonarToken: /\b(squ_[a-fA-F0-9]{40}|sqp_[a-fA-F0-9]{40}|sqa_[a-fA-F0-9]{40})\b/gi,
  googleKey: /\bAIza[0-9A-Za-z\-_]{35,}(?![0-9A-Za-z\-_])/g,
  discordWebhook: /https:\/\/(?:discord|discordapp)\.com\/api\/webhooks\/\d+\/[a-zA-Z0-9_\-]+/g
};

/**
 * All pattern sources used for runtime redaction.
 */
export const TOKEN_PATTERNS = {
  ...LEAK_PATTERNS,
  bearerToken: /\bbearer\s+[a-zA-Z0-9\-._~+/=]{16,}/gi
};

const SCHEME_CHAR = /[a-zA-Z0-9+.-]/;
const SCHEME_START = /[a-zA-Z]/;
/** Ends the user part: `:` starts the password, the rest cannot be in a URL credential. */
const USER_STOP = /[:\s@/"']/;
/** Ends the password: `@` closes it, the rest cannot be in a URL credential. */
const PASSWORD_STOP = /[@\s"']/;

/**
 * Masks scheme://user:pass@host credentials in one linear scan (a single regex backtracks badly).
 * The user part may be empty (redis://:pass@host) but never holds `/`, quotes or whitespace;
 * the password never holds quotes or whitespace. This keeps a match inside one JSON string.
 * @param {string} text
 * @returns {string}
 */
function redactUrlCredentials(text) {
  let out = "";
  let copied = 0;
  let from = 0;
  // The password scan from one start ends where every later start in it would end.
  let scannedFrom = -1;
  let scannedStop = -1;
  for (;;) {
    const sep = text.indexOf("://", from);
    if (sep < 0) break;
    from = sep + 1;
    let start = sep;
    while (start > 0 && SCHEME_CHAR.test(text[start - 1])) start--;
    while (start < sep && !SCHEME_START.test(text[start])) start++;
    if (start === sep) continue;
    let colon = sep + 3;
    while (colon < text.length && !USER_STOP.test(text[colon])) colon++;
    if (text[colon] !== ":") continue;
    let stop;
    if (scannedFrom >= 0 && colon + 1 >= scannedFrom && colon + 1 <= scannedStop) {
      stop = scannedStop;
    } else {
      stop = colon + 1;
      while (stop < text.length && !PASSWORD_STOP.test(text[stop])) stop++;
      scannedFrom = colon + 1;
      scannedStop = stop;
    }
    if (text[stop] !== "@" || stop === colon + 1) continue;
    out += `${text.slice(copied, sep + 3)}[REDACTED]:[REDACTED]@`;
    copied = stop + 1;
    from = copied;
  }
  return copied === 0 ? text : out + text.slice(copied);
}

/**
 * Checks text for leak secret matches against high-confidence leak patterns and returns the name of the first matching pattern or null.
 * @param {string} text
 * @returns {string | null}
 */
export function matchLeakPattern(text) {
  if (typeof text !== "string") return null;
  for (const [name, regex] of Object.entries(LEAK_PATTERNS)) {
    const r = new RegExp(regex.source, regex.flags);
    if (r.test(text)) {
      return name;
    }
  }
  return null;
}

/**
 * Redacts sensitive tokens, credentials, and known secrets from text.
 * @param {string} text
 * @param {string[]} [secrets=[]]
 * @returns {string}
 */
export function redact(text, secrets = []) {
  if (typeof text !== "string") {
    text = String(text);
  }

  let result = text;

  // 1. Sort secrets by descending length to prevent partial prefix issues
  const sortedSecrets = [...secrets]
    .filter((s) => typeof s === "string" && s.length > 0)
    .sort((a, b) => b.length - a.length);

  for (const secret of sortedSecrets) {
    if (secret.length >= 3) {
      result = result.replaceAll(secret, "[REDACTED]");
    }
  }

  // 2. GitHub tokens
  result = result.replace(new RegExp(TOKEN_PATTERNS.githubToken.source, TOKEN_PATTERNS.githubToken.flags), "[REDACTED]");

  // 3. SonarQube tokens
  result = result.replace(new RegExp(TOKEN_PATTERNS.sonarToken.source, TOKEN_PATTERNS.sonarToken.flags), "[REDACTED]");

  // 4. Google API keys
  result = result.replace(new RegExp(TOKEN_PATTERNS.googleKey.source, TOKEN_PATTERNS.googleKey.flags), "[REDACTED]");

  // 5. Bearer tokens
  result = result.replace(new RegExp(TOKEN_PATTERNS.bearerToken.source, TOKEN_PATTERNS.bearerToken.flags), "Bearer [REDACTED]");

  // 6. Discord webhook URLs
  result = result.replace(new RegExp(TOKEN_PATTERNS.discordWebhook.source, TOKEN_PATTERNS.discordWebhook.flags), "https://discord.com/api/webhooks/[REDACTED]");

  // 7. scheme://user:pass@host credentials
  result = redactUrlCredentials(result);

  return result;
}
