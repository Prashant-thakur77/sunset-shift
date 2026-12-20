/**
 * The Omega durable-run parts the crew uses. Only `packages/core` depends on `@future-agi/omega-core`,
 * so the crew imports them from here.
 */
export {
  type AgentSpec,
  AnthropicMessagesProvider,
  DurableRunController,
  type DurableRunRecord,
  DurableRunWorker,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  tool,
} from "@future-agi/omega-core";
