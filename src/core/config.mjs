// Config + session persistence.
//
// Layout (mirrors pi's ~/.pi/agent):
//   <home>/settings.json          provider + model config
//   <home>/sessions/<cwd-slug>/<ts>.jsonl    one line per message/event (session-log.mjs)
//   <home>/sessions/<cwd-slug>/<ts>/summary.md   what was asked, done and left (session-summary.mjs)
//
// <home> resolves to %OMNI_HOME% if set, otherwise <install-dir>/agent,
// where install-dir is the Omni Agent project root (parent of this file's dir).

import fs from "node:fs";
import path from "node:path";
import { atomicWriteFileSync } from "./atomic-write.mjs";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { knownContextWindow } from "./context.mjs";
import { publishActivity } from "../local/activity-bus.mjs";
import { providerKeyEnvVar } from "./env-keys.mjs";
import { opencodeKeyFor } from "./opencode-auth.mjs";
import { getLastProvider, setLastProvider } from "./last-provider.mjs";
import { isConversationRecord } from "./session-export.mjs";
import { recordSession } from "./brain/store.mjs";
import { listSessionLogs, findSessionLog, readSessionLog, firstSessionRecord, sessionLogId, storePictures } from "./session-log.mjs";
import { SessionSummary, projectTodos } from "./session-summary.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INSTALL_ROOT = path.resolve(__dirname, "..", "..");

export const HOME =
  process.env.OMNI_HOME || path.join(INSTALL_ROOT, "agent");

export const SETTINGS_PATH = path.join(HOME, "settings.json");
export const SESSIONS_DIR = path.join(HOME, "sessions");
// Shared images and screenshots: written by /image, browser_screenshot and
// computer use, read back by read_media_file.
export const IMAGE_CACHE = path.join(HOME, "image-cache");

// Default config — the shape Omni Agent writes to settings.json on first run.
// IMPORTANT: never hardcode secrets here. API keys start empty and are supplied
// by each user via the REPL (`/apikey <provider> <key>`), by editing their own
// settings.json, or via environment variables:
//   OMNI_NVIDIA_KEY, OMNI_OPENAI_KEY, OMNI_<PROVIDER>_KEY, …
// See settings.example.json for a fully-commented template.
// MiniMax's per-prompt tool-loop cap: 200. 3.5.48 to 3.6.53 shipped 500 and
// saved it into settings.json; loadSettings moves a saved 500 back to 200.
// Hitting the cap pauses and resumes (settings.toolLimitPause).
export const MINIMAX_MAX_TOOL_ITERATIONS = 200;
// The value 3.5.48 to 3.6.53 shipped, and saved into settings.json.
const MINIMAX_OLD_TOOL_ITERATIONS = 500;

