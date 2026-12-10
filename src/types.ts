export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, string>;
}

export type Message =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[] }
  | { role: "tool"; content: string; toolCallId: string; name: string };

export interface ToolSpec {
  name: string;
  description: string;
  params: Record<string, string>;
  /** Ferramenta que altera dados. Vira atributo no span. */
  mutates: boolean;
}

export interface ChatResult {
  content: string;
  toolCalls: ToolCall[];
  inputTokens: number;
  outputTokens: number;
  finishReason: "stop" | "tool_calls";
}

export interface ChatModel {
  provider: string;
  model: string;
  chat(messages: Message[], tools: ToolSpec[]): Promise<ChatResult>;
}
