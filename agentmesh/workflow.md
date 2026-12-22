# ConfigZERO workflow in AgentMesh

The single agent in `README.md` already works. This file turns it into a **workflow**: an
orchestrator that passes each request through specialist agents, with one human checkpoint. It
matches the agent squad on the hackathon slides (Orchestrator, Intent, Risk, Rollout, Cleanup).

Before you start: the connector `configzero-release-control` must be submitted **and approved**
(README Step 3), and the knowledge collection `configzero-bfsi` must be ingested (README Step 4.5).

## The workflow

```
Trigger: chat message (staff request or incident)
   │
   ▼
1. Intent agent ──── tools: getRegions, getFlag, listFlags, getTransferLimits
   │  output: { flag, action, regions, value, isIncident, currentState }
   ▼
2. Risk agent ────── tools: none (knowledge only)
   │  output: { risk: low|medium|high, blastRadius, reason, confidence }
   │  confidence < 0.7  → stop, ask a human to clarify
   ▼
3. Human approval ── "Reply yes to apply" (skipped only when isIncident AND flag = instant-pay AND action = off)
   │  no → stop, log "rejected"
   ▼
4. Rollout agent ─── tools: switchFlag, setRegionAccess, setRollout, setTransferLimit
   │  rule: smallest change first; rollouts in steps 10 → 25 → 50
   ▼
5. Verify agent ──── tools: getRegions
   │  compares the result with step 1's intent; mismatch → report and recommend undo
   ▼
6. Audit agent ───── tools: getAuditTrail
      output: one-paragraph summary: outcome, regions, risk + reason, who approved, audit entry

Separate scheduled branch (daily, or "run cleanup" in chat):
7. Cleanup agent ─── tools: listFlags, getFlag
      output: list of stale flags (e.g. bank.legacy.netbanking-v1) with a retire recommendation.
      Never switches anything itself.
```

## Build it in AgentMesh (click path from README; names may differ slightly in your build)

1. **Agents → New agent**, five times, one per row below. Attach the ConfigZERO connector but
   enable only the listed tools. Attach knowledge `configzero-bfsi` to all of them.

   | Agent | Tools enabled | Instructions (short) |
   |---|---|---|
   | ConfigZERO · Intent | getRegions, getFlag, listFlags, getTransferLimits | Turn the request into JSON `{flag, action, regions, value, isIncident, currentState}`. Use only the 10 known flags and 6 regions. Never change anything. |
   | ConfigZERO · Risk | none | Score the change low/medium/high. Payments and transfer limits are high, one-region launches medium, banners low. Give a one-sentence reason and a confidence 0–1. |
   | ConfigZERO · Rollout | switchFlag, setRegionAccess, setRollout, setTransferLimit | Apply exactly the approved change, nothing else. Prefer one region over all; rollouts in steps of 10 → 25 → 50. |
   | ConfigZERO · Verify | getRegions | Check each region now matches the intent. Report per region. |
   | ConfigZERO · Audit + Cleanup | getAuditTrail, listFlags, getFlag | Summarise the change with its audit entry. On "cleanup", list stale flags and recommend retiring them; never switch flags. |

2. **Workflows (or Orchestrator) → New workflow** "ConfigZERO – Silent Architect":
   chain Intent → Risk → **Human approval / Wait for user** → Rollout → Verify → Audit.
   Add the two conditions: *confidence < 0.7 → end with a question*, and
   *isIncident and instant-pay off → skip approval*.
   If your AgentMesh has no workflow canvas, make one **orchestrator agent** instead, paste the
   prompt below as its instructions, and give it the other five as sub-agents or tools.
3. **Test → Golden set**: load `golden-set.json`. Expected: the incident prompt acts without
   approval; the loan, rollout and limit prompts stop at approval; "crypto trading" is refused at Intent.
4. **Save version** → **Deploy** (README Step 6).

## Prompt to paste into the Claude helper inside AgentMesh

Copy everything between the lines into the builder's Claude/Copilot chat. It asks Claude there to
set the workflow up with the screens it can see.

---
Help me build a multi-agent workflow in this AgentMesh workspace called "ConfigZERO – Silent Architect"
for Meridian Bank's six regional apps (GB, US, ZA, IN, AE, SG).

It uses the approved connector "configzero-release-control" (10 tools: getRegions, listFlags, getFlag,
switchFlag, setRegionAccess, setRollout, getTransferLimits, setTransferLimit, getAuditTrail, resetDemo)
and the knowledge collection "configzero-bfsi".

Steps, in order:
1. Intent agent (read-only tools: getRegions, getFlag, listFlags, getTransferLimits) turns the request into
   JSON {flag, action, regions, value, isIncident, currentState}. It refuses anything outside the 10 bank.* flags.
2. Risk agent (no tools) scores low/medium/high with a one-sentence reason and a confidence 0–1.
   If confidence < 0.7, stop and ask the user to clarify.
3. Human approval: show the planned change and the risk, and wait for "yes".
   Skip this only when isIncident is true AND the flag is bank.payments.instant-pay AND the action is "off".
4. Rollout agent (switchFlag, setRegionAccess, setRollout, setTransferLimit) applies only the approved change,
   smallest scope first, rollouts in steps 10 → 25 → 50.
5. Verify agent (getRegions) checks every region matches the intent and reports per region.
6. Audit agent (getAuditTrail) writes a short summary: outcome, regions, risk and reason, approver, audit entry.
Plus a scheduled Cleanup agent (listFlags, getFlag) that lists stale flags and recommends retiring them,
without switching anything.

Walk me through creating each agent and the workflow in this UI, step by step, and tell me which screen
and field each value goes into. Then help me run the golden set in golden-set.json.
---