export const DEFAULT_SETTINGS = {
  defaultProvider: "xkiro",
  defaultModel: "xkiro/mistral-medium-3.5",
  reasoning: "medium",
  maxToolIterations: 30,
  diffPreview: true,
  // When false (default), live <think>…</think> reasoning is collapsed behind
  // a spinner + one-line summary; /thinking on shows it inline, dimmed, as it
  // streams. /thinking last reprints the most recent turn's reasoning either way.
  showThinking: false,
  // Per-tool permission states: "allow" (silent), "deny" (blocked with an
  // error), or "ask" (interactive confirmation). "*" sets the default for
  // tools not listed. Manage from the REPL with /perm.
  permissions: {},
  // Workspace sandbox (see core/workspace.mjs). root is the workspace hub every
  // project lands in when Omni Agent isn't launched inside a trusted folder
  // (empty = pick on first run: Documents\OmniWorkspace, or C:\OmniWorkspace
  // if the user opts out of OneDrive). scope "folder" confines file tools to
  // the workspace; "system" lifts containment machine-wide. Manage with /workspace.
  workspace: { root: "", scope: "folder" },
  // Which memory-provider implementation backs memory_save/search/list/forget
  // (see core/memory-provider.mjs). "legacy-jsonl" is the original flat store
  // and the default/rollback path; "layered-okf" adds typed, weighted L1
  // atoms that are auto-placed (active->superseded/deprecated) by the
  // indexer — no manual add/approve step. Switch with /memory provider <legacy-jsonl|layered-okf>.
  memory: { provider: "legacy-jsonl" },
  // contextMode gates the token-reduction rework (skill distillation, rolling
  // compaction, tool-result shrinking). "classic" is the unchanged historical
  // behaviour (default, safe rollback path); "lean" opts into the whole
  // reduction pipeline. Read from the project's omni.config.json first so a
  // per-project override wins over the global setting — see readContextMode
  // in core/context-mode.mjs.
  contextMode: "classic",
  providers: {
    openai: {
      baseUrl: "https://api.openai.com/v1",
      apiKey: "",
      label: "OpenAI",
      reasoningParam: "reasoning_effort",
    },
    nvidia: {
      baseUrl: "https://integrate.api.nvidia.com/v1",
      apiKey: "", // get a free key at https://build.nvidia.com
      // Multiple accounts against the same endpoint. The active account's key
      // is mirrored into apiKey (which is all the request path ever reads);
      // switch manually with /switch-provider nvidia1..nvidia4, and the agent
      // rotates to the next account automatically when one gets rate-limited.
      // Empty slots are skipped by the rotation logic — add keys with
      // /apikey nvidia1 <key>, /apikey nvidia2 <key>, etc.
      accounts: { nvidia1: "", nvidia2: "", nvidia3: "", nvidia4: "" },
      activeAccount: "nvidia1",
      label: "NVIDIA NIM",
      api: "openai-completions",
      // Native tool calls. NIM now strips <tool_call> text from replies, so
      // the text protocol gave empty answers (2026-12-13).
    },
    openrouter: {
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "",
      label: "OpenRouter",
      reasoningParam: "none",
    },
    groq: {
      baseUrl: "https://api.groq.com/openai/v1",
      apiKey: "",
      label: "Groq",
      reasoningParam: "none",
    },
    deepseek: {
      baseUrl: "https://api.deepseek.com/v1",
      apiKey: "",
      label: "DeepSeek",
    },
    google: {
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      apiKey: "",
      label: "Google Gemini",
    },
    xai: {
      baseUrl: "https://api.x.ai/v1",
      apiKey: "",
      label: "xAI",
    },
    mistral: {
      baseUrl: "https://api.mistral.ai/v1",
      apiKey: "",
      label: "Mistral",
      reasoningParam: "none",
    },
    agnes: {
      baseUrl: "https://apihub.agnes-ai.com/v1",
      apiKey: "", // get a free key at https://platform.agnes-ai.com/ — Starter tier: 1,500 agnes-2.5-flash requests per 5 hours
      // Mirrors NVIDIA's account pattern so 429 failover can target agnes1/2.
      // The active account key is mirrored into apiKey for request code.
      accounts: { agnes1: "", agnes2: "" },
      activeAccount: "agnes1",
      label: "Agnes AI",
    },
    xkiro: {
      // Unified gateway to 100+ models via a single OpenAI-compatible API.
      // Free tier: 5M tokens/day across the free-priced models below (no card).
      // Get a key at https://xkiro.com/dashboard — docs at https://docs.xkiro.com.
      baseUrl: "https://api.xkiro.com/v1",
      apiKey: "",
      label: "xKiro",
      reasoningParam: "none",
    },
    atria: {
      // Atria ASI — OpenAI-compatible /chat/completions (Bearer auth). The same
      // host also speaks Anthropic Messages (/v1/messages, x-api-key) and the
      // OpenAI Responses API; Omni uses the chat-completions path.
      // Keys look like atr_… — set with `/apikey atria <key>`, OMNI_ATRIA_KEY,
      // or the vendor's own ATRIA_API_KEY (see PROVIDER_ENV_ALIASES).
      baseUrl: "https://api.atria-asi.ai/v1",
      apiKey: "",
      label: "Atria ASI",
      reasoningParam: "none",
    },
    reflection: {
      // Reflection AI — OpenAI-compatible /chat/completions (Bearer auth).
      // Beam-1.0-501B-A23B: 1,048,576-token context, 131,072 max output, and
      // reasoning is always on (reasoning_effort max|xhigh|high|medium|low,
      // default "max"), so this provider sends the standard reasoning_effort
      // parameter rather than skipping it.
      // Set the key with `/apikey reflection <key>`, OMNI_REFLECTION_KEY, or
      // the vendor's own REFLECTION_API_KEY (see PROVIDER_ENV_ALIASES).
      baseUrl: "https://api.reflection.ai/openai/v1",
      apiKey: "",
      label: "Reflection AI",
      reasoningParam: "reasoning_effort",
      // Beam refuses a request whose earlier assistant messages lost their
      // reasoning ("Missing required parameter: messages[N].reasoning_content"),
      // so the harness has to send the reasoning back. Opt-in per provider:
      // the field is not in the OpenAI chat spec, so other providers get it
      // stripped before the request leaves (see applyReasoningEcho).
      echoReasoning: true,
    },
    "minimax.io": {
      baseUrl: "https://api.minimax.io/v1",
      apiKey: "",
      label: "MiniMax (api.minimax.io)",
      // MiniMax's reasoning control is a {type:"adaptive"|"disabled"} object
      // via a `thinking` field, not the simple reasoning_effort string this
      // app's /effort sends — "none" skips sending a param it wouldn't understand.
      reasoningParam: "none",
      // Each reply's reasoning goes back with it, as MiniMax's tool-use guide
      // requires (see applyReasoningEcho).
      echoReasoning: "if-present",
      // Setting the cap on the provider means every minimax.io model gets it
      // (see MINIMAX_MAX_TOOL_ITERATIONS).
      maxToolIterations: MINIMAX_MAX_TOOL_ITERATIONS,
    },
    kimi: {
      baseUrl: "https://api.moonshot.cn/v1",
      apiKey: "",
      label: "Kimi (Moonshot)",
      reasoningParam: "none",
    },
    claude: {
      // Anthropic's own Messages API (/v1/messages, x-api-key), spoken
      // natively: core/provider-anthropic.mjs. Any provider can use it with
      // api: "anthropic"; api: "openai-responses" picks OpenAI's Responses API.
      baseUrl: "https://api.anthropic.com/v1",
      apiKey: "",
      label: "Claude (Anthropic)",
      api: "anthropic",
      reasoningParam: "none",
    },
    cursor: {
      // Cursor does not publish a public chat-completions endpoint. The URL
      // below is the address the community uses; if it stops working, edit
      // it here, or pick "Custom Provider..." from /addprovider.
      baseUrl: "https://api.cursor.sh/v1",
      apiKey: "",
      label: "Cursor (community endpoint)",
      reasoningParam: "none",
    },
    grok: {
      baseUrl: "https://api.x.ai/v1",
      apiKey: "",
      label: "Grok (xAI)",
      reasoningParam: "none",
    },
    together: {
      baseUrl: "https://api.together.xyz/v1",
      apiKey: "",
      label: "Together AI",
      reasoningParam: "none",
    },
    fireworks: {
      baseUrl: "https://api.fireworks.ai/inference/v1",
      apiKey: "",
      label: "Fireworks",
      reasoningParam: "none",
    },
    ollama: {
      baseUrl: "http://localhost:11434/v1",
      apiKey: "not-needed",
      label: "Ollama",
      reasoningParam: "none",
    },
    local: {
      baseUrl: "http://localhost:8080/v1",
      apiKey: "not-needed", // local llama.cpp server needs no key
      label: "Local llama.cpp",
      reasoningParam: "none",
    },
    coarena: {
      // Coarena - OpenAI-compatible gateway to Claude, Gemini, Kimi, MiniMax,
      // GLM, Grok and DeepSeek models behind one endpoint. /v1/models is
      // public, so the model list loads without a key; chat needs one. The
      // endpoint takes `reasoning_effort` and rejects any value outside
      // none|minimal|low|medium|high|xhigh|max.
      baseUrl: "https://coarena.ai/api/v1",
      apiKey: "",
      label: "Coarena",
      reasoningParam: "reasoning_effort",
    },
    opencode: {
      // OpenCode Zen - OpenCode's hosted, OpenAI-compatible gateway. Paid
      // models bill against Zen credit or an OpenCode Go plan. Zen's free
      // models only answer the OpenCode client itself (anything else gets
      // "FreeUsageLimitError ... Free models work in OpenCode"), so Omni
      // reaches those through the opencode tool / `/opencode` instead, which
      // runs the installed OpenCode (src/integrations/opencode.mjs).
      // Key: `opencode auth login` -> OpenCode Zen (read from OpenCode's
      // auth.json), `/apikey opencode <key>`, OMNI_OPENCODE_KEY, or the
      // OPENCODE_API_KEY OpenCode's own docs use.
      baseUrl: "https://opencode.ai/zen/v1",
      apiKey: "",
      label: "OpenCode Zen",
      reasoningParam: "none",
    },
    amd: {
      // AMD Radeon developer API - OpenAI-compatible /chat/completions with
      // Bearer auth. Every endpoint, /models included, needs a key ("Login
      // required" without one). Set it with `/apikey amd <key>` or OMNI_AMD_KEY.
      baseUrl: "https://developer.amd.com.cn/radeon/api/v1",
      apiKey: "",
      label: "AMD Radeon",
      reasoningParam: "none",
    },
    "amd-anthropic": {
      // The same AMD host's Anthropic Messages endpoint (/v1/messages,
      // x-api-key + anthropic-version), spoken natively. keyFrom: it uses the
      // amd provider's key unless it is given one of its own, so the key is
      // entered once (see applyKeyFrom).
      baseUrl: "https://developer.amd.com.cn/radeon/api/v1",
      apiKey: "",
      label: "AMD Radeon (Anthropic API)",
      api: "anthropic",
      reasoningParam: "none",
      keyFrom: "amd",
    },
    // NOTE: no default third-party/community endpoint ships here on purpose —
    // a raw IP baked into every install is a standing risk if it ever changes
    // hands. Add your own via /addprovider if you want one.
  },
  // Local llama.cpp server (bundled llama-server.exe). Drives the "local"
  // provider above. Manage it from the REPL with /llama list|start|stop|status.
  // Point modelsDir at your own .gguf folder; defaultModel is the file loaded by
  // a bare `/llama start`. binDir defaults to <install-root>/llama when omitted.
  llama: {
    binDir: "",
    // C:\models on Windows; elsewhere "" means ~/models (see llama.mjs).
    modelsDir: process.platform === "win32" ? "C:\\models" : "",
    host: "127.0.0.1",
    port: 8080,
    // "auto" (or 0) = load the model's full trained context from the GGUF
    // header, capped at maxAutoContext to bound RAM/VRAM.
    contextSize: "auto",
    maxAutoContext: 131072,
    ngl: 99,
    defaultModel: "",
    extraArgs: [],
  },
  // maxTokens is the per-response OUTPUT cap (sent as max_tokens).
  // contextWindow is the model's full context size; omit it to auto-detect
  // (provider metadata, then a known-family table). Override with /context.
  models: {
    "openai/gpt-4.1": { provider: "openai", id: "gpt-4.1", maxTokens: 16384, contextWindow: 1047576, vision: true },
    "openai/gpt-4.1-mini": { provider: "openai", id: "gpt-4.1-mini", maxTokens: 16384, contextWindow: 1047576, vision: true },
    "openai/o4-mini": { provider: "openai", id: "o4-mini", maxTokens: 16384, reasoning: true, contextWindow: 200000, vision: true },
    "openrouter/llama-3-8b": { provider: "openrouter", id: "meta-llama/llama-3-8b-instruct", maxTokens: 2048, contextWindow: 8192 },
    "agnes/agnes-2.5-flash": { provider: "agnes", id: "agnes-2.5-flash", maxTokens: 16384, contextWindow: 131072, free: true },
    "agnes/agnes-2.5-pro-alpha": { provider: "agnes", id: "agnes-2.5-pro-alpha", maxTokens: 16384, contextWindow: 131072 },
    "agnes/agnes-2.0-flash": { provider: "agnes", id: "agnes-2.0-flash", maxTokens: 16384, contextWindow: 32768, free: true },
    // MiniMax's default model: the released M3.1 Flash, the one /v1/models
    // advertises. It replaces MiniMax-M3.1-Flash-Preview. Verified against
    // api.minimax.io on 2026-10-19: chat, tool calls and image input all work, and max_tokens above
    // MINIMAX_MAX_OUTPUT_TOKENS 400s as on the rest of the line.
    // MiniMax-M4, the multimodal flagship. Per MiniMax's docs (2026-12-12):
    // 1M context, output up to 262144 with 131072 recommended, served on the
    // same /v1/chat/completions endpoint. It always reasons; reasoning_effort
    // defaults to "max" there, and this entry pins it to "medium" whatever
    // the global /effort says.
    "minimax.io/m4": {
      provider: "minimax.io",
      id: "MiniMax-M4",
      maxTokens: 131072,
      contextWindow: 1000000,
      vision: true,
      maxToolIterations: MINIMAX_MAX_TOOL_ITERATIONS,
      reasoning: "medium",
      reasoningParam: "reasoning_effort",
      // Its name says nothing to model-choice's name guess (which knows m3
      // as strong), so it would rank "balanced", below M3.
      tier: "strong",
    },
    "minimax.io/m3.1-flash": {
      provider: "minimax.io",
      id: "MiniMax-M3.1-Flash",
      maxTokens: 128000,
      contextWindow: 1000000,
      vision: true,
      maxToolIterations: MINIMAX_MAX_TOOL_ITERATIONS,
    },
    "minimax.io/m3": {
      provider: "minimax.io",
      id: "MiniMax-M3",
      // max_tokens is the OUTPUT cap, and MiniMax hard-rejects anything above
      // MINIMAX_MAX_OUTPUT_TOKENS with a 400 on *every* request:
      //   "invalid params, model[MiniMax-M3] does not support max tokens > 524288"
      // This used to ship as 977000 (the conversation context minus change),
      // which made the model unusable out of the box — and invisible to
      // /doctor, whose health probe sends its own max_tokens: 8. 128000 is a
      // verified-good output ceiling across the M2/M3 line.
      maxTokens: 128000,
      contextWindow: 1000000,
      // Well above the 30 default most providers use: letting the loop run
      // that long is the difference between finishing the task and giving
      // up mid-way on a long edit/refactor session.
      maxToolIterations: MINIMAX_MAX_TOOL_ITERATIONS,
    },
    // maxTokens is the OUTPUT half of the context, not a second budget:
    // prompt + completion must fit the window. These three shipped with
    // maxTokens EQUAL to contextWindow, which asks the provider to reserve the
    // entire window for the reply and leaves nothing for the prompt — the same
    // shape of mistake as minimax.io/m3's 977000. Each is now a quarter of its
    // window, matching moonshot-v1-128k below (32768 of 131072).
    "kimi/moonshot-v1-8k":   { provider: "kimi", id: "moonshot-v1-8k",   maxTokens: 2048,  contextWindow: 8192 },
    "kimi/moonshot-v1-32k":  { provider: "kimi", id: "moonshot-v1-32k",  maxTokens: 8192,  contextWindow: 32768 },
    "kimi/moonshot-v1-128k": { provider: "kimi", id: "moonshot-v1-128k", maxTokens: 32768, contextWindow: 131072 },
    "nvidia/nemotron-3-ultra-550b-a55b": { provider: "nvidia", id: "nvidia/nemotron-3-ultra-550b-a55b", maxTokens: 16384, contextWindow: 131072 },
    "nvidia/nvidia-nemotron-3-ultra-550b-a55b": { provider: "nvidia", id: "nvidia/nemotron-3-ultra-550b-a55b", maxTokens: 16384, contextWindow: 131072 },
    "nvidia/glm-5.2": { provider: "nvidia", id: "z-ai/glm-5.2", maxTokens: 16384, contextWindow: 202752 },
    "nvidia/llama-3.3-70b": { provider: "nvidia", id: "meta/llama-3.3-70b-instruct", maxTokens: 4096, contextWindow: 131072 },
    "nvidia/qwen3.5-397b": { provider: "nvidia", id: "qwen/qwen3.5-397b-a17b", maxTokens: 16384, contextWindow: 262144 },
    "nvidia/deepseek-v4-pro": { provider: "nvidia", id: "deepseek-ai/deepseek-v4-pro", maxTokens: 16384, contextWindow: 163840 },
    "local/coder": { provider: "local", id: "Qwopus3.5-9B-Coder.i1-Q6_K", maxTokens: 8192 },
    // xKiro free tier — 12 models at $0/token. The cap is 500K tokens/day
    // shared across every free model on the account (not 5M, and not per
    // model): burn it on Mistral and Qwen 429s too. `/v1/usage` reports
    // free_tokens.remaining, and a 429 carries retry-after + x-ratelimit-scope.
    // Limits below are what /v1/models advertises, not copy-paste boilerplate.
    "xkiro/mistral-large":          { provider: "xkiro", id: "mistralai/mistral-large-2512",     maxTokens: 16384, contextWindow: 256000, free: true, vision: true },
    "xkiro/mistral-medium-3.5":     { provider: "xkiro", id: "mistralai/mistral-medium-3.5",     maxTokens: 65536, contextWindow: 256000, free: true, vision: true, reasoning: true },
    "xkiro/mistral-small":          { provider: "xkiro", id: "mistralai/mistral-small-2603",     maxTokens: 65536, contextWindow: 256000, free: true, vision: true, reasoning: true },
    "xkiro/codestral":              { provider: "xkiro", id: "mistralai/codestral-2508",         maxTokens: 16384, contextWindow: 256000, free: true },
    "xkiro/devstral-medium":        { provider: "xkiro", id: "mistralai/devstral-medium",        maxTokens: 16384, contextWindow: 256000, free: true },
    "xkiro/ministral-14b":          { provider: "xkiro", id: "mistralai/ministral-14b",          maxTokens: 8192,  contextWindow: 256000, free: true, vision: true },
    "xkiro/ministral-8b":           { provider: "xkiro", id: "mistralai/ministral-8b",           maxTokens: 8192,  contextWindow: 256000, free: true, vision: true },
    "xkiro/ministral-3b":           { provider: "xkiro", id: "mistralai/ministral-3b",           maxTokens: 8192,  contextWindow: 128000, free: true, vision: true },
    "xkiro/gpt-5.3-codex-spark":    { provider: "xkiro", id: "openai/gpt-5.3-codex-spark",       maxTokens: 16384, contextWindow: 131072, free: true },
    "xkiro/sensenova-6.8-flash-lite": { provider: "xkiro", id: "sensenova/sensenova-6.8-flash-lite", maxTokens: 16384, contextWindow: 262144, free: true },
    "xkiro/sensenova-6.7-flash-lite": { provider: "xkiro", id: "sensenova/sensenova-6.7-flash-lite", maxTokens: 16384, contextWindow: 262144, free: true },
    "xkiro/qwen3.8-max-free":       { provider: "xkiro", id: "qwen/qwen3.8-max:free",          maxTokens: 65536, contextWindow: 1000000, free: true, vision: true },
    // Atria publishes no limits and its /v1/models is key-gated, so nothing is
    // pinned here that wasn't verified: contextWindow is left off (auto-detected
    // from provider metadata on first use, see core/context.mjs) and maxTokens
    // stays conservative. Raise either with /context once you have a key.
    "atria/dawn-preview": { provider: "atria", id: "Atria-Dawn-Preview", maxTokens: 8192 },
    // Coarena - one OpenAI-compatible endpoint in front of several vendors'
    // models. Every model it lists advertises the same 128k window and a
    // 16384-token output ceiling, so those are pinned here; the endpoint
    // reports the same numbers in /v1/models, which keeps a re-fetch in
    // agreement with the shipped values.
    "coarena/claude-haiku-5-5": { provider: "coarena", id: "claude-haiku-5-5", maxTokens: 16384, contextWindow: 128000, vision: true, reasoning: true },
    "coarena/claude-sonnet-5-5": { provider: "coarena", id: "claude-sonnet-5-5", maxTokens: 16384, contextWindow: 128000, vision: true, reasoning: true },
    "coarena/minimax-m3-1-flash": { provider: "coarena", id: "minimax-m3-1-flash", maxTokens: 16384, contextWindow: 128000, vision: true, reasoning: true },
    "coarena/gemini-3-8-flash": { provider: "coarena", id: "gemini-3-8-flash", maxTokens: 16384, contextWindow: 128000, vision: true, reasoning: true },
    // OpenCode Zen models served over chat/completions (Zen's /v1/models says
    // which API each model takes; the Anthropic- and Responses-routed ones
    // are left out). Limits from Zen's own model list, output capped at 32k.
    "opencode/kimi-k3": { provider: "opencode", id: "kimi-k3", maxTokens: 32768, contextWindow: 1048576, vision: true, reasoning: true },
    "opencode/glm-5.3": { provider: "opencode", id: "glm-5.3", maxTokens: 32768, contextWindow: 1000000, reasoning: true },
    "opencode/deepseek-v4.1-flash": { provider: "opencode", id: "deepseek-v4.1-flash", maxTokens: 32768, contextWindow: 1000000, vision: true, reasoning: true },
    "opencode/minimax-m3": { provider: "opencode", id: "minimax-m3", maxTokens: 32768, contextWindow: 512000, vision: true, reasoning: true },
    // AMD's Hy4-flash. AMD's /models needs a key, so the limits are the ones
    // OpenCode Zen publishes for the same model (1M context, 64k output),
    // with output capped at 32k.
    "amd/hy4-flash": { provider: "amd", id: "Hy4-flash", maxTokens: 32768, contextWindow: 1048576, reasoning: true },
    "amd-anthropic/hy4-flash": { provider: "amd-anthropic", id: "Hy4-flash", maxTokens: 32768, contextWindow: 1048576, reasoning: true },
    "coarena/deepseek-v4-1-flash-1017": { provider: "coarena", id: "deepseek-v4-1-flash-1017", maxTokens: 16384, contextWindow: 128000, vision: true, reasoning: true },
    // Reflection states Beam-1.0-501B-A23B's limits in its API reference:
    // 1,048,576 context tokens, 131,072 max output. maxTokens stays at the
    // provider's own default max_tokens (32,768) rather than its ceiling —
    // raise it with /context once you have a key.
    "reflection/beam-1.0-501b-a23b": { provider: "reflection", id: "Beam-1.0-501B-A23B", maxTokens: 32768, contextWindow: 1048576 },
  },
  // Intent router — classifies each turn as "coding" or "assistant" using a
  // warm Python sidecar + local ML (sub-ms, free, no network).
  // Set enabled:true to activate.  mode:"auto" classifies every turn;
  // mode:"manual" only changes persona via /route command.
  router: {
    enabled: false,
    mode: "auto",         // "auto" | "manual"
    default: "coding",
    python: {
      interpreter: "python",   // override with venv path: "router/.venv/Scripts/python.exe"
      confidenceThreshold: 0.60,
      timeoutMs: 150,
    },
  },
  // NimTools bridge — exposes the full hermes capability set as a single
  // "nimtools" proxy tool (browser, computer_use, media gen, memory, etc.).
  // Set enabled:true to activate.  hermesRoot defaults to C:\hermes-agent.
  bridge: {
    enabled: false,
    hermesRoot: "C:\\hermes-agent",
    python: {
      interpreter: "python",   // override with hermes venv: "C:\\hermes-agent\\.venv\\Scripts\\python.exe"
    },
  },
};

