// OpenAI-compatible API types (Phase 1 - simple interfaces)

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool"
  content: string | null | Array<{ type: "text"; text: string }>
  name?: string
  tool_call_id?: string
  tool_calls?: Array<{
    id: string
    type: "function"
    function: { name: string; arguments: string }
  }>
}

export interface ToolDef {
  type: "function"
  function: {
    name: string
    description?: string
    parameters: Record<string, unknown>
  }
}

export interface ChatCompletionRequest {
  model: string
  messages: ChatMessage[]
  temperature?: number
  max_tokens?: number
  stream?: boolean
  tools?: ToolDef[]
  tool_choice?: "auto" | "none" | "required" | { type: "function"; function: { name: string } }
  top_p?: number
  stop?: string | string[]
  user?: string
}

export interface ChatChoice {
  index: number
  message: {
    role: "assistant"
    content: string | null
    tool_calls?: Array<{
      id: string
      type: "function"
      function: { name: string; arguments: string }
    }>
  }
  finish_reason: string
}

export interface UsageInfo {
  prompt_tokens: number
  completion_tokens: number
  total_tokens: number
}

export interface ChatCompletionResponse {
  id: string
  object: "chat.completion"
  created: number
  model: string
  choices: ChatChoice[]
  usage?: UsageInfo
}

export interface ModelObject {
  id: string
  object: "model"
  created: number
  owned_by: string
}

export interface ModelList {
  object: "list"
  data: ModelObject[]
}
