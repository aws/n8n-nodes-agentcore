# Quick Start — your first agent in ~5 minutes

This walks you from a fresh install to a working AI agent reply. You don't write
any agent or AWS infrastructure code: the node provisions the harness for you on
the first run. For the full feature reference see the [README](../README.md).

## Prerequisites (one-time)

1. **An n8n instance.** This is a
   [verified community node](https://n8n.io/integrations/amazon-bedrock-agentcore/),
   so it works on n8n Cloud as well as self-hosted n8n. To self-host, you can run
   n8n locally with `npx n8n`, with Docker, or on a cloud provider. See the
   [n8n self-hosting guide](https://docs.n8n.io/hosting/).
2. **An AWS account** with Amazon Bedrock + AgentCore access in a supported
   region (see the
   [AgentCore Regions documentation](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/agentcore-regions.html)).
3. **A Bedrock model enabled** — in the Bedrock console → **Model access**,
   enable an Anthropic Claude model (e.g. Claude Sonnet 4.6). *Skipping this is
   the #1 cause of "AccessDenied" on the first run.*
4. **AWS credentials** (access key + secret) for an IAM principal with the
   harness caller permissions, and an **execution role ARN** the harness assumes.
   See [IAM setup](../README.md#iam-setup). Trust policy:
   [`docs/iam-trust-policy.json`](./iam-trust-policy.json).

## Step 1 — Install the node

In the n8n editor, add a node, search for **Amazon Bedrock AgentCore**, and select
it; n8n installs it for you. You can also go to **Settings → Community Nodes →
Install** and enter `@aws/n8n-nodes-agentcore`. On n8n Cloud an instance owner
does this once. On self-hosted n8n, restart if prompted.

## Step 2 — Add the credential

**Credentials → New → Amazon Bedrock AgentCore API**:

| Field | Value |
|---|---|
| Access Key ID | your IAM access key |
| Secret Access Key | your IAM secret |
| Region | e.g. `us-west-2` |
| Execution Role ARN | `arn:aws:iam::<account>:role/<your-harness-execution-role>` |

Click **Test** → you should see **"Connection successful"**. Save.

> Leave **Network Mode** = Public for the quick start. (VPC is for private
> resource access — see the README.)

## Step 3 — Add the node and run

1. In a new workflow, add a **Manual Trigger**, then add the **Amazon Bedrock
   AgentCore** node after it.
2. Attach the credential you just created.
3. Fill in:

| Field | Value |
|---|---|
| Harness ARN | *(leave blank — this is what makes the node provision & reuse a harness for you)* |
| Agent Name | `my_first_agent` |
| Model Provider | `Amazon Bedrock` |
| Model ID | `global.anthropic.claude-sonnet-4-6` |
| System Prompt | `You are a helpful assistant. Keep answers to 2-3 sentences.` |
| Prompt | `In one short paragraph, what is Amazon Bedrock AgentCore?` |

You can also leave **Model ID** and **System Prompt** blank: new nodes then use
AgentCore's current recommended model and its managed, task-oriented system
prompt. A first run on a new Agent Name takes a few minutes while the harness is
created.

4. Click **Execute workflow** (or **Test step**).

**First run takes a few minutes** (about 4 in our testing) — the node is creating
the harness. Subsequent runs reuse it and return in a few seconds. That delay is
expected, not a hang.

## Step 4 — Read the output

You'll get JSON like:

```json
{
  "operation": "run",
  "agentName": "my_first_agent",
  "harnessId": "my_first_agent-abc1234567",
  "sessionId": "…",
  "sessionSource": "generated",
  "harness": {
    "status": "READY",
    "memory": { "mode": "managed", "arn": "arn:aws:bedrock-agentcore:…:memory/…" },
    "model": { "provider": "bedrock", "modelId": "global.anthropic.claude-sonnet-4-6" }
  },
  "response": "Amazon Bedrock AgentCore is …",
  "usage": { "inputTokens": 812, "outputTokens": 41 },
  "latencyMs": 4123
}
```

- `response` is the agent's answer.
- `harness.memory.mode: "managed"` means memory was auto-provisioned for you.
- `sessionSource: "generated"` means this run started a **new** conversation.

## Step 5 — Make it remember (multi-turn)

To continue a conversation across runs, set a **stable Session ID** and reuse it:

1. Set **Session ID** = `quickstart-session-1`.
2. Run with prompt: `My favorite color is teal. Remember it.`
3. Change only the prompt to `What's my favorite color?` and run again — keep the
   same Session ID.

The second run answers "teal", and the output shows
`sessionSource: "provided"`. (Leaving Session ID blank starts a fresh
conversation every run — that's the most common "it didn't remember" surprise.
See [memory & sessions](../README.md#memory--sessions) in the README.)

## Where to go next

- **Tools** — turn on **Add Tools**, then add a Code Interpreter, Browser, or remote MCP tool to the node.
- **Other models** — switch Model Provider to OpenAI / Gemini / LiteLLM (needs an
  API key ARN), or use Bedrock Mantle without a key.
- **Examples** — import any workflow from [`examples/`](../examples).
- **Full reference + troubleshooting** — the [README](../README.md).