// Load KEY=VALUE pairs from a .env file into process.env (no dependencies).
// Looked for at <install>/.env and <home>/.env. A real shell environment
// variable always wins over the file. This is the gitignored "env" home for
// secrets; the committed .env.example shows the shape.
function loadDotEnv() {
  for (const file of [path.join(INSTALL_ROOT, ".env"), path.join(HOME, ".env")]) {
    let raw;
    try {
      raw = fs.readFileSync(file, "utf8");
    } catch {
      continue; // no .env here — fine
    }
    for (const line of raw.split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith("#")) continue;
      const eq = t.indexOf("=");
      if (eq === -1) continue;
      const key = t.slice(0, eq).trim();
      // HOME is resolved at import, before any .env is read, so an OMNI_HOME
      // here could never move settings — but last-provider.mjs reads
      // process.env.OMNI_HOME per call and would follow it, splitting state
      // across two folders. OMNI_HOME is shell-only.
      if (key === "OMNI_HOME") continue;
      // Same for OMNI_VENDOR_DIR: vendor/ goes on PATH at startup, before
      // .env is read, so a .env value would apply only half-way.
      if (key === "OMNI_VENDOR_DIR") continue;
      let val = t.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (key && !(key in process.env)) process.env[key] = val;
    }
  }
}

// ── provider accounts ────────────────────────────────────────────────────────
// A provider may define accounts: { name: key } plus activeAccount. The active
// account's key is mirrored into provider.apiKey — the only field the request
// path reads (authHeaders, providerKeyMissing, /providers …) — so switching
// accounts is invisible to everything downstream.

// Make `name` the active account. Only mirrors a non-empty key into apiKey so
// a legacy setup (key on apiKey, accounts still blank) keeps working.
export function activateAccount(provider, name) {
  if (!provider?.accounts || !(name in provider.accounts)) return false;
  provider.activeAccount = name;
  const key = String(provider.accounts[name] || "").trim();
  if (key) provider.apiKey = key;
  return true;
}

// Rotate to the next account that actually holds a key. Returns its name, or
// null when there is nowhere to go (fewer than two usable accounts).
export function rotateAccount(provider) {
  const usable = Object.entries(provider?.accounts || {})
    .filter(([, k]) => String(k || "").trim())
    .map(([n]) => n);
  if (usable.length < 2) return null;
  const next = usable[(usable.indexOf(provider.activeAccount) + 1) % usable.length];
  if (next === provider.activeAccount) return null;
  activateAccount(provider, next);
  return next;
}

// Set a provider's key, keeping the accounts mirror coherent: for a provider
// that has accounts, "set the provider key" means "set the active account's
// key" — otherwise saveSettings would mirror the (still empty) active account
// back over apiKey and silently discard the key that was just set.
export function setProviderKey(provider, key) {
  if (!provider) return;
  provider.apiKey = key;
  if (provider.accounts && provider.activeAccount && provider.activeAccount in provider.accounts) {
    provider.accounts[provider.activeAccount] = key;
  }
}

// Which provider owns an account name (for /switch-provider nvidia2, /apikey nvidia2).
export function findAccountProvider(settings, name) {
  for (const [provName, prov] of Object.entries(settings.providers || {})) {
    if (prov.accounts && name in prov.accounts) return provName;
  }
  return null;
}

