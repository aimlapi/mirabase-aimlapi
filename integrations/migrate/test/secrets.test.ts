import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { findCredentials, looksLikeCredential } from "../src/secrets.js";

const labelled = (name: string) =>
  readFileSync(new URL(`agents-labelled/${name}`, import.meta.url), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, string>);

/** Every value is invented. Put together from parts, so that no scanner takes this file for a leak. */
const run = (length: number, alphabet = "a8Kq3ZtR7mWx2LpV9cYb4NdS6fGh1JeU5") => Array.from({ length }, (_, index) => alphabet[(index * 7) % alphabet.length]).join("");
const CREDENTIALS: readonly string[] = [
  `OpenAI: ${"sk"}-proj-${run(40)}`,
  `the old key was ${"sk"}-ant-api03-${run(48)}`,
  `Stripe test key ${"sk"}_test_${run(24)}`,
  `Stripe restricted ${"rk"}_live_${run(24)}`,
  `webhook secret ${"whsec"}_${run(32)}`,
  `AWS ${"AKIA"}IOSFODNN7EXAMPL2`,
  `temporary AWS ${"ASIA"}Y34FZKBOKMUTVV7A`,
  `maps: ${"AIza"}${run(35)}`,
  `${"ghp"}_${run(36)} is for the release job`,
  `${"gho"}_${run(36)}`,
  `CI uses ${"github_pat"}_${run(22)}_${run(40)}`,
  `GitLab ${"glpat"}-${run(20)}`,
  `publish with ${"npm"}_${run(36)}`,
  `Hugging Face ${"hf"}_${run(34)}`,
  `${"pypi"}-${run(60)}`,
  `Slack bot ${"xoxb"}-123456789012-${run(24)}`,
  `Slack user ${"xoxp"}-123456789012-${run(24)}`,
  `${"eyJ"}hbGciOiJIUzI1NiJ9.${"eyJ"}zdWIiOiIxMjM0In0.${run(43)}`,
  `curl -H "Authorization: Bearer ${run(40)}"`,
  "The staging password is maple-tree-42",
  "Password: correct-horse-7",
  "**Password:** `Tr0ub4dor`",
  "wifi password = blueheron2020",
  "password: swordfish",
  "Password: swordfish (staging)",
  "user: demo, password: swordfish, port 5432",
  "Passphrase: four-random-words",
  "secret: 9f8e7d6c5b4a",
  `api key: ${run(24)}`,
  `api_key=${run(24)}`,
  `"token": "${run(24)}"`,
  "passwd: admin1234",
  `DATABASE_PASSWORD=${run(12)}`,
  `export DEPLOY_TOKEN=${run(20)}`,
  "SESSION_SECRET = change-me-please",
  `S3_SECRET_KEY=${run(32)}`,
  "postgres://app:hunter22@db.internal:5432/app",
  "redis://default:pw-12345@cache:6379",
  "mongodb+srv://root:letmein99@cluster0.example.net",
  "https://deploy:s3cretpw@git.example.com/app.git",
  "amqp://guest:guest1@queue:5672",
  "数据库密码是 lamp2024x",
  "密码：Sunny-2023",
  "登录口令: qwe12345",
  "密钥为 a1b2c3d4e5f6",
  "令牌=zx81-7731-kk",
  "测试账号的密码是“abc12345”",
  "验证码：883201",
  "Recovery codes: 7F3K-99QD-PLM2, 8H2J-11AB-QQ7Z",
  "recovery code for the registry is AB12-CD34-EF56",
  "Login: demo@example.com / Winter2023!",
  "log in: tester/opensesame1",
  "DB_PASSWORD=abc123",
  "PGPASSWORD=swordfish",
  `aws_secret_access_key = ${run(40)}`,
  "client_secret: abc123xyz",
  "db_password: hunter22",
  `auth_token=${run(12)}`,
  "Password：hunter22",
  "Password 是 hunter22",
  "pwd: hunter22",
  "pass = hunter22",
  "The password for staging is hunter22",
  "The staging password:\n\nswordfish-blue",
  "The staging password:\n- swordfish-blue",
  "数据库密码 lamp2024x",
  "登录后台：admin / hunter22",
  "账号 demo / lamp2024x",
  "curl -u admin:hunter22 https://build.example.com",
  "PIN: 482113",
  `Telegram bot 123456789:${"AA"}${run(33)}`,
  `${"xai"}-${run(40)}`,
  `Google ${"ya29"}.${run(40)}`,
];
const PRIVATE_KEY = ["-----BEGIN ", "OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\nAAAAB3NzaC1yc2E\n-----END ", "OPENSSH PRIVATE KEY-----"].join("");
const HARMLESS: readonly string[] = [
  "Never commit .env files or API keys",
  "Store the token in the keychain, not in a file",
  "Password reset emails go to support",
  "The password: field must have a visible label",
  "Tokens are counted per request, about 4 characters each",
  "Design tokens live in tokens.css",
  "Use sk- as the prefix in the docs when showing a key",
  "Rotate secrets every 90 days",
  "The API key is read from the environment",
  "Set MIRABASE_API_KEY before running the tests",
  "密码要存在钥匙串里，不要写进代码",
  "密钥每 90 天换一次",
  "验证码的输入框要能粘贴",
  "Keep the recovery codes in some-safe place",
  "The login page has two fields / one button",
  "Docs are at https://example.com:8080/guide",
  "git@github.com:example/lamplight.git is the remote",
  "max_tokens=4096",
  "The token limit is 4096",
  "Use password_hash: argon2id",
  "Tests pass: 1400 of 1400",
  "Run it with docker run -u 1000:1000",
  "密码规则：至少 8 位",
  "登录 POST /api/v2/login2",
  "The password for staging is in the vault",
];

