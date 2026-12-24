/**
 * Text that looks like a credential. Mirabase redacts credentials in texts and conversations it is asked to
 * (`redact_secrets`), but a memory or a file is stored as written, so such items are held back unless the user says
 * otherwise.
 *
 * The rules name what they look for, so a report can say why something was held back without repeating any of it.
 */
const RULES: readonly (readonly [rule: string, pattern: RegExp])[] = [
  ["private_key", /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----(?:[\s\S]*?-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----)?/gu],
  ["api_key", /\bsk-[A-Za-z0-9_-]{20,}/gu],
  ["api_key", /\b(?:sk|rk|whsec)_(?:live_|test_)?[A-Za-z0-9]{16,}/gu],
  ["api_key", /\bA[KS]IA[0-9A-Z]{16}\b/gu],
  ["api_key", /\bAIza[A-Za-z0-9_-]{35}/gu],
  ["api_key", /\bxai-[A-Za-z0-9]{20,}/gu],
  ["access_token", /\bya29\.[A-Za-z0-9_-]{20,}/gu],
  // Telegram: the bot's number and its token.
  ["access_token", /\b\d{8,10}:[A-Za-z0-9_-]{35}/gu],
  ["access_token", /\bgh[pousr]_[A-Za-z0-9]{30,}/gu],
  ["access_token", /\b(?:github_pat_|glpat-|npm_|hf_|pypi-)[A-Za-z0-9_-]{16,}/gu],
  ["access_token", /\bxox[abeprs]-[A-Za-z0-9-]{10,}/gu],
  ["access_token", /\beyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/gu],
  ["access_token", /\bBearer\s+[A-Za-z0-9._-]{20,}/gu],
  // A value with a digit, wherever it stands: "password is pa55word". A value of letters only counts when its line or
  // clause ends there ("password: swordfish (staging)"), so that prose ("The password: reset page") is not one.
  // The word may end a longer name (`DB_PASSWORD`, `client_secret`), but not `max_token`.
  ["password", /(?:password|passwd|passphrase|secret|(?:api|access)[_ -]?key|(?<![a-z0-9]|max[_ -])token)[*_`"']*\s*(?:is|[是为:：=])[*_\s`"']*(?=\S*\d)\S{4,}/giu],
  // The value may stand alone on the next line, or be the first of a list.
  ["password", /(?:password|passwd|passphrase|secret|(?:api|access)[_ -]?key|(?<![a-z0-9]|max[_ -])token)[*_`"']*\s*[:：=](?:[*_ \t`"']*|[*_ \t]*\n\s*(?:[-*+] +)?[*_`"']*)[^\s,;(，；。（]{4,}[ \t]*(?=$|[,;(，；。（])/gimu],
  // "pwd: /home" is a folder, "Tests pass: 14" a count.
  ["password", /(?<![a-z0-9])(?:pwd|pass)[*_`"']*\s*[:：=][*_ \t`"']*(?![/~.$])(?=\S*\d)(?=\S*[a-z])\S{6,}/giu],
  ["password", /(?:password|passphrase|api[_ -]?key|token) (?:for|of|to|on) [^\n.:;]{1,40}? is [`"'*]*(?=\S*\d)(?=\S*[a-z])\S{6,}/giu],
  ["pin", /(?<![a-z0-9])PIN\s*(?:is|[是为:：=])\s*\d{4,8}\b/giu],
  ["environment_variable", /\b[A-Z0-9]+(?:_[A-Z0-9]+)*_(?:TOKEN|KEY|SECRET|PASSWORD|PASSWD|PWD|PASS)\s*=\s*\S{8,}/gu],
  ["address_with_password", /\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s:/@]+:[^\s@/]{4,}@/giu],
  ["password", /(?:密码|口令|密钥|令牌|验证码)[*_`"'“「]*\s*(?:是|为|[:：=])[*_\s`"'“「]*[A-Za-z0-9]\S{3,}/gu],
  ["password", /(?:密码|口令)[ \t]+(?=[!-~]*\d)(?=[!-~]*[a-z])[!-~]{6,}/giu],
  ["login", /(?:登录|登陆|账号|帐号|用户名)[^\n]{0,60}?\s\/\s+(?=[!-~]*\d)(?=[!-~]*[a-z])[!-~]{6,}/giu],
  ["login", /\bcurl\b[^\n]{0,200}?\s(?:-u|--user)\s+["']?[^\s:"']+:[^\s"'$]{4,}/gu],
  ["recovery_code", /\brecovery codes?\b[^\n]{0,80}?\b(?=[A-Z-]*\d)[A-Z0-9]{4}(?:-[A-Z0-9]{4})+/giu],
  ["login", /\blog[ -]?in\s*[:：]\s*\S+\s*\/\s*\S{6,}/giu],
  // "log in to the box with root / winter-77-example": a name, a slash, and a value of letters, digits and signs.
  ["login", /\blog[ -]?in\b[^\n]{0,60}?\s\/\s+(?!\S*(?:\/|\.[a-z]{2,4}\b))(?=\S*\d)(?=\S*\p{L})(?=\S*[^\s\p{L}\p{N}.,;/])\S{8,}/giu],
];

export interface CredentialPlace {
  /** The line it starts on, from 1. */
  readonly line: number;
  /** The line it ends on: a private key runs over several. */
  readonly lastLine: number;
  /** What kind of credential it looks like, never any of its text. */
  readonly rule: string;
}

/** Where a text looks like it holds a credential, in line order. */
export function findCredentials(value: string): CredentialPlace[] {
  const lineAt = lineCounter(value);
  const found = new Map<string, CredentialPlace>();
  for (const [rule, pattern] of RULES) {
    for (const match of value.matchAll(pattern)) {
      const line = lineAt(match.index);
      const lastLine = lineAt(match.index + match[0].trimEnd().length - 1);
      const key = `${String(line)}:${rule}`;
      const before = found.get(key);
      if (before === undefined || before.lastLine < lastLine) found.set(key, { line, lastLine, rule });
    }
  }
  return [...found.values()].sort((a, b) => a.line - b.line);
}

export function looksLikeCredential(value: string): boolean {
  return RULES.some(([, pattern]) => value.search(pattern) !== -1);
}

/** Turns a position in the text into its line number, from 1. */
function lineCounter(value: string): (index: number) => number {
  const starts = [0];
  for (let index = value.indexOf("\n"); index !== -1; index = value.indexOf("\n", index + 1)) starts.push(index + 1);
  return (index) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if ((starts[middle] as number) <= index) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  };
}