// Allow env var overrides for API keys: OMNI_<PROVIDER>_KEY, and per
// account OMNI_<ACCOUNT>_KEY (e.g. OMNI_NVIDIA1_KEY).
//
// Precedence: settings.json wins. Env vars only fill in slots that are empty
// on disk, so a stale .env entry can't keep overwriting a key the user set
// via /apikey (used to look like "/apikey didn't save"). Env-sourced values
// are still recorded in settings._env so saveSettings strips them back out —
// secrets stay out of settings.json either way.
function applyEnvKeyOverrides(settings) {
  // Back-compat alias used in some local setups: map OMNI_AGNES_KEY2 to the
  // account-scoped name consumed by the generic account loader.
  if (!process.env.OMNI_AGNES2_KEY && process.env.OMNI_AGNES_KEY2) {
    process.env.OMNI_AGNES2_KEY = process.env.OMNI_AGNES_KEY2;
  }
  // The "minimax" provider is gone (folded into "minimax.io" by
  // migrateMiniMax), so OMNI_MINIMAX_KEY no longer maps to any provider name.
  // Keep it working for .env files written before the fold.
  if (!process.env.OMNI_MINIMAX_IO_KEY && process.env.OMNI_MINIMAX_KEY) {
    process.env.OMNI_MINIMAX_IO_KEY = process.env.OMNI_MINIMAX_KEY;
  }

  const savedKeys = {};
  // Per-account bookkeeping: { provider: { account: { was, imposed } } }.
  // `was` is the on-disk value to restore; `imposed` is what the environment
  // (or the legacy-key seed below) put there — if the value changed since
  // (e.g. /apikey nvidia1 <key>), the change is the user's and persists.
  const savedAccounts = {};
  for (const [name, prov] of Object.entries(settings.providers)) {
    const envVal = providerKeyFromOutside(name, settings);
    const onDisk = String(prov.apiKey || "").trim();
    const envFilled = envVal && !onDisk;
    if (envFilled) {
      savedKeys[name] = prov.apiKey || "";
      prov.apiKey = envVal;
    }
    const acctNames = Object.keys(prov.accounts || {});
    for (const acct of acctNames) {
      // Same derivation as providers. Hand-rolling it here meant an account
      // named "nvidia-eu" was read from OMNI_NVIDIA-EU_KEY — a name no shell
      // can set — while /apikey and the 401 advice both told the user to set
      // OMNI_NVIDIA_EU_KEY. The app instructed users to set a variable it
      // would never read.
      const acctEnv = providerKeyEnvVar(acct);
      const acctEnvVal = process.env[acctEnv];
      const acctOnDisk = String(prov.accounts[acct] || "").trim();
      if (acctEnvVal && !acctOnDisk) {
        (savedAccounts[name] ||= {})[acct] = { was: prov.accounts[acct] || "", imposed: acctEnvVal };
        prov.accounts[acct] = acctEnvVal;
      }
    }
    if (acctNames.length) {
      // Legacy single-key setups: an apiKey (from disk or env) with an empty
      // first account seeds that account, so switching/failover has a base.
      const first = acctNames[0];
      if (!String(prov.accounts[first] || "").trim() && String(prov.apiKey || "").trim()) {
        // Track this seed only when the apiKey came from env, so saveSettings
        // strips it back. A settings.json-sourced apiKey is the user's choice.
        if (envFilled) {
          (savedAccounts[name] ||= {})[first] = { was: "", imposed: prov.apiKey };
        }
        prov.accounts[first] = prov.apiKey;
      }
      if (prov.activeAccount) activateAccount(prov, prov.activeAccount);
    }
  }
  settings._env = { savedKeys, savedAccounts, borrowed: applyKeyFrom(settings) };
}

// A provider with keyFrom: "<other>" and no key of its own uses the other
// provider's key (amd-anthropic uses amd's: one AMD key, two APIs). The
// borrowed value is runtime-only; saveSettings puts back the empty slot.
function applyKeyFrom(settings) {
  const borrowed = {};
  for (const [name, prov] of Object.entries(settings.providers || {})) {
    const from = prov?.keyFrom && settings.providers[prov.keyFrom];
    if (!from || from === prov || String(prov.apiKey || "").trim()) continue;
    const key = String(from.apiKey || "").trim();
    if (!key || key === "not-needed") continue;
    borrowed[name] = key;
    prov.apiKey = key;
  }
  return borrowed;
}

// Model ids known to accept image input. Used only to stamp `vision: true`
// onto an existing settings.json that predates the flag — without this, an
// install that already has its own "openai/gpt-4.1" entry keeps winning the
// merge against DEFAULT_SETTINGS and silently loses the ability to see
// images. Matching is on the provider-side model id, not the local key, so a
// user's own naming still resolves. An explicit `vision: false` is respected.
const KNOWN_VISION_MODEL_IDS = [
  /^gpt-4\.1(-mini|-nano)?$/i,
  /^gpt-4o(-mini)?$/i,
  /^o4-mini$/i,
  /^o3$/i,
];

function stampKnownVisionModels(settings) {
  for (const entry of Object.values(settings.models || {})) {
    if (!entry || typeof entry !== "object") continue;
    if ("vision" in entry) continue; // user's explicit choice, either way
    if (KNOWN_VISION_MODEL_IDS.some((re) => re.test(String(entry.id || "")))) {
      entry.vision = true;
    }
  }
}

function migrateSettings(settings) {
  stampKnownVisionModels(settings);
  if (settings.defaultModel === "nvidia/glm-5.1" || settings.defaultModel === "nvidia/glm-5.2") {
    settings.defaultModel = "nvidia/nemotron-3-ultra-550b-a55b";
  }
  if (settings.models?.["nvidia/glm-5.1"]?.id === "z-ai/glm-5.1") {
    delete settings.models["nvidia/glm-5.1"];
  }
  if (!settings.models?.["nvidia/nemotron-3-ultra-550b-a55b"]) {
    settings.models = settings.models || {};
    settings.models["nvidia/nemotron-3-ultra-550b-a55b"] = {
      provider: "nvidia",
      id: "nvidia/nemotron-3-ultra-550b-a55b",
      maxTokens: 16384,
      contextWindow: 131072,
    };
  }
  if (!settings.models?.["agnes/agnes-2.5-flash"]) {
    settings.models = settings.models || {};
    settings.models["agnes/agnes-2.5-flash"] = {
      provider: "agnes",
      id: "agnes-2.5-flash",
      maxTokens: 16384,
      contextWindow: 131072,
      free: true,
    };
  }
  if (!settings.models?.["agnes/agnes-2.5-pro-alpha"]) {
    settings.models = settings.models || {};
    settings.models["agnes/agnes-2.5-pro-alpha"] = {
      provider: "agnes",
      id: "agnes-2.5-pro-alpha",
      maxTokens: 16384,
      contextWindow: 131072,
    };
  }
  if (settings.providers?.nvidia) {
    // Saved settings forced the text protocol; NIM now strips <tool_call>
    // text, so drop that and use native tool calls.
    delete settings.providers.nvidia.nativeTools;
    settings.providers.nvidia.api ||= "openai-completions";
    delete settings.providers.nvidia.reasoningParam;
  }
  // Old shipped default capped local context at 8192; "auto" reads the model's
  // trained context from the GGUF header instead (see llama.mjs).
  if (settings.llama && settings.llama.contextSize === 8192) {
    settings.llama.contextSize = "auto";
  }
  if (settings.llama && !settings.llama.maxAutoContext) {
    settings.llama.maxAutoContext = 131072;
  }

  // Some OpenRouter accounts do not expose the :free suffixed variant for
  // this model; normalize to the base id so failover does not dead-end on 404.
  const orFallback = settings.models?.["openrouter/llama-3-8b"];
  if (orFallback?.id === "meta-llama/llama-3-8b-instruct:free") {
    orFallback.id = "meta-llama/llama-3-8b-instruct";
  }

  // Repair corrupted provider baseUrls (e.g. if an apiKey was mistakenly saved as baseUrl)
  for (const [name, p] of Object.entries(settings.providers || {})) {
    if (p && p.baseUrl && !/^https?:\/\//i.test(p.baseUrl)) {
      const def = DEFAULT_SETTINGS.providers?.[name];
      if (def?.baseUrl) {
        if (!p.apiKey || p.apiKey === "not-needed") {
          p.apiKey = p.baseUrl;
        }
        p.baseUrl = def.baseUrl;
      }
    }
  }

  // Purge legacy hardcoded GWN VPS raw IP endpoint if present from older installs.
  if (settings.providers?.gwn?.baseUrl?.includes("173.212.202.219")) {
    delete settings.providers.gwn;
    if (settings.defaultProvider === "gwn") settings.defaultProvider = "nvidia";
  }
  if (settings.models?.["gwn/mythos"]) {
    delete settings.models["gwn/mythos"];
    if (settings.defaultModel === "gwn/mythos") settings.defaultModel = "nvidia/glm-5.2";
  }

  migrateMiniMax(settings);
  repairOutputCaps(settings);

  // The claude provider used to be a URL only ("needs proxy"): Omni now
  // speaks Anthropic's Messages API, so an older settings.json gets the
  // api and the plain label. A provider the user pointed elsewhere is left alone.
  const claude = settings.providers?.claude;
  if (claude && /^https?:\/\/api\.anthropic\.com(\/|$)/i.test(String(claude.baseUrl || ""))) {
    if (!claude.api) claude.api = "anthropic";
    if (claude.label === "Claude (Anthropic — needs proxy)") claude.label = "Claude (Anthropic)";
  }

  return settings;
}

// max_tokens is the OUTPUT half of the context window, not a second budget:
// prompt and completion share the window. An entry asking for the whole thing
// (or more) leaves nothing for the prompt, and providers reject it outright —
// that is what made minimax.io/m3 400 on every request.
//
// Fixing DEFAULT_SETTINGS only helps a fresh install: loadSettings merges
// saved models OVER the defaults, so an install that already has the entry
// keeps the broken value forever. This repairs those in place.
//
// Deliberately stricter than the invariant the shipped defaults are held to
// (a quarter of the window). Only `maxTokens >= contextWindow` is repaired —
// unambiguously broken. A merely aggressive-but-workable cap is left as the
// user's choice.
function repairOutputCaps(settings) {
  for (const [key, entry] of Object.entries(settings.models || {})) {
    if (!entry || typeof entry !== "object") continue;
    const maxTokens = Number(entry.maxTokens);
    if (!Number.isFinite(maxTokens) || maxTokens <= 0) continue;
    const window = knownContextWindow(entry, entry.id).size;
    if (!Number.isFinite(window) || window <= 0) continue;
    if (maxTokens < window) continue;
    // A quarter of the window — the ratio the healthy shipped entries use
    // (moonshot-v1-128k is 32768 of 131072).
    settings.models[key] = { ...entry, maxTokens: Math.max(1024, Math.floor(window / 4)) };
  }
}

// ---------------------------------------------------------------------------
// MiniMax: one provider, one working output cap
// ---------------------------------------------------------------------------

export const MINIMAX_PROVIDER = "minimax.io";
const MINIMAX_LEGACY_PROVIDER = "minimax";

// The API refuses max_tokens above this on every model in the line, with a 400
// on the actual chat request. Verified against api.minimax.io:
//   "invalid params, model[MiniMax-M3] does not support max tokens > 524288"
export const MINIMAX_MAX_OUTPUT_TOKENS = 524288;
// What an over-cap entry gets repaired to. Verified good for M2 / M2.1 / M2.7 / M3.
const MINIMAX_SAFE_OUTPUT_TOKENS = 128000;

// Where a setting that pointed at a removed MiniMax model is sent instead.
export const MINIMAX_DEFAULT_MODEL = "minimax.io/m3.1-flash";

// minimax.io has three active models: MiniMax-M4, MiniMax-M3 and MiniMax-M3.1-Flash.
// Everything before M3 (M2, M2.1, M2.5, M2.7 and their -highspeed variants)
// is discontinued, though /v1/models still lists it, and the released
// M3.1 Flash replaces M3.1-Flash-Preview. All of these are filtered out of
// /getmodel and pruned from saved settings.
const SUPERSEDED_MINIMAX_IDS = new Set(["minimax-m3.1-flash-preview"]);
export function isRetiredMiniMaxId(id) {
  const s = String(id || "");
  if (SUPERSEDED_MINIMAX_IDS.has(s.toLowerCase())) return true;
  const m = /^MiniMax-M(\d+(?:\.\d+)?)(?![\d.])/i.exec(s);
  return Boolean(m) && Number(m[1]) < 3;
}

