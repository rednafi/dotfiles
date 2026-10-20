/**
 * /x-goal — Claude Code style completion loop.
 *
 *   /x-goal <condition>   set a goal (replaces any active one) and start working on it
 *   /x-goal               show status
 *   /x-goal clear         remove the goal (aliases: stop, off, reset, none, cancel)
 *
 * After every agent run, a separate small model judges the condition against the
 * transcript. "not_met" → the reason is fed back and another run starts; "met" or
 * "impossible" → the goal clears. The evaluator has no tools: it only sees what the
 * working model surfaced in the conversation.
 *
 * Env:
 *   PI_GOAL_MODEL       evaluator as "provider/model-id" (default: claude-haiku-5-5, else the session model)
 *   PI_GOAL_MAX_TURNS   hard cap on evaluated runs per goal (default 100, 0 = unlimited)
 */
import type { Message } from "@earendil-works/pi-ai";
import { uuidv7 } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { serializeConversation } from "@earendil-works/pi-coding-agent";

const ENTRY_TYPE = "x-goal";
const MESSAGE_TYPE = "x-goal";
const MAX_CONDITION_CHARS = 4000;
const MAX_TRANSCRIPT_CHARS = 150_000;
const STALL_RUNS = 3;
const CLEAR_ALIASES = new Set(["clear", "stop", "off", "reset", "none", "cancel"]);
const HAIKU_FALLBACKS: [string, string][] = [["anthropic", "claude-haiku-5-5"]];

type Verdict = { status: "met" | "not_met" | "impossible"; reason: string };

type Goal = {
  condition: string;
  startedAt: number;
  turns: number;
  tokens: number;
  evalTokens: number;
  lastReason?: string;
  // Consecutive runs with no tool use; evaluation halts at STALL_RUNS until the user prompts.
  idleRuns: number;
  halted?: string;
};

type Finished = Goal & { outcome: "achieved" | "impossible"; endedAt: number };

type Entry =
  | { kind: "set"; condition: string }
  | { kind: "clear" }
  | { kind: "done"; outcome: Finished["outcome"]; reason: string };

const EVALUATOR_PROMPT = `You judge whether a coding agent has satisfied a completion condition.

You receive the condition and the conversation transcript. You cannot run commands or read files: judge only from evidence that appears in the transcript (tool output, test results, file contents, exit codes). Claims by the agent without supporting output are weak evidence. If the condition contains a turn or time limit, judge it from the transcript too.

Reply with ONLY a JSON object, no prose, no code fence:
{"status": "met" | "not_met" | "impossible", "reason": "<one or two sentences>"}

- "met": the transcript demonstrates every part of the condition holds.
- "not_met": not yet demonstrated. The reason must say concretely what is missing or what to do next; it is sent to the agent as guidance.
- "impossible": the condition can never be satisfied (contradictory, depends on something unavailable, or a stated limit is exhausted). Use sparingly.`;

function fmtDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