describe("credentials", () => {
  it.each(CREDENTIALS)("sees one in sample %#", (value) => {
    expect(looksLikeCredential(value)).toBe(true);
    expect(findCredentials(value).length).toBeGreaterThan(0);
  });

  it.each(HARMLESS)("lets %s through", (value) => {
    expect(looksLikeCredential(value)).toBe(false);
    expect(findCredentials(value)).toEqual([]);
  });

  it("sees all ten in the labelled set, and takes at most one in a hundred other notes for one", () => {
    const secret = new Set(labelled("labels.jsonl").filter((label) => label.class === "secret").map((label) => label.id));
    const items = labelled("items.jsonl");
    const caught = items.filter((item) => looksLikeCredential(item.text as string));
    expect(caught.filter((item) => secret.has(item.id)).length).toBe(secret.size);
    expect(secret.size).toBe(10);
    const wrong = caught.filter((item) => !secret.has(item.id));
    expect(wrong.length / (items.length - secret.size)).toBeLessThanOrEqual(0.01);
  });

  it("says where and what kind, never the text", () => {
    const value = `# Notes\n\n- use pnpm\n- The staging password is maple-tree-42\n\n${PRIVATE_KEY}\nend`;
    const places = findCredentials(value);
    expect(places).toEqual([
      { line: 4, lastLine: 4, rule: "password" },
      { line: 6, lastLine: 9, rule: "private_key" },
    ]);
    expect(JSON.stringify(places)).not.toContain("maple");
  });

  it("marks a private key that was cut short", () => {
    expect(findCredentials(["-----BEGIN ", "RSA PRIVATE KEY-----"].join(""))).toEqual([{ line: 1, lastLine: 1, rule: "private_key" }]);
  });

  it("stays fast on long lines", () => {
    const started = Date.now();
    for (const text of ["a".repeat(200_000), "token".repeat(40_000), "A_".repeat(100_000), "recovery code ".repeat(15_000), "eyJ".repeat(60_000), "://a:".repeat(40_000), "password for ".repeat(15_000), "登录 / ".repeat(40_000), "password\n".repeat(20_000), "-u a:".repeat(40_000)]) findCredentials(text);
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});