// Model keys that are really credentials. These get created by typing the API
// key into the <key> slot — `/addmodel <api-key> minimax M3` — and then sit in
// settings.json as an object key forever. Migrating one would just relocate
// the secret, so it is dropped instead.
const SECRET_SHAPED_KEY = /^(sk-|nvapi-|gsk_|xai-|hf_)|^[A-Za-z0-9_-]{48,}$/;

// Fold the legacy "minimax" provider into the canonical "minimax.io".
//
// They were the same https://api.minimax.io/v1 endpoint under two names: two
// identical rows in /login, /providers and /logout, two places to paste
// the same key, and models bound to whichever one happened to be selected.
// Everything moves to "minimax.io" and the alias is deleted.
function migrateMiniMax(settings) {
  const providers = settings.providers || {};
  const models = settings.models || {};

  for (const [key, entry] of Object.entries(models)) {
    if (entry?.provider !== MINIMAX_LEGACY_PROVIDER) continue;
    delete models[key];
    if (SECRET_SHAPED_KEY.test(key)) continue; // never re-save a key-shaped key
    const suffix = key.startsWith(`${MINIMAX_LEGACY_PROVIDER}/`)
      ? key.slice(MINIMAX_LEGACY_PROVIDER.length + 1)
      : String(entry.id || key);
    const moved = `${MINIMAX_PROVIDER}/${suffix}`;
    if (!models[moved]) models[moved] = { ...entry, provider: MINIMAX_PROVIDER };
    if (settings.defaultModel === key) settings.defaultModel = moved;
  }

  const legacy = providers[MINIMAX_LEGACY_PROVIDER];
  if (legacy) {
    const canonical = (providers[MINIMAX_PROVIDER] ||= { ...DEFAULT_SETTINGS.providers[MINIMAX_PROVIDER] });
    // A key already on minimax.io is the one the user meant to keep; only
    // adopt the alias's key when the canonical provider has none.
    if (!String(canonical.apiKey || "").trim() && String(legacy.apiKey || "").trim()) {
      canonical.apiKey = legacy.apiKey;
    }
    delete providers[MINIMAX_LEGACY_PROVIDER];
  }
  if (settings.defaultProvider === MINIMAX_LEGACY_PROVIDER) settings.defaultProvider = MINIMAX_PROVIDER;

  // Drop the pre-M3 models, and the second entry /getmodel used to save for a
  // shipped model under the live id ("minimax.io/MiniMax-M3" beside
  // "minimax.io/m3"). A setting that pointed at either follows it, and so
  // does the last-used model, which would otherwise be cleared as stale.
  const lastKey = getLastProvider()?.modelKey;
  const shippedKeyById = new Map();
  for (const [key, entry] of Object.entries(DEFAULT_SETTINGS.models)) {
    if (entry.provider === MINIMAX_PROVIDER) shippedKeyById.set(entry.id, key);
  }
  for (const [key, entry] of Object.entries(models)) {
    if (entry?.provider !== MINIMAX_PROVIDER) continue;
    let target = null;
    if (isRetiredMiniMaxId(entry.id)) target = MINIMAX_DEFAULT_MODEL;
    else if (shippedKeyById.has(entry.id) && shippedKeyById.get(entry.id) !== key) target = shippedKeyById.get(entry.id);
    if (!target) continue;
    delete models[key];
    // The shipped entry wins; the duplicate only fills gaps (its health).
    if (target !== MINIMAX_DEFAULT_MODEL) models[target] = { ...entry, ...models[target] };
    // A retired id saved under the default's own key must not take it away.
    if (!models[target]) models[target] = { ...DEFAULT_SETTINGS.models[target] };
    // Nor may a retired id saved under any other shipped key (M4's) take that model away.
    if (DEFAULT_SETTINGS.models[key]?.provider === MINIMAX_PROVIDER) models[key] = { ...DEFAULT_SETTINGS.models[key] };
    if (settings.defaultModel === key) settings.defaultModel = target;
    if (lastKey === key && key !== target) setLastProvider(target, "minimax migration");
  }
  // The Preview used to ship as a default, so a saved default or last-used
  // model can name its key with no saved entry behind it.
  const PREVIEW_KEY = `${MINIMAX_PROVIDER}/m3.1-flash-preview`;
  if (!models[PREVIEW_KEY]) {
    if (settings.defaultModel === PREVIEW_KEY) settings.defaultModel = MINIMAX_DEFAULT_MODEL;
    if (lastKey === PREVIEW_KEY) setLastProvider(MINIMAX_DEFAULT_MODEL, "minimax migration");
  }

  // Repair the shipped-then-saved 977000 output cap (and anything else past
  // the ceiling). Left alone, every MiniMax request 400s before it is sent.
  for (const entry of Object.values(models)) {
    if (entry?.provider !== MINIMAX_PROVIDER) continue;
    if (Number(entry.maxTokens) > MINIMAX_MAX_OUTPUT_TOKENS) entry.maxTokens = MINIMAX_SAFE_OUTPUT_TOKENS;
  }

  // The old shipped cap of 500 was saved into settings.json on the provider
  // and on each MiniMax model, and a saved entry beats the shipped one, so
  // it would never move. Move exactly 500 (the old default) to the current
  // cap; any other number is the user's own choice and stays.
  const capped = [providers[MINIMAX_PROVIDER], ...Object.values(models).filter((m) => m?.provider === MINIMAX_PROVIDER)];
  for (const entry of capped) {
    if (entry && entry.maxToolIterations === MINIMAX_OLD_TOOL_ITERATIONS) entry.maxToolIterations = MINIMAX_MAX_TOOL_ITERATIONS;
  }

  // minimax.io used to ship with the bare "MiniMax" label it shared with the
  // alias. A custom label the user typed is preserved.
  if (providers[MINIMAX_PROVIDER]?.label === "MiniMax") {
    providers[MINIMAX_PROVIDER].label = "MiniMax (api.minimax.io)";
  }
}

// Take a provider out of the settings. A built-in one comes with every load,
// so its removal is written down (removedProviders); adding it again puts it
// back in `providers`, which wins over that list.
export function removeProvider(settings, name) {
  delete settings.providers[name];
  if (DEFAULT_SETTINGS.providers[name]) settings.removedProviders = [...new Set([...(settings.removedProviders || []), name])];
}

function mergeProviders(savedProviders = {}, removed = []) {
  // A copy: loadSettings puts environment keys into these objects, and writing
  // them into the shared defaults made the next load take them for saved keys.
  const merged = structuredClone(DEFAULT_SETTINGS.providers);
  for (const name of Array.isArray(removed) ? removed : []) delete merged[name];
  for (const [name, provider] of Object.entries(savedProviders || {})) {
    merged[name] = { ...(merged[name] || {}), ...(provider || {}) };
  }
  return merged;
}

// Omni's home holds only its own data: settings, sessions, memories. An
// OMNI_HOME pointing at another program's install folder mixes the two: on
// one PC it pointed at OmniCode's install, so Omni's memories and settings
// were shared with OmniCode's and Omni kept working on OmniCode instead of
// the project it was in. Omni never puts a program in its home, so an
// uninstaller or an .exe there (at the top or in bin/) means the folder
// belongs to something else. Returns why, or null.
export function foreignHomeReason(home = HOME) {
  const exes = (dir) => {
    try { return fs.readdirSync(dir).filter((n) => /\.exe$/i.test(n)); } catch { return []; }
  };
  const top = exes(home);
  const uninstaller = top.find((n) => /^unins/i.test(n));
  if (uninstaller) return `it has ${uninstaller}`;
  if (top.length) return `it has ${top[0]}`;
  const bin = exes(path.join(home, "bin"));
  if (bin.length) return `it has bin${path.sep}${bin[0]}`;
  return null;
}

// The startup warning for foreignHomeReason, or null. Only an OMNI_HOME can
// point somewhere foreign: the default home is Omni's own agent/ folder.
export function foreignHomeWarning(env = process.env, home = HOME) {
  if (!env.OMNI_HOME) return null;
  const why = foreignHomeReason(home);
  if (!why) return null;
  return `Omni's home ${home} (from OMNI_HOME) is another program's install folder (${why}). ` +
    "Omni's settings, memories and sessions there mix with that program's. " +
    "Remove OMNI_HOME, or point it at a folder of Omni's own.";
}

export function ensureHome() {
  fs.mkdirSync(HOME, { recursive: true });
  fs.mkdirSync(SESSIONS_DIR, { recursive: true });
  if (!fs.existsSync(SETTINGS_PATH)) {
    // Atomic: a crash while seeding settings must not leave a truncated
    // settings.json, which is the one file the CLI cannot boot without.
    atomicWriteFileSync(SETTINGS_PATH, JSON.stringify(DEFAULT_SETTINGS, null, 2));
  }
}

export async function loadSettings() {
  ensureHome();
  loadDotEnv(); // populate process.env from .env before applying key overrides
  try {
    const raw = await fs.promises.readFile(SETTINGS_PATH, "utf8");
    // tolerate // comments like pi's settings
    const stripped = raw.replace(/^\s*\/\/.*$/gm, "");
    const saved = JSON.parse(stripped);
    // Deep-merge providers and models so new defaults are always available
    // even when an existing settings.json pre-dates them.
    // User values win on collision (saved spreads after defaults).
    const settings = {
      ...structuredClone(DEFAULT_SETTINGS),
      ...saved,
      providers:   mergeProviders(saved.providers, saved.removedProviders),
      models:      { ...DEFAULT_SETTINGS.models, ...(saved.models || {}) },
      permissions: { ...(saved.permissions || {}) },
      workspace:   { ...DEFAULT_SETTINGS.workspace, ...(saved.workspace || {}) },
      memory:      { ...DEFAULT_SETTINGS.memory, ...(saved.memory || {}) },
    };
    if (Array.isArray(saved.removedProviders)) settings.removedProviders = saved.removedProviders.filter((n) => !saved.providers?.[n]);
    migrateSettings(settings);
    applyEnvKeyOverrides(settings);
    liveSettings = settings;
    return settings;
  } catch (e) {
    // An unreadable settings.json used to fall back to bare defaults in
    // silence. Every provider key vanished with no message, and the next
    // saveSettings() wrote those defaults straight over the file — turning a
    // one-character typo in a hand-edited config into permanent key loss that
    // presents as "I added my API key, restarted, and it wasn't saved".
    //
    // Now: say so loudly, keep a copy of whatever was there, and mark the
    // settings so saveSettings refuses to overwrite the original.
    const settings = structuredClone(DEFAULT_SETTINGS);
    const missing = e?.code === "ENOENT";
    if (!missing) {
      let backup = null;
      try {
        backup = `${SETTINGS_PATH}.corrupt-${new Date().toISOString().replace(/[:.]/g, "-")}`;
        fs.copyFileSync(SETTINGS_PATH, backup);
      } catch { backup = null; }
      settings._loadError = { message: e?.message || String(e), backup };
      process.stderr.write(
        `\n!! Could not read ${SETTINGS_PATH}\n` +
        `   ${e?.message || e}\n` +
        `   Running on built-in defaults for this session — your providers, API keys and models are NOT loaded.\n` +
        (backup ? `   A copy of the unreadable file is at:\n     ${backup}\n` : "") +
        `   Fix the JSON (a trailing comma or an unescaped quote is the usual cause) and restart.\n` +
        `   Settings will NOT be saved over while in this state, so nothing further is lost.\n\n`,
      );
    }
    migrateSettings(settings);
    applyEnvKeyOverrides(settings);
    liveSettings = settings;
    return settings;
  }
}

