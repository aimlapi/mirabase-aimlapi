import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { expect, test } from "vitest"

import { managedNames, parsePresets, presetChoice, settingsOf } from "./models-setup.js"

// The real deploy/models/presets.json and the Bash reader of scripts/setup-models.sh, from the repository root.
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url))
const FILE = `${ROOT}deploy/models/presets.json`
const TEXT = readFileSync(FILE, "utf8")
const PRESETS = parsePresets(TEXT)
const KEY = "sk-test-fixture"
const ALL = { ocr: true, asr: true, stack: "self-host" } as const

const aimlapi = () => {
  const found = PRESETS.presets.find((entry) => entry.id === "aimlapi")
  if (found === undefined) throw new Error("no aimlapi preset")
  return found
}

test("aimlapi: found by AIMLAPI_API_KEY, OpenAI-compatible, and last, so another provider's key still comes first", () => {
  expect(aimlapi()).toMatchObject({
    key_env: "AIMLAPI_API_KEY", alt_key_env: "", base_url: "https://api.aimlapi.com/v1", protocol: "openai",
    model: "openai/gpt-6-luna", ocr: "=", asr: "-", asr_model: "-", verified_at: "",
  })
  expect(PRESETS.presets.at(-1)?.id).toBe("aimlapi")
})

test("aimlapi: the key is written only next to https://api.aimlapi.com, for answers and OCR alike", () => {
  const settings = settingsOf(presetChoice(PRESETS, aimlapi(), KEY, ALL))
  expect(settings.slice(0, 3)).toEqual([["LLM_BASE_URL", "https://api.aimlapi.com/v1"], ["LLM_MODEL", "openai/gpt-6-luna"], ["LLM_API_KEY", KEY]])
  expect(new URL(settings[0]?.[1] ?? "").hostname).toBe("api.aimlapi.com")
  // OCR uses the answer endpoint and its key; no other address and no transcription endpoint is written.
  expect(settings).toContainEqual(["MIRABASE_OCR_CMD", "node /app/dist/recognition/openai-cli.js ocr {input}"])
  const names = settings.map(([name]) => name)
  for (const name of ["MIRABASE_OCR_BASE_URL", "MIRABASE_OCR_API_KEY", "MIRABASE_WHISPER_CMD", "DASHSCOPE_API_KEY"]) expect(names).not.toContain(name)
  expect(settings.filter(([, value]) => value === KEY)).toEqual([["LLM_API_KEY", KEY]])
  expect(settings.filter(([, value]) => /^https?:\/\//u.test(value)).map(([, value]) => new URL(value).hostname)).toEqual(["api.aimlapi.com"])
  expect(settings).toContainEqual(["LLM_REASONING_EFFORT", "low"])
  expect(settings).toContainEqual(["LLM_JSON_RESPONSE_FORMAT", "json_object"])
  expect(managedNames(PRESETS, presetChoice(PRESETS, aimlapi(), KEY, ALL))).toContain("LLM_API_KEY")
})

test("aimlapi: the Bash reader sees the same preset on one line, in the field order it parses", () => {
  const line = TEXT.split("\n").find((entry) => entry.includes('{"id": "aimlapi",'))
  expect(line).toBeDefined()
  const row = execFileSync("bash", ["-c", 'source scripts/lib/model-presets.sh && preset_table "$1"', "bash", FILE], { cwd: ROOT, encoding: "utf8" })
    .split("\n").find((entry) => entry.startsWith("aimlapi|"))
  const preset = aimlapi()
  expect(row).toBe([preset.id, preset.key_env, preset.alt_key_env, preset.base_url, preset.protocol, preset.model, preset.settings,
    preset.ocr, preset.asr, preset.asr_model, preset.verified_at].join("|"))
})
