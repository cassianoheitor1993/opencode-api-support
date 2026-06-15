import { jsonSchema, tool as aiTool, type ModelMessage, type Tool as AITool, type UIMessage } from "ai"
import type { ChatCompletionRequest, ChatMessage } from "./openai-types"

export function openAIMessagesToModelMessages(messages: ChatMessage[]): ModelMessage[] {
  const result: ModelMessage[] = []

  for (const msg of messages) {
    const content = extractContent(msg.content)

    if (msg.role === "system") {
      result.push({ role: "system", content })
      continue
    }

    if (msg.role === "user") {
      result.push({ role: "user", content })
      continue
    }

    if (msg.role === "assistant") {
      const assistantContent: Array<Record<string, unknown>> = []

      if (content) {
        assistantContent.push({ type: "text", text: content })
      }

      if (msg.tool_calls && msg.tool_calls.length > 0) {
        for (const tc of msg.tool_calls) {
          assistantContent.push({
            type: "tool-call",
            toolCallId: tc.id,
            toolName: tc.function.name,
            input: safeParseJSON(tc.function.arguments),
          })
        }
      }

      result.push({
        role: "assistant",
        content: assistantContent.length > 0 ? assistantContent : content,
      } as ModelMessage)
      continue
    }

    if (msg.role === "tool") {
      if (!msg.tool_call_id) continue

      result.push({
        role: "tool",
        content: [{ type: "tool-result", toolCallId: msg.tool_call_id, output: content }],
      } as unknown as ModelMessage)
    }
  }

  return result
}

export function openAIToolsToAITools(tools: ChatCompletionRequest["tools"]): Record<string, AITool> | undefined {
  if (!tools || tools.length === 0) return undefined

  const result: Record<string, AITool> = {}

  for (const t of tools) {
    try {
      const schema = jsonSchema(JSON.parse(JSON.stringify(t.function.parameters)))
      result[t.function.name] = aiTool({
        description: t.function.description ?? t.function.name,
        inputSchema: schema,
      })
    } catch {
      // skip invalid tool schemas
    }
  }

  return Object.keys(result).length > 0 ? result : undefined
}

function extractContent(content: ChatMessage["content"]): string {
  if (typeof content === "string") return content
  if (content === null || content === undefined) return ""
  if (Array.isArray(content)) {
    return content
      .filter((c): c is { type: "text"; text: string } => c.type === "text")
      .map((c) => c.text)
      .join("\n")
  }
  return String(content)
}

function safeParseJSON(json: string): unknown {
  try {
    return JSON.parse(json)
  } catch {
    return json
  }
}