// Persist settings back to settings.json (pretty-printed, UTF-8 no BOM).
// Note: env-var key overrides always win on next load (see applyEnvKeyOverrides).
//
// Saves run one at a time: they used to share a fixed temp name
// (settings.json.tmp), so two at once raced on it, one rename failed with
// ENOENT (swallowed by the caller) and that change was lost. Each save now
// waits for the previous one and writes its own temp file.
let settingsSaveChain = Promise.resolve();
export function saveSettings(settings) {
  const run = settingsSaveChain.then(() => writeSettingsFile(settings));
  settingsSaveChain = run.catch(() => {});
  return run;
}

async function writeSettingsFile(settings) {
  ensureHome();
  // Refuse to write when this session booted on defaults because the real
  // settings.json could not be parsed. Saving here would replace a file that
  // is still fully recoverable by hand with a stripped-down default — the
  // user's keys would go from "temporarily unreadable" to actually gone.
  if (settings?._loadError) {
    process.stderr.write(
      `\n!! Not saving settings — ${SETTINGS_PATH} could not be read at startup.\n` +
      `   Overwriting it now would discard the providers and keys still in that file.\n` +
      `   Fix its JSON and restart, then re-apply this change.\n\n`,
    );
    return;
  }
  const { _env, _loadError, ...clean } = settings; // drop any runtime-only fields
  // Providers whose key came from the environment keep their original on-disk
  // value — unless the user changed the key this session (e.g. /apikey), in
  // which case the new value is intentional and persists.
  if (_env?.savedKeys) {
    clean.providers = { ...clean.providers };
    for (const [name, savedKey] of Object.entries(_env.savedKeys)) {
      const prov = clean.providers[name];
      // Must be the SAME derivation applyEnvKeyOverrides used, aliases and
      // all. Two separate bugs live here:
      //  - building the name inline gave "OMNI_MINIMAX.IO_KEY" for the
      //    minimax.io provider - not a name any shell can set, and not the
      //    OMNI_MINIMAX_IO_KEY the key actually came from;
      //  - a provider with a vendor-native alias (ATRIA_API_KEY) supplies its
      //    key under that name, which an OMNI_<NAME>_KEY lookup never sees.
      // Either miss makes the equality check below fail and writes the
      // env-supplied key straight into settings.json - the exact leak this
      // block exists to prevent. providerKeyFromEnv covers both.
      // No settings here on purpose: a key loaded from OpenCode before
      // /opencode auth off must still be recognised and stripped.
      const envVal = providerKeyFromOutside(name);
      if (prov && prov.apiKey === envVal) {
        clean.providers[name] = { ...prov, apiKey: savedKey };
      }
    }
  }
  // A key borrowed through keyFrom stays the lender's: still the borrowed
  // value -> back to empty; changed since (/apikey amd-anthropic) -> persists.
  if (_env?.borrowed) {
    clean.providers = { ...clean.providers };
    for (const [name, key] of Object.entries(_env.borrowed)) {
      const prov = clean.providers[name];
      if (prov && prov.apiKey === key) clean.providers[name] = { ...prov, apiKey: "" };
    }
  }
  // Same restoration for account keys that came from the environment (or from
  // the legacy-key seed): still holding the imposed value → put back the
  // on-disk one; changed since (e.g. /apikey nvidia1 <key>) → persist.
  if (_env?.savedAccounts) {
    clean.providers = { ...clean.providers };
    for (const [name, accts] of Object.entries(_env.savedAccounts)) {
      const prov = clean.providers[name];
      if (!prov?.accounts) continue;
      const accounts = { ...prov.accounts };
      for (const [acct, rec] of Object.entries(accts)) {
        if (accounts[acct] === rec.imposed) accounts[acct] = rec.was;
      }
      clean.providers[name] = { ...prov, accounts };
    }
  }
  // For accounts-providers, the on-disk apiKey must mirror the *cleaned*
  // active-account value — the runtime apiKey may hold an env-sourced key
  // that must never land in settings.json.
  for (const [name, prov] of Object.entries(clean.providers)) {
    if (!prov.accounts || !prov.activeAccount || !(prov.activeAccount in prov.accounts)) continue;
    const active = prov.activeAccount;
    if (String(prov.accounts[active] || "").trim()) {
      clean.providers[name] = { ...prov, apiKey: prov.accounts[active] };
      continue;
    }
    // Active account holds no key. A provider-level key that did NOT come from
    // the environment is a real user key (`omni --set-key`, a hand-edited
    // settings.json) — adopt it as the active account's key rather than
    // blanking it, which used to throw the key away without a word and left
    // the next run sending no Authorization header at all.
    const own = String(prov.apiKey || "").trim();
    const fromEnv =
      own &&
      (own === providerKeyFromOutside(name) ||
        Object.values(_env?.savedAccounts?.[name] || {}).some((rec) => rec.imposed === own));
    clean.providers[name] = own && !fromEnv
      ? { ...prov, accounts: { ...prov.accounts, [active]: prov.apiKey } }
      : { ...prov, apiKey: "" };
  }
  // Write-then-rename so a crash mid-write can never truncate settings.json
  // (which may hold API keys) to an empty file.
  // A unique temp name also keeps two Omni processes from colliding.
  const tmp = `${SETTINGS_PATH}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    await fs.promises.writeFile(tmp, JSON.stringify(clean, null, 2), { encoding: "utf8" });
    // Windows: an antivirus scan of the new file can make the rename fail
    // for a moment.
    for (let attempt = 0; ; attempt++) {
      try { await fs.promises.rename(tmp, SETTINGS_PATH); break; }
      catch (e) {
        if (attempt >= 5 || !["EPERM", "EACCES", "EBUSY"].includes(e.code)) throw e;
        await new Promise((r) => setTimeout(r, 20 * (attempt + 1)));
      }
    }
  } catch (e) {
    try { await fs.promises.unlink(tmp); } catch { /* already gone */ }
    throw e;
  }
}

export function resolveModel(settings, modelKey) {
  const key = modelKey || settings.defaultModel;
  const m = settings.models[key];
  if (!m) throw new Error(`Unknown model "${key}". Known: ${Object.keys(settings.models).join(", ")}`);
  const provider = settings.providers[m.provider];
  if (!provider) throw new Error(`Provider "${m.provider}" not configured.`);
  const ctxWin = knownContextWindow(m, m.id);
  return {
    key,
    id: m.id,
    maxTokens: m.maxTokens || 8192,
    contextWindow: ctxWin.size,
    contextWindowSource: ctxWin.source,
    provider,
    providerName: m.provider,
    providerLabel: provider.label || m.provider,
    chatTemplate: provider.chatTemplate || null,
    // A model entry may pin its own effort (`reasoning: "medium"`), which wins
    // over the global /effort; `true` or unset just follows /effort.
    reasoning: m.reasoning === false ? "off"
      : typeof m.reasoning === "string" && m.reasoning ? m.reasoning
      : (settings.reasoning || "medium"),
    // And the request field that carries it, when this model takes one its
    // provider doesn't (MiniMax-M4's reasoning_effort). Unset = the provider's.
    reasoningParam: m.reasoningParam,
    // The efforts this model takes, when it doesn't take the usual
    // low/medium/high (a model with xhigh, or without low): provider.mjs
    // sends the nearest one. Unset = the usual ones.
    reasoningLevels: Array.isArray(m.reasoningLevels) ? m.reasoningLevels : (Array.isArray(provider.reasoningLevels) ? provider.reasoningLevels : undefined),
    nativeTools: m.nativeTools !== false && provider.nativeTools !== false,
    // Whether this model can actually see images. Separate from nativeTools:
    // tool-calling support says nothing about vision, and conflating the two
    // meant a text-only model on a native-tools provider was sent raw
    // image_url parts (a 400, or a confident hallucination about an image it
    // never received). Unset = unknown, which agent.mjs treats as "don't send
    // pixels" — a needless "image omitted" note is cheap; a fabricated
    // description of a screenshot is not.
    vision: m.vision === true || (m.vision !== false && provider.vision === true),
    // Per-model tool-call cap. Default 30 (matches the old hardcoded value
    // for everything); specific providers/models override it via the
    // `maxToolIterations` field on their model entry (e.g. minimax.io gets
    // 200 because its rate-limit window is much wider than most providers).
    // Order of precedence at the call site: model value > settings value > 30.
    // Precedence: model > provider > known-provider-name > settings > 30.
    // The known-provider check sits ABOVE the settings-level value because
    // a user's saved settings.json typically has `maxToolIterations: 30`
    // seeded by loadSettings from DEFAULT_SETTINGS — that's a default, not
    // a deliberate override, so the name-based cap (200 for minimax) has
    // to take precedence. A user who actually wants a different cap for
    // a specific model sets it on that model's entry (top of the chain).
    maxToolIterations: m.maxToolIterations
      ?? provider.maxToolIterations
      ?? knownProviderMaxIterations(m.provider)
      ?? settings.maxToolIterations
      ?? 30,
  };
}

// Provider-name → max-tool-iterations override. Used as a last-resort
// fallback so the cap works for users who never added the field to their
// settings (the field is what their loadSettings merges from the default,
// but a user who picked a provider via /addprovider without that field in
// DEFAULT_SETTINGS still needs the right cap).
//
// Per-provider rate limits (as confirmed against the live APIs/docs):
//   minimax      200 per prompt (then toolLimitPause waits and resumes)
//   xai, grok    no binding request limit even at Tier 0 (≥37 RPS, no daily
//                cap — docs.x.ai/docs/rate-limits); 200 is a runaway-cost
//                guard, not 429 avoidance
//   kimi/moonshot 100 RPM at Tier1 ($10 recharge, the realistic agent floor),
//                no hourly/daily request quota at Tier1+; Tier0 (3 RPM) just
//                degrades into 429-backoff — there is no quota to exhaust
//   nvidia        40 calls / hour (well below 200/5hr ≈ 40/hr scaled)
//   agnes         30 calls / hour
//   openrouter    30 calls / hour
//   groq          30 RPM + 1,000 RPD free tier (token caps bind before
//                request counts); dev tier is 1,000 RPM — set the field on
//                the provider entry if you're on it
//   everything else 30
// Order: most specific first (minimax before nvidia, so a hypothetical
// "minimax-via-nvidia" still gets MiniMax's cap).
function knownProviderMaxIterations(providerName) {
  if (!providerName) return null;
  const n = String(providerName).toLowerCase();
  if (n.includes("minimax")) return MINIMAX_MAX_TOOL_ITERATIONS;
  if (n.includes("xai") || n.includes("grok")) return 200;
  if (n.includes("kimi") || n.includes("moonshot")) return 100;
  if (n.includes("nvidia")) return 40;
  if (n.includes("agnes")) return 30;
  if (n.includes("openrouter")) return 30;
  if (n.includes("groq")) return 30;
  return null;
}

// Exported for testing — TODO #minimax regression. Real call site is
// resolveModel above; this lets the test verify the name-based fallback
// works for the user's specific provider name without going through
// the full loadSettings pipeline.
export { knownProviderMaxIterations };

// Per-turn tool-iteration cap, re-read from the CURRENT model at every turn.
// The CLI used to freeze this in ctx at startup, so after /model the session
// kept the launch provider's cap (nvidia's 40 followed the user onto
// minimax/kimi). resolveModel already bakes the full precedence chain into
// model.maxToolIterations, so this is just a null-safe read — kept as a
// function so both call sites and the regression test share one definition.
export function turnMaxIterations(model, settings) {
  return model?.maxToolIterations ?? settings?.maxToolIterations ?? 30;
}

// Whether the active model's provider still needs an API key. The "not-needed"
// sentinel (used by the local llama provider) counts as configured.
export function providerKeyMissing(model) {
  const key = ((model && model.provider && model.provider.apiKey) || "").trim();
  return key === "";
}

// The environment variable that overrides a provider's key (see loadSettings).
// Defined in the leaf module so core/provider.mjs can use the same derivation
// without closing an import cycle; re-exported here for existing callers.
export { providerKeyEnvVar };

// Vendor-native env var names accepted in addition to OMNI_<PROVIDER>_KEY.
// Opt-in per provider on purpose: a bare OPENAI_API_KEY sitting in a shell for
// some other tool should not silently become Omni's key. Listed here only for
// providers whose own docs tell you to export that exact name.
const PROVIDER_ENV_ALIASES = {
  atria: ["ATRIA_API_KEY"],
  opencode: ["OPENCODE_API_KEY"],
  reflection: ["REFLECTION_API_KEY"],
};

// Every env var that can supply this provider's key, canonical name first.
export function providerKeyEnvVars(providerName) {
  const name = String(providerName || "").toLowerCase();
  return [providerKeyEnvVar(providerName), ...(PROVIDER_ENV_ALIASES[name] || [])];
}

// The key the environment currently supplies for a provider, or undefined.
// Used both to fill an empty slot on load and to strip that same value back
// out on save — the two must agree, or an env-sourced key lands in
// settings.json (see saveSettings).
export function providerKeyFromEnv(providerName) {
  for (const v of providerKeyEnvVars(providerName)) {
    const val = process.env[v];
    if (val && String(val).trim()) return val;
  }
  return undefined;
}

// A provider key from outside settings.json: the environment first, then the
// keys `opencode auth login` saved (core/opencode-auth.mjs). The load path
// fills empty slots with this and saveSettings strips the same value back out,
// so neither source is ever written into settings.json.
export function providerKeyFromOutside(providerName, settings = null) {
  return providerKeyFromEnv(providerName) ?? opencodeKeyFor(providerName, { settings });
}

function cwdSlug(cwd = process.cwd()) {
  return (
    "--" +
    cwd.replace(/[:\\/]+/g, "-").replace(/^-+|-+$/g, "") +
    "--"
  );
}

// Two folders can spell the same slug (C:\a\b and C:\a-b). The first one in
// keeps it; the other gets a short hash of its path added, so each has its own
// sessions. A folder both already used before this stays shared.
const sessionSlugs = new Map();
function sessionSlug(cwd = process.cwd()) {
  const same = (p) => (process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
  const me = same(cwd);
  if (sessionSlugs.has(me)) return sessionSlugs.get(me);
  const slug = cwdSlug(cwd);
  const own = slug.replace(/--$/, "") + "-" + crypto.createHash("sha1").update(me).digest("hex").slice(0, 7) + "--";
  let pick = slug;
  if (fs.existsSync(path.join(SESSIONS_DIR, own))) pick = own;
  else {
    let others = 0, mine = false;
    for (const f of listSessionLogs(path.join(SESSIONS_DIR, slug))) {
      const from = firstSessionRecord(f)?.cwd;
      if (!from) continue;
      if (same(from) === me) { mine = true; break; }
      others++;
    }
    if (others && !mine) pick = own;
  }
  // Until there is a session of ours in it, the answer can still change.
  if (fs.existsSync(path.join(SESSIONS_DIR, pick))) sessionSlugs.set(me, pick);
  return pick;
}

// Folder holding the session logs for `cwd`.
export function projectSessionsDir(cwd = process.cwd()) {
  return path.join(SESSIONS_DIR, sessionSlug(cwd));
}

// The records of a session log, compressed since or not. { pictures: true }
// puts the pixels back, for a conversation that goes on.
export function readSessionRecords(file, opts) {
  return readSessionLog(file, opts);
}

// What you typed, as opposed to the notes Omni adds to the conversation on
// your behalf (/btw steering, goal continuations, hook nudges, resume lines).
function isTypedPrompt(content) {
  return typeof content === "string" && content.trim() && !/^(\(btw|\[)/.test(content.trim());
}

// A session's shareable code: omni-session-<start time, base36>-<folder
// hash>. Derived from the log's own path, so every log has one (old ones
// too) and the code alone finds the file again, from any folder.
const CODE_RE = /^omni-session-([0-9a-z]+)-([0-9a-z]{7})$/;

function folderHash(dirName) {
  return BigInt("0x" + crypto.createHash("sha1").update(dirName.toLowerCase()).digest("hex").slice(0, 12)).toString(36).padStart(7, "0").slice(-7);
}

function fileTimeMs(file) {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z/.exec(path.basename(file));
  return m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`) : NaN;
}

