require('dotenv').config();
const fs = require('node:fs');
const readline = require('node:readline/promises');
const { stdin: input, stdout: output } = require('node:process');
const OpenAI = require('openai');

const Logger = require('./logger.js');
const {
  connectAllServers,
  callMcpTool,
  disconnectAllServers,
} = require('./mcp.js');

const SYSTEM_PROMPT =
  'You are a helpful AI assistant with access to external MCP tools. ' +
  'Use microsoft-learn__* tools for Microsoft/Azure documentation and code samples, ' +
  'and deepwiki__* tools for public GitHub repository documentation and questions. ' +
  'Do not include any reasoning, chain-of-thought, or <think> tags. ' +
  'Return tool calls when needed, or a clear, direct final answer.';

const MODEL = process.env.MODEL;
const MAX_TOOL_STEPS = Math.max(1, Number(process.env.MAX_TOOL_STEPS) || 8);
const MAX_TOOL_OUTPUT_CHARS = Math.max(500, Number(process.env.MAX_TOOL_OUTPUT_CHARS) || 12000);
const SAVE_SNAPSHOT = process.env.SAVE_SNAPSHOT !== 'false';
const SNAPSHOT_FILE = process.env.SNAPSHOT_FILE || './prompt.txt';

const messages = [{ role: 'system', content: SYSTEM_PROMPT }];
let rl = null;
let shuttingDown = false;

function createOpenAIClient() {
  if (!process.env.BASE_URL) {
    Logger.warn('BASE_URL is not set in .env; falling back to default OpenAI endpoint.');
  }
  if (!MODEL) {
    Logger.warn('MODEL is not set in .env; API calls may fail if model is required.');
  }

  return new OpenAI({
    baseURL: process.env.BASE_URL,
    apiKey: process.env.KEY || 'not-needed',
  });
}

const openai = createOpenAIClient();

function stripReasoningTags(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<thought>[\s\S]*?<\/thought>/gi, '')
    .replace(/<(?:think|thought)>[\s\S]*$/gi, '')
    .trim();
}

function toOpenAITools(mcpTools = []) {
  return mcpTools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
    },
  }));
}

function parseArguments(rawArgs) {
  if (rawArgs === undefined || rawArgs === null || rawArgs === '') {
    return { ok: true, value: {} };
  }
  if (typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
    return { ok: true, value: rawArgs };
  }
  if (typeof rawArgs === 'string') {
    try {
      const parsed = JSON.parse(rawArgs.trim());
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, error: 'Tool arguments must be a JSON object.' };
      }
      return { ok: true, value: parsed };
    } catch (err) {
      return { ok: false, error: `Invalid JSON arguments: ${err.message}` };
    }
  }
  return { ok: false, error: 'Unsupported tool arguments type.' };
}

function formatToolResult(result) {
  const payload = result?.content ?? result ?? { ok: true };
  const serialized = JSON.stringify(payload, null, 2);
  if (serialized.length <= MAX_TOOL_OUTPUT_CHARS) {
    return serialized;
  }
  return (
    serialized.slice(0, MAX_TOOL_OUTPUT_CHARS) +
    `\n... [truncated ${serialized.length - MAX_TOOL_OUTPUT_CHARS} chars]`
  );
}

function saveConversationSnapshot() {
  if (!SAVE_SNAPSHOT) return;
  try {
    fs.writeFileSync(SNAPSHOT_FILE, JSON.stringify(messages, null, 2), 'utf8');
  } catch (err) {
    Logger.error(`Failed to save ${SNAPSHOT_FILE}:`, err);
  }
}