function fmtTokens(n: number): string {
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`;
}

function parseVerdict(text: string): Verdict {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) throw new Error(`evaluator returned no JSON: ${text.slice(0, 200)}`);
  const raw = JSON.parse(match[0]) as { status?: string; reason?: string };
  const status = raw.status === "met" || raw.status === "impossible" ? raw.status : "not_met";
  return { status, reason: (raw.reason ?? "").trim() || "no reason given" };
}

export default function (pi: ExtensionAPI) {
  let goal: Goal | undefined;
  let finished: Finished | undefined;
  let toolCallsThisRun = 0;

  const maxTurns = Number(process.env.PI_GOAL_MAX_TURNS ?? 100) || 0;

  function newGoal(condition: string): Goal {
    return { condition, startedAt: Date.now(), turns: 0, tokens: 0, evalTokens: 0, idleRuns: 0 };
  }

  function updateStatus(ctx: ExtensionContext) {
    if (!goal) return ctx.ui.setStatus("x-goal", undefined);
    const state = goal.halted ? "paused" : "active";
    ctx.ui.setStatus("x-goal", `◎ goal ${state} · ${fmtDuration(Date.now() - goal.startedAt)} · ${goal.turns} turns`);
  }

  function clearGoal(ctx: ExtensionContext) {
    goal = undefined;
    pi.appendEntry<Entry>(ENTRY_TYPE, { kind: "clear" });
    updateStatus(ctx);
  }

  function finish(ctx: ExtensionContext, outcome: Finished["outcome"], reason: string) {
    if (!goal) return;
    finished = { ...goal, lastReason: reason, outcome, endedAt: Date.now() };
    goal = undefined;
    pi.appendEntry<Entry>(ENTRY_TYPE, { kind: "done", outcome, reason });
    updateStatus(ctx);
  }

  function halt(ctx: ExtensionContext, why: string) {
    if (!goal) return;
    goal.halted = why;
    updateStatus(ctx);
    ctx.ui.notify(`Goal paused: ${why}. Send a prompt to resume evaluation, or /x-goal clear.`, "warning");
  }

  function resolveEvaluator(ctx: ExtensionContext) {
    const configured = process.env.PI_GOAL_MODEL;
    if (configured) {
      const slash = configured.indexOf("/");
      const model = slash > 0 ? ctx.modelRegistry.find(configured.slice(0, slash), configured.slice(slash + 1)) : undefined;
      if (!model) throw new Error(`PI_GOAL_MODEL=${configured} not found (expected provider/model-id)`);
      return model;
    }
    for (const [provider, id] of HAIKU_FALLBACKS) {
      const model = ctx.modelRegistry.find(provider, id);
      if (model && ctx.modelRegistry.hasConfiguredAuth(model)) return model;
    }
    if (!ctx.model) throw new Error("no evaluator model available");
    return ctx.model;
  }

  async function evaluate(ctx: ExtensionContext, condition: string, messages: Message[]): Promise<Verdict> {
    const model = resolveEvaluator(ctx);
    let transcript = serializeConversation(messages.filter((m) => (m.role as string) !== "system"));
    if (transcript.length > MAX_TRANSCRIPT_CHARS) {
      transcript = `[earlier transcript truncated]\n…${transcript.slice(-MAX_TRANSCRIPT_CHARS)}`;
    }
    const response = await ctx.modelRegistry.complete(
      model,
      {
        systemPrompt: EVALUATOR_PROMPT,
        messages: [
          {
            role: "user",
            content: [{ type: "text", text: `## Condition\n\n${condition}\n\n## Transcript\n\n${transcript}` }],
            timestamp: Date.now(),
          },
        ],
      },
      { signal: ctx.signal, cacheRetention: "none", sessionId: uuidv7() },
    );
    if (response.stopReason === "error" || response.stopReason === "aborted") {
      throw new Error(response.errorMessage ?? `evaluator ${response.stopReason}`);
    }
    if (goal) goal.evalTokens += response.usage?.totalTokens ?? 0;
    const text = response.content
      .filter((c): c is { type: "text"; text: string } => c.type === "text")
      .map((c) => c.text)
      .join("\n");
    return parseVerdict(text);
  }

  function describe(g: Goal | Finished, now: number): string {
    const end = "endedAt" in g ? g.endedAt : now;
    return [
      `Condition: ${g.condition}`,
      `Running:   ${fmtDuration(end - g.startedAt)} · ${g.turns} turns evaluated`,
      `Tokens:    ${fmtTokens(g.tokens)} work + ${fmtTokens(g.evalTokens)} evaluator`,
      ...(g.lastReason ? [`Last:      ${g.lastReason}`] : []),
    ].join("\n");
  }

  pi.registerCommand("x-goal", {
    description: "Keep working until a condition is met: /x-goal <condition> | /x-goal | /x-goal clear",
    getArgumentCompletions: (prefix) =>
      "clear".startsWith(prefix) && prefix.length > 0 ? [{ value: "clear", label: "clear" }] : null,
    handler: async (args, ctx) => {
      const arg = args.trim();

      if (!arg) {
        if (goal) {
          const head = goal.halted ? `◎ Goal paused (${goal.halted})` : "◎ Goal active";
          ctx.ui.notify(`${head}\n${describe(goal, Date.now())}`, "info");
        } else if (finished) {
          ctx.ui.notify(`No active goal. Last goal ${finished.outcome}:\n${describe(finished, Date.now())}`, "info");
        } else {
          ctx.ui.notify("No goal set. Usage: /x-goal <condition>", "info");
        }
        return;
      }

      if (CLEAR_ALIASES.has(arg.toLowerCase())) {
        if (!goal) return ctx.ui.notify("No goal set", "info");
        const condition = goal.condition;
        clearGoal(ctx);
        ctx.ui.notify(`Goal cleared: ${condition}`, "info");
        return;
      }

      if (arg.length > MAX_CONDITION_CHARS) {
        ctx.ui.notify(`Goal condition is ${arg.length} chars; max is ${MAX_CONDITION_CHARS}`, "error");
        return;
      }

      goal = newGoal(arg);
      finished = undefined;
      toolCallsThisRun = 0;
      pi.appendEntry<Entry>(ENTRY_TYPE, { kind: "set", condition: arg });
      updateStatus(ctx);

      const directive = `Goal: ${arg}\n\nWork toward this until it holds. Prove each part with tool output (tests, builds, file checks) so it is visible in the conversation.`;
      if (ctx.isIdle()) pi.sendUserMessage(directive);
      else pi.sendUserMessage(directive, { deliverAs: "followUp" });

      // Print/json modes dispose the runtime once the command returns, so hold it until the loop ends.
      if (ctx.mode === "print" || ctx.mode === "json") {
        for (let i = 0; i < 200 && ctx.isIdle(); i++) await new Promise((r) => setTimeout(r, 10));
        await ctx.waitForIdle();
      }
    },
  });

  pi.on("session_start", async (_event, ctx) => {
    goal = undefined;
    finished = undefined;
    // Restore a goal that was still active; counters, timer and token baseline reset.
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type !== "custom" || entry.customType !== ENTRY_TYPE) continue;
      const data = entry.data as Entry;
      goal = data.kind === "set" ? newGoal(data.condition) : undefined;
    }
    updateStatus(ctx);
    if (goal && ctx.hasUI) ctx.ui.notify(`Goal restored: ${goal.condition}`, "info");
  });

  pi.on("before_agent_start", async (event) => {
    // A user prompt lifts a stall/abort pause and resets the no-progress counter.
    if (goal && event.messageType === "user") {
      goal.halted = undefined;
      goal.idleRuns = 0;
    }
  });

  pi.on("tool_execution_start", async () => {
    toolCallsThisRun++;
  });

  pi.on("message_end", async (event) => {
    const msg = event.message as { role?: string; usage?: { totalTokens?: number } };
    if (goal && msg.role === "assistant") goal.tokens += msg.usage?.totalTokens ?? 0;
  });

  pi.on("agent_before_settle", async (event, ctx) => {
    if (!goal || goal.halted) return;
    const usedTools = toolCallsThisRun > 0;
    toolCallsThisRun = 0;

    if (event.outcome === "aborted") return halt(ctx, "interrupted");
    if (event.outcome === "error") return halt(ctx, "the last turn failed");

    goal.idleRuns = usedTools ? 0 : goal.idleRuns + 1;
    if (goal.idleRuns >= STALL_RUNS) return halt(ctx, `no tool use for ${STALL_RUNS} turns in a row`);

    let verdict: Verdict;
    try {
      verdict = await evaluate(ctx, goal.condition, event.context.llmMessages);
    } catch (err) {
      return halt(ctx, `evaluator failed (${err instanceof Error ? err.message : String(err)})`);
    }
    if (!goal) return; // cleared while the evaluator ran
    goal.turns++;
    goal.lastReason = verdict.reason;

    if (verdict.status === "met") {
      finish(ctx, "achieved", verdict.reason);
      ctx.ui.notify(`◎ Goal achieved: ${verdict.reason}`, "info");
      return;
    }
    if (verdict.status === "impossible") {
      finish(ctx, "impossible", verdict.reason);
      ctx.ui.notify(`◎ Goal failed (judged impossible): ${verdict.reason}`, "error");
      return;
    }
    if (maxTurns > 0 && goal.turns >= maxTurns) return halt(ctx, `reached PI_GOAL_MAX_TURNS=${maxTurns}`);

    updateStatus(ctx);
    return {
      continue: true,
      entries: [
        {
          type: "custom_message",
          customType: MESSAGE_TYPE,
          display: true,
          content: `◎ Goal not yet met (turn ${goal.turns}): ${verdict.reason}\n\nKeep working toward the goal: ${goal.condition}`,
          details: { verdict },
        },
      ],
    };
  });
}