export function sessionCode(file) {
  const ms = fileTimeMs(file);
  if (!Number.isFinite(ms)) return null;
  return `omni-session-${ms.toString(36)}-${folderHash(path.basename(path.dirname(file)))}`;
}

// Where a session's slim summary is (core/session-summary.mjs).
export function sessionSummaryPath(file) {
  return path.join(path.dirname(file), sessionLogId(file), "summary.md");
}

export function isSessionCode(text) {
  return CODE_RE.test(String(text || "").trim().toLowerCase());
}

// The log file a code points at, in any project folder, or null.
export function resolveSessionCode(code) {
  const m = CODE_RE.exec(String(code || "").trim().toLowerCase());
  if (!m) return null;
  const ms = parseInt(m[1], 36);
  if (Number.isNaN(new Date(ms).getTime())) return null; // past what a date can hold: a mistyped code
  const name = new Date(ms).toISOString().replace(/[:.]/g, "-") + ".jsonl";
  let dirs = [];
  try { dirs = fs.readdirSync(SESSIONS_DIR); } catch { return null; }
  for (const d of dirs) {
    if (folderHash(d) !== m[2]) continue;
    const file = findSessionLog(path.join(SESSIONS_DIR, d, name));
    if (file) return file;
  }
  return null;
}

// One line of facts about a session log, for /resume and session search.
// kind comes from session_start; logs from before it was recorded count as
// "main" when they hold a prompt you typed.
export function describeSession(file, records = readSessionRecords(file)) {
  const start = records.find((r) => r.type === "session_start") || {};
  let prompts = 0;
  let title = "";
  for (const r of records) {
    if (r.type === "user" && isTypedPrompt(r.content)) {
      prompts++;
      if (!title) title = r.content;
    } else if (r.type === "skill" && r.skill) {
      prompts++;
      if (!title) title = `/${r.skill}${r.arg ? " " + r.arg : ""}`;
    }
  }
  let mtime = null;
  try { mtime = fs.statSync(file).mtime.toISOString(); } catch { /* gone */ }
  return {
    id: sessionLogId(file),
    code: sessionCode(file),
    file,
    cwd: start.cwd || null,
    started: start.time || null,
    updated: mtime || start.time || null,
    kind: start.kind || (prompts ? "main" : "subagent"),
    prompts,
    title: title.split(/\r?\n/)[0].trim().slice(0, 90),
  };
}

// ---------------------------------------------------------------------------
// L0 evidence: every session record gets a stable event id + schema version,
// and likely secrets are stripped before the record ever hits disk. This is
// what NewPlanConversion.md's Phase 2 calls "immutable evidence" — raw, but
// safe to later feed into L1 atom extraction (see core/memory-provider.mjs).
// ---------------------------------------------------------------------------

const L0_SCHEMA_VERSION = 1;

const SECRET_PATTERNS = [
  /sk-[a-zA-Z0-9_-]{16,}/g,
  /gh[pousr]_[A-Za-z0-9]{20,}/g,
  /AKIA[0-9A-Z]{16}/g,
  // Provider key formats that `sk-` never covered. Their absence was not
  // theoretical: NVIDIA and Groq keys were the only ones found sitting in
  // plaintext in session logs and memory-atoms.jsonl, precisely because every
  // other provider here issues an `sk-` key and got redacted for free. Note
  // gsk_ (Groq) is NOT matched by the gh[pousr]_ GitHub rule above.
  /nvapi-[A-Za-z0-9_-]{20,}/g,
  /gsk_[A-Za-z0-9]{40,}/g,
  /AIza[0-9A-Za-z_-]{30,}/g,
  /xai-[A-Za-z0-9]{20,}/g,
  /\batr_[A-Za-z0-9_-]{16,}/g,
  /-----BEGIN [A-Z ]+PRIVATE KEY-----[\s\S]+?-----END [A-Z ]+PRIVATE KEY-----/g,
  // Generic "key=value" catch-all. Tightened (TODO #4) — the old regex matched
  // ANY string after a key-word + `:`/`=`, so a sentence like "Use the API
  // key: nvidia-glm-5.2" got partially redacted and lost from the session
  // log. Now requires 16+ chars AND at least one digit in the value (real
  // credentials are long and high-entropy; normal prose has neither), and
  // drops `passwd` (rare in real configs, frequent in error messages).
  /\b(?:api[_-]?key|token|secret|password)\b\s*[:=]\s*["']?(?=[^\s"'{}]{16,})(?=[^\s"'{}]*[0-9])[^\s"'{}]+["']?/gi,
];

function redactSecrets(text) {
  let out = text;
  for (const re of SECRET_PATTERNS) out = out.replace(re, "[redacted]");
  return out;
}

// The settings object this process loaded. /apikey and friends change it in
// place, so reading it at redaction time always sees the current keys.
let liveSettings = null;

