export const syntheticSecrets = [
  "SYNTHETIC_API_KEY",
  "SYNTHETIC_ACCESS_TOKEN",
  "SYNTHETIC_REFRESH_TOKEN",
  "SYNTHETIC_AUTHORIZATION",
  "SYNTHETIC_PASSWORD",
  "SYNTHETIC_BARE_KEY",
  "SYNTHETIC_BEARER_TOKEN",
];
export const syntheticDiagnostic = {
  reason: "Fixture provider refused the request; safe diagnostic reason",
  apiKey: syntheticSecrets[0],
  nested: [
    { ACCESS_TOKEN: syntheticSecrets[1], refresh_token: syntheticSecrets[2] },
  ],
  headers: { AuThOrIzAtIoN: syntheticSecrets[3] },
  password: syntheticSecrets[4],
  safeCount: 12,
};
const json = JSON.stringify(syntheticDiagnostic);
export const redactionExamples = [
  { name: "quoted nested case variants", text: json },
  {
    name: "JSON embedded in diagnostic prose",
    text: "Provider failed: " + json + " safe retry reason",
  },
  { name: "JSON encoded as a string", text: JSON.stringify(json) },
  {
    name: "nested encoded JSON",
    text: JSON.stringify({
      reason: "safe reason",
      payload: JSON.stringify({
        credentials: syntheticSecrets[0],
        refresh_token: syntheticSecrets[2],
      }),
    }),
  },
  {
    name: "bare quoted and Bearer",
    text:
      'safe diagnostic reason apiKey="' +
      syntheticSecrets[5] +
      '" Bearer ' +
      syntheticSecrets[6],
  },
  {
    name: "invalid JSON",
    text:
      '{"reason":"safe diagnostic reason","apiKey":"' +
      syntheticSecrets[0] +
      '", "nested": { password: "' +
      syntheticSecrets[4] +
      '" } BROKEN',
  },
  {
    name: "unterminated JSON sensitive value",
    text:
      '{"reason":"safe diagnostic reason","apiKey":"' +
      syntheticSecrets[0] +
      " trailing untrusted text",
  },
  {
    name: "raw escaped malformed JSON",
    text: "safe diagnostic reason " + json.replaceAll('"', '\\"'),
  },
  {
    name: "unicode escaped secret key",
    text:
      '{"reason":"safe diagnostic reason","\\u0061piKey":"' +
      syntheticSecrets[0] +
      '"}',
  },
];
export function requestFailure(text: string): string {
  return (
    text +
    '\n[TSUNAMI_REQUEST:{"code":"REQUEST_TIMEOUT","outcome":"unknown","operationId":"approval-op"}]'
  );
}
