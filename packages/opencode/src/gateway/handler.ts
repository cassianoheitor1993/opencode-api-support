import { generateText, streamText, type LanguageModel } from "ai"
import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import { Effect, Stream } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/unstable/http"
import type { HttpServerRequest } from "effect/unstable/http"
import { ModelsDev } from "@opencode-ai/core/models-dev"
import type { ChatCompletionRequest } from "./openai-types"
import { openAIMessagesToModelMessages, openAIToolsToAITools } from "./adapter"

function makeId(prefix: string): string {
  return prefix + crypto.randomUUID().replace(/-/g, "").slice(0, 29)
}

function json(body: unknown, status = 200) {
  return HttpServerResponse.jsonUnsafe(body, { status })
}

function sse(stream: Stream.Stream<Uint8Array, unknown>) {
  return HttpServerResponse.stream(stream, {
    contentType: "text/event-stream",
    headers: {
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
      "X-Content-Type-Options": "nosniff",
    },
  })
}

function finishReason(reason: string | undefined): string {
  switch (reason) {
    case "stop":
    case "length":
    case "tool-calls":
    case "content-filter":
      return reason
    default:
      return "stop"
  }
}

function loadAuthKeys(): Record<string, string> {
  const keys: Record<string, string> = {}
  try {
    const authPath = `${process.env.HOME}/.local/share/opencode/auth.json`
    const text = require("fs").readFileSync(authPath, "utf-8")
    const data = JSON.parse(text)
    for (const [pid, info] of Object.entries(data)) {
      if (info && typeof info === "object") {
        const v = info as Record<string, unknown>
        if (typeof v.key === "string") keys[pid] = v.key
        else if (typeof v.apiKey === "string") keys[pid] = v.apiKey
        else if (typeof v.token === "string") keys[pid] = v.token
      }
    }
  } catch {
    // no auth file, use env vars only
  }
  return keys
}

function getApiKey(providerID: string, authKeys: Record<string, string>): string {
  return (
    process.env[`${providerID.toUpperCase()}_API_KEY`] ??
    authKeys[providerID] ??
    ""
  )
}

function buildLanguageModel(
  catalog: Record<string, Record<string, unknown>>,
  providerID: string,
  modelID: string,
  authKeys: Record<string, string>,
): LanguageModel | null {
  const provider = catalog[providerID] as Record<string, unknown> | undefined
  if (!provider) return null

  const models = provider.models as Record<string, Record<string, unknown>> | undefined
  const model = models?.[modelID]
  if (!model) return null

  const modelProvider = model.provider as Record<string, unknown> | undefined
  const baseURL = (modelProvider?.api ?? provider.api) as string | undefined
  if (!baseURL) return null

  const apiKey = getApiKey(providerID, authKeys)

  try {
    const sdk = createOpenAICompatible({
      name: providerID,
      apiKey: apiKey || "no-key",
      baseURL,
    })
    return sdk.languageModel(modelID) as LanguageModel
  } catch {
    return null
  }
}

export const gatewayRoutes = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const modelsDev = yield* ModelsDev.Service
    const catalog = yield* modelsDev.get()
    const authKeys = loadAuthKeys()

    const chatCompletions = Effect.fn("Gateway.chatCompletions")(function* (request: HttpServerRequest.HttpServerRequest) {
      const body = yield* Effect.orDie(request.text)

      let input: ChatCompletionRequest
      try {
        input = JSON.parse(body)
      } catch {
        return json({ error: { message: "Invalid JSON body", type: "invalid_request_error" } }, 400)
      }

      if (!input.model || !input.messages) {
        return json({ error: { message: "model and messages are required", type: "invalid_request_error" } }, 400)
      }

      const [providerID, ...rest] = input.model.split("/")
      const modelID = rest.join("/")

      const language = buildLanguageModel(
        catalog as Record<string, Record<string, unknown>>,
        providerID,
        modelID,
        authKeys,
      )

      if (!language) {
        return json({ error: { message: `Model not found: ${input.model}`, type: "invalid_request_error" } }, 404)
      }

      const messages = openAIMessagesToModelMessages(input.messages)
      const tools = openAIToolsToAITools(input.tools)
      const requestId = makeId("chatcmpl-")
      const created = Math.floor(Date.now() / 1000)

      if (input.stream) {
        return yield* runStream(input, requestId, created, language, messages, tools)
      }
      return yield* runSync(input, requestId, created, language, messages, tools)
    })

    const listModels = Effect.fn("Gateway.listModels")(function* () {
      const models: Array<{ id: string; object: "model"; created: number; owned_by: string }> = []
      const created = Math.floor(Date.now() / 1000)

      for (const [pid, p] of Object.entries(catalog)) {
        const provider = p as Record<string, unknown>
        const providerModels = provider.models as Record<string, unknown> | undefined
        if (!providerModels) continue
        for (const [mid, m] of Object.entries(providerModels)) {
          const model = m as Record<string, unknown>
          if (model.status === "deprecated") continue
          models.push({ id: `${pid}/${mid}`, object: "model", created, owned_by: pid })
        }
      }

      return json({ object: "list", data: models })
    })

    yield* router.add("POST", "/v1/chat/completions", chatCompletions)
    yield* router.add("GET", "/v1/models", listModels)
    yield* router.add("GET", "/v1/models/:modelId", listModels)
  }),
).pipe()