// Every API key Omni holds right now: provider keys, per-account keys and
// OMNI_*_KEY variables. Patterns miss formats they don't know (xKiro, a
// custom provider), so the exact values are matched too.
function knownKeyValues() {
  const vals = new Set();
  const add = (v) => { const s = String(v || "").trim(); if (s.length >= 12) vals.add(s); };
  for (const prov of Object.values(liveSettings?.providers || {})) {
    add(prov?.apiKey);
    add(prov?.usageKey); // a separate key for a usage API (Reflection's spend gateway)
    for (const v of Object.values(prov?.accounts || {})) add(v);
  }
  for (const [k, v] of Object.entries(process.env)) if (/^OMNI_[A-Z0-9_]*KEY\d*$/.test(k)) add(v);
  return vals;
}

// Redact a tool result before the model sees it. A key the agent read from
// .env or settings.json, or one a web page printed, never reaches the model,
// so a prompt injection can't talk it into sending the key anywhere.
export function redactForModel(text, keys = knownKeyValues()) {
  if (typeof text !== "string" || !text) return text;
  let out = redactSecrets(text);
  for (const key of keys) if (out.includes(key)) out = out.split(key).join("[redacted]");
  return out;
}

// Walk a JSON-shaped value and redact string leaves only, so structure
// (message roles, tool-call shapes, etc.) is never disturbed. The configured
// keys are looked up once per record, not once per string.
function deepRedact(value, depth = 0, keys = knownKeyValues()) {
  if (depth > 8) return value;
  if (typeof value === "string") return redactForModel(value, keys);
  if (Array.isArray(value)) return value.map((v) => deepRedact(v, depth + 1, keys));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = deepRedact(v, depth + 1, keys);
    return out;
  }
  return value;
}

export function stableEventId() {
  return crypto.randomUUID();
}

// Prompt tokens the provider served from its cache, in whichever field it
// reports them: OpenAI's prompt_tokens_details.cached_tokens, DeepSeek's
// prompt_cache_hit_tokens, a plain cached_tokens (Moonshot, the Anthropic
// and Responses readers). 0 when the reply doesn't say.
export function cachedPromptTokens(usage) {
  if (!usage) return 0;
  const n = usage.prompt_tokens_details?.cached_tokens ?? usage.prompt_cache_hit_tokens ?? usage.cached_tokens ?? 0;
  return Number.isFinite(Number(n)) ? Number(n) : 0;
}

const emptyCost = () => ({ promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0, sideTokens: 0 });

export class Session {
  // Log names handed out in this process whose first write may not have
  // landed yet (the constructor's append is not awaited).
  static _claimed = new Set();

  // kind: "main" for the conversation you type into, "subagent" / "review"
  // for the logs spawn_agent and self_review write next to it. /resume and
  // session_search only offer the main ones.
  // `parent`: the session whose totals this one's spend also counts toward
  // (a sub-agent's or self_review's, which run on sessions of their own).
  // A function, so it is read when the usage arrives: /clear or /resume can
  // swap the session in between.
  constructor({ kind = "main", parent = null } = {}) {
    this._parent = parent;
    ensureHome();
    const dir = projectSessionsDir();
    fs.mkdirSync(dir, { recursive: true });
    // Two sessions started in the same millisecond (parallel sub-agents)
    // would share one log and one session code; take the next free one.
    let ms = Date.now();
    while (fs.existsSync(path.join(dir, `${new Date(ms).toISOString().replace(/[:.]/g, "-")}.jsonl`)) || Session._claimed.has(`${dir}|${ms}`)) ms++;
    Session._claimed.add(`${dir}|${ms}`);
    this.file = path.join(dir, `${new Date(ms).toISOString().replace(/[:.]/g, "-")}.jsonl`);
    this.kind = kind;
    this._cost = emptyCost();
    this._contextTokens = 0; // tokens in the CURRENT conversation (last request)
    this._summary = kind === "main" ? new SessionSummary({ code: this.code }) : null;
    this.append({ type: "session_start", cwd: process.cwd(), time: new Date().toISOString(), kind });
    // Live-layer session + project nodes for /neuralview — one per launch
    // and one per cwd, so the graph gains a visible root the moment omni
    // starts and every tool call / file touch this turn produces later can
    // chain back to it. Best-effort: a failed publish must never take down
    // the CLI, so wrap and swallow.
    try {
      const sessionId = "session-" + path.basename(this.file, ".jsonl");
      const projectId = "project-" + path.basename(dir);
      publishActivity({
        kind: "live_node", op: "add", nodeId: projectId, parent: "sys-sessions",
        label: path.basename(process.cwd()) || process.cwd(),
        detail: "Project — " + process.cwd(), nodeKind: "project",
        meta: { cwd: process.cwd() },
      });
      publishActivity({
        kind: "live_node", op: "add", nodeId: sessionId, parent: projectId,
        label: "session " + new Date().toLocaleTimeString(),
        detail: this.file, nodeKind: "session",
        meta: { file: this.file },
      });
      this._liveSessionId = sessionId;
      this._liveProjectId = projectId;
    } catch { /* live-graph publish is decorative — never block startup */ }
    // The brain keeps the session, under its project, so memories, summaries
    // and plans made in it link back to it. recordSession never throws.
    recordSession({
      id: "session-" + path.basename(this.file, ".jsonl"),
      code: this.code, file: this.file, kind, cwd: process.cwd(),
      projectId: "project-" + path.basename(dir), projectLabel: path.basename(process.cwd()) || process.cwd(),
    });
  }

  // The code to come back to this conversation with: omni --resume <code>.
  get code() {
    return sessionCode(this.file);
  }

  get totalTokens() {
    return this._cost.totalTokens;
  }

  // Size of the live conversation: prompt + completion of the most recent
  // request. Unlike totalTokens (cumulative spend), this is what counts
  // against the model's context window.
  get contextTokens() {
    return this._contextTokens;
  }

  setContextTokens(n) {
    if (Number.isFinite(n) && n >= 0) this._contextTokens = n;
  }

  // How many conversation messages the log holds right now (what a
  // {type:"rewind", keep} record counts in). Counted as records are written.
  get conversationLength() {
    return this._conversationLength || 0;
  }

  async append(record) {
    if (record?.type === "rewind" && Number.isInteger(record.keep)) this._conversationLength = Math.min(this.conversationLength, record.keep);
    else if (isConversationRecord(record)) this._conversationLength = this.conversationLength + 1;
    try {
      const stamped = deepRedact(storePictures({
        eventId: stableEventId(),
        schemaVersion: L0_SCHEMA_VERSION,
        ...record,
      }, this.file));
      // One write at a time, in the order the records came: callers don't all
      // wait, and a tool result must not land before its call.
      const file = this.file;
      const line = JSON.stringify(stamped) + "\n";
      const put = () => fs.promises.appendFile(file, line);
      const write = this._lastWrite ? this._lastWrite.then(put) : put(); // nothing waiting: write at once
      const settled = write.catch(() => {}).then(() => { if (this._lastWrite === settled) this._lastWrite = null; });
      this._lastWrite = settled; // a failed write doesn't stop the next
      await write;
      this._summarize(stamped); // after the log: it must not hide a log that can't be written
      // "session events -> L0 immutable conversation log" (NewPlanConversion.md)
      // — every captured record pulses the L0 node in the /neuralview map.
      publishActivity({ kind: "l0_event", eventType: record.type || "event" });
      return true;
    } catch (e) {
      // Was a silent no-op before (TODO #20). Atom extraction relies on this
      // log; a dropped record means later extraction silently misses context.
      // Surface the failure to stderr so the user has at least one signal
      // that the L0 log is incomplete, without changing the call site's
      // non-fatal contract (every tool result is wrapped in a try/catch
      // already; throwing here would just swap one failure mode for another).
      console.error(`[session.append] dropped ${record?.type || "event"}: ${e?.message || e}`);
      // Counted so a headless run can report that its log is incomplete.
      this.appendFailures = (this.appendFailures || 0) + 1;
      return false;
    }
  }

  // What is not done yet, one line each (the summary's "Left to do").
  leftToDo() {
    return this._summary?.left(projectTodos(process.cwd())) || [];
  }

  // <time>/summary.md: rewritten when a turn ends, and every 15 s while one
  // is running, so a killed session has one too.
  _summarize(record) {
    if (!this._summary) return;
    try {
      const ended = this._summary.feed(record);
      if (!ended && Date.now() - (this._summaryAt || 0) < 15_000) return;
      const text = this._summary.render({ todos: projectTodos(this._summary.cwd || process.cwd()) });
      if (!text) return;
      this._summaryAt = Date.now();
      atomicWriteFileSync(sessionSummaryPath(this.file), redactForModel(text));
    } catch { /* the log is what counts */ }
  }

  addCost(usage) {
    if (!usage) return;
    this._add(usage);
    const ctx = (usage.prompt_tokens || 0) + (usage.completion_tokens || 0);
    if (ctx > 0) this._contextTokens = ctx;
    const parent = typeof this._parent === "function" ? this._parent() : this._parent;
    if (parent && parent !== this) parent.addSideUsage?.(usage);
  }

  // Spend outside this conversation's own steps: a sub-agent, self_review,
  // a compaction summary. It counts toward the totals (and is shown apart as
  // sideTokens) but says nothing about how full this conversation is.
  addSideUsage(usage) {
    if (!usage) return;
    const before = this._cost.totalTokens;
    this._add(usage);
    this._cost.sideTokens += this._cost.totalTokens - before;
  }

  _add(usage) {
    const p = usage.prompt_tokens || 0;
    const c = usage.completion_tokens || 0;
    this._cost.promptTokens += p;
    this._cost.completionTokens += c;
    this._cost.totalTokens += usage.total_tokens || p + c;
    this._cost.cachedTokens += cachedPromptTokens(usage);
  }

  get cost() {
    return { ...emptyCost(), ...this._cost };
  }

  resetCost() {
    this._cost = emptyCost();
    this._contextTokens = 0;
  }

  // Find the most recent session file for the current cwd
  // Sessions for `cwd` you can go back to, newest first: conversations you
  // typed into, never sub-agent or self_review logs, never `exclude` (the
  // session running now, which is the newest file the moment Omni starts).
  static list({ cwd = process.cwd(), exclude = null, limit = 60 } = {}) {
    const dir = projectSessionsDir(cwd);
    const skip = exclude ? path.resolve(exclude).toLowerCase() : null;
    const out = [];
    for (const file of listSessionLogs(dir).reverse()) {
      if (skip && path.resolve(file).toLowerCase() === skip) continue;
      const info = describeSession(file);
      if (info.kind !== "main" || !info.prompts) continue;
      out.push(info);
      if (out.length >= limit) break;
    }
    return out;
  }

  static load(file) {
    const records = readSessionRecords(file, { pictures: true });
    return records.length ? { file, records } : null;
  }

  // The most recent session for the current cwd that you can resume.
  static async findLast({ exclude = null } = {}) {
    const [latest] = Session.list({ exclude, limit: 1 });
    return latest ? Session.load(latest.file) : null;
  }
}
