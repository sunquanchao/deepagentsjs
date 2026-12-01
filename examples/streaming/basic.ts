/**
 * Streaming Example: Basic Subgraph Streaming
 *
 * Demonstrates how to enable subgraph streaming to receive events from
 * both the main agent and subagent execution. This is the simplest
 * streaming setup for deep agents.
 *
 * Run:
 *   ANTHROPIC_API_KEY="..." bun ./examples/streaming/basic.ts
 */
import { createDeepAgent } from "deepagents";

const agent = createDeepAgent({
  // Allow overriding the model via env (e.g. an Anthropic-compatible endpoint
  // that only serves its own model names).
  ...(process.env.DEEPAGENTS_MODEL ? { model: process.env.DEEPAGENTS_MODEL } : {}),
  systemPrompt: "You are a helpful research assistant",
  subagents: [
    {
      name: "researcher",
      description: "Researches a topic in depth",
      systemPrompt: "You are a thorough researcher.",
    },
  ],
});

for await (const [namespace, chunk] of await agent.stream(
  {
    messages: [
      {
        role: "user",
        content:
          "Use the researcher subagent via the task tool to research quantum computing advances, then summarize its findings.",
      },
    ],
  },
  {
    streamMode: "updates",
    subgraphs: true,
  },
)) {
  if (namespace.length > 0) {
    // Subagent event — namespace identifies the source
    console.log(`[subagent: ${namespace.join("|")}]`);
  } else {
    // Main agent event
    console.log("[main agent]");
  }
  console.log(chunk);
}