function runSync(
  req: ChatCompletionRequest,
  requestId: string,
  created: number,
  language: LanguageModel,
  messages: ReturnType<typeof openAIMessagesToModelMessages>,
  tools: ReturnType<typeof openAIToolsToAITools>,
) {
  return Effect.gen(function* () {
    const result = yield* Effect.tryPromise({
      try: () =>
        generateText({
          model: language,
          messages,
          temperature: req.temperature,
          maxOutputTokens: req.max_tokens,
          topP: req.top_p,
          tools,
          toolChoice: tools ? ((req.tool_choice ?? "auto") as "auto" | "none" | "required") : undefined,
        } as Parameters<typeof generateText>[0]),
      catch: (err: unknown) => Effect.die(String(err)),
    })

    const raw = result as unknown as Record<string, unknown>
    const toolCalls = raw.toolCalls as Array<{ toolCallId: string; toolName: string; input: unknown }> | undefined
    const formattedCalls = toolCalls?.map((tc) => ({
      id: tc.toolCallId,
      type: "function" as const,
      function: { name: tc.toolName, arguments: JSON.stringify(tc.input) },
    }))
    const text = (raw.text || raw.reasoningText || raw.reasoning) as string | undefined
    const usage = raw.usage as Record<string, number> | undefined

    return json({
      id: requestId,
      object: "chat.completion",
      created,
      model: req.model,
      choices: [{
        index: 0,
        message: {
          role: "assistant",
          content: text || null,
          ...(formattedCalls?.length ? { tool_calls: formattedCalls } : {}),
        },
        finish_reason: finishReason(raw.finishReason as string),
      }],
      usage: {
        prompt_tokens: usage?.inputTokens ?? 0,
        completion_tokens: usage?.outputTokens ?? 0,
        total_tokens: (usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0),
      },
    })
  }).pipe(
    Effect.catch((err: unknown) =>
      Effect.succeed(json({ error: { message: String(err), type: "api_error" } }, 500)),
    ),
  )
}

function runStream(
  req: ChatCompletionRequest,
  requestId: string,
  created: number,
  language: LanguageModel,
  messages: ReturnType<typeof openAIMessagesToModelMessages>,
  tools: ReturnType<typeof openAIToolsToAITools>,
) {
  return Effect.gen(function* () {
    const result = streamText({
      model: language,
      messages,
      temperature: req.temperature,
      maxOutputTokens: req.max_tokens,
      topP: req.top_p,
      tools,
      toolChoice: tools ? ((req.tool_choice ?? "auto") as "auto" | "none" | "required") : undefined,
    } as Parameters<typeof streamText>[0])

    const fullStream = (result as unknown as Record<string, unknown>).fullStream as ReadableStream<unknown> | undefined
    if (!fullStream) {
      return json({ error: { message: "Stream not available", type: "api_error" } }, 500)
    }

    const out = fullStream.pipeThrough(
      new TransformStream({
        transform(chunk: unknown, ctrl) {
          const data = formatSSE(chunk, requestId, created, req.model)
          if (data) ctrl.enqueue(new TextEncoder().encode(data))
        },
        flush(ctrl) {
          ctrl.enqueue(new TextEncoder().encode("data: [DONE]\n\n"))
        },
      }),
    )

    return sse(Stream.fromReadableStream({
      evaluate: () => out,
      onError: () => new Error("Stream error"),
    }))
  }).pipe(
    Effect.catch((err: unknown) =>
      Effect.succeed(json({ error: { message: String(err), type: "api_error" } }, 500)),
    ),
  )
}

function formatSSE(chunk: unknown, id: string, created: number, model: string): string | null {
  const c = chunk as Record<string, unknown>

  if (c.type === "text-delta") {
    return `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: { content: c.text }, finish_reason: null }] })}\n\n`
  }
  if (c.type === "tool-call") {
    const tc = c as { toolCallId: string; toolName: string; input: unknown }
    return `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: tc.toolCallId, type: "function", function: { name: tc.toolName, arguments: JSON.stringify(tc.input) } }] }, finish_reason: null }] })}\n\n`
  }
  if (c.type === "finish-step" || c.type === "finish") {
    const fs = c as { finishReason: string }
    return `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: {}, finish_reason: finishReason(fs.finishReason) }] })}\n\n`
  }
  return null
}