async function executeToolCall(call) {
  const fnName = call?.function?.name;
  const parsed = parseArguments(call?.function?.arguments);

  if (!parsed.ok) {
    Logger.warn(`Invalid arguments for tool "${fnName}":`, parsed.error);
    return {
      role: 'tool',
      tool_call_id: call.id,
      content: JSON.stringify({ error: parsed.error }),
    };
  }

  Logger.info(`Chosen tool: ${fnName}`, parsed.value);

  try {
    const result = await callMcpTool(fnName, parsed.value);
    return {
      role: 'tool',
      tool_call_id: call.id,
      content: formatToolResult(result),
    };
  } catch (err) {
    Logger.error(`Tool execution failed (${fnName}):`, err);
    return {
      role: 'tool',
      tool_call_id: call.id,
      content: JSON.stringify({ error: err?.message || String(err) }),
    };
  }
}

async function runAgentTurn(tools) {
  for (let step = 1; step <= MAX_TOOL_STEPS; step += 1) {
    const payload = {
      model: MODEL,
      messages,
    };

    if (tools.length > 0) {
      payload.tools = tools;
      payload.tool_choice = 'auto';
    }

    let completion;
    try {
      completion = await openai.chat.completions.create(payload);
    } catch (error) {
      Logger.error('Error communicating with AI:', error);
      console.error('\nError communicating with AI:', error?.message || String(error), '\n');
      return;
    }

    const assistantMsg = completion?.choices?.[0]?.message;
    if (!assistantMsg) {
      Logger.warn('Empty assistant message received from model.');
      console.log('\nAI: (empty response)\n');
      return;
    }

    const toolCalls = Array.isArray(assistantMsg.tool_calls) ? assistantMsg.tool_calls : [];

    if (toolCalls.length === 0) {
      const cleanReply = stripReasoningTags(assistantMsg.content ?? '');
      messages.push({ role: 'assistant', content: cleanReply });
      saveConversationSnapshot();
      console.log(`\nAI: ${cleanReply}\n`);
      return;
    }

    messages.push({
      role: 'assistant',
      content: assistantMsg.content ? stripReasoningTags(assistantMsg.content) : null,
      tool_calls: toolCalls,
    });
    saveConversationSnapshot();

    const toolMessages = await Promise.all(toolCalls.map((call) => executeToolCall(call)));
    messages.push(...toolMessages);
    saveConversationSnapshot();
  }

  Logger.warn(`Stopped after reaching MAX_TOOL_STEPS (${MAX_TOOL_STEPS}).`);
  console.log(`\nAI: Stopped after ${MAX_TOOL_STEPS} tool steps to prevent an infinite loop.\n`);
}

async function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;

  if (rl) {
    rl.close();
    rl = null;
  }
  await disconnectAllServers();
  Logger.info('Program exited cleanly.');
  console.log('\nprogram exit !!');
  process.exit(exitCode);
}

process.on('SIGINT', () => {
  shutdown(0);
});

process.on('SIGTERM', () => {
  shutdown(0);
});

process.on('uncaughtException', (err) => {
  Logger.error('Uncaught Exception:', err);
  shutdown(1);
});

process.on('unhandledRejection', (reason) => {
  Logger.error('Unhandled Promise Rejection:', reason);
});

async function startChatLoop(tools) {
  rl = readline.createInterface({ input, output });

  while (!shuttingDown) {
    let prompt = '';
    try {
      prompt = await rl.question('Enter your prompt (type "q" to quit):> ');
    } catch {
      break;
    }

    const normalized = prompt.trim();
    if (!normalized) continue;

    if (['q', 'quit', 'exit'].includes(normalized.toLowerCase())) {
      await shutdown(0);
      return;
    }

    console.log('wait...');
    messages.push({ role: 'user', content: normalized });
    saveConversationSnapshot();

    await runAgentTurn(tools);
  }

  await shutdown(0);
}

async function start() {
  Logger.info('Starting local AI agent...');

  const { tools: mcpTools, connectedCount, totalServers } = await connectAllServers();
  const tools = toOpenAITools(mcpTools);

  Logger.info(
    `Loaded ${tools.length} tool(s) from ${connectedCount}/${totalServers} MCP server(s).`
  );

  await startChatLoop(tools);
}

start().catch((err) => {
  Logger.error('Fatal startup error:', err);
  shutdown(1);
});
