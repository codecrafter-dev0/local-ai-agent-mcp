const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const {
  StreamableHTTPClientTransport,
} = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const Logger = require('./logger.js');

// Free, no-authentication remote MCP servers (Streamable HTTP)
const MCP_SERVERS = [
  {
    name: 'microsoft-learn',
    url:
      process.env.MICROSOFT_MCP_URL ||
      process.env.MCP_SERVER_URL ||
      'https://learn.microsoft.com/api/mcp',
    description: 'Official Microsoft Learn documentation and code samples',
  },
  {
    name: 'deepwiki',
    url: process.env.DEEPWIKI_MCP_URL || 'https://mcp.deepwiki.com/mcp',
    description: 'Wiki structure, docs, and Q&A for public GitHub repositories',
  },
];

// Active connections keyed by server name: Map<string, { name, url, client }>
const connections = new Map();

// Tool lookup table keyed by exposed name: Map<string, { serverName, originalName }>
const toolRegistry = new Map();

function buildExposedToolName(serverName, originalName) {
  const raw = `${serverName}__${originalName}`;
  const sanitized = raw.replace(/[^a-zA-Z0-9_-]/g, '_');
  return sanitized.slice(0, 64);
}

function registerServerTools(serverName, rawTools = []) {
  // Remove stale entries for this server before re-registering
  for (const [exposedName, entry] of toolRegistry.entries()) {
    if (entry.serverName === serverName) {
      toolRegistry.delete(exposedName);
    }
  }

  return rawTools
    .filter((tool) => tool && typeof tool.name === 'string')
    .map((tool) => {
      const exposedName = buildExposedToolName(serverName, tool.name);
      toolRegistry.set(exposedName, { serverName, originalName: tool.name });
      return {
        name: exposedName,
        originalName: tool.name,
        serverName,
        description: `[${serverName}] ${tool.description || tool.name}`,
        inputSchema: tool.inputSchema || { type: 'object', properties: {} },
      };
    });
}

async function connectServer(server) {
  const existing = connections.get(server.name);
  if (existing?.client) {
    const response = await existing.client.listTools();
    const rawTools = Array.isArray(response?.tools) ? response.tools : [];
    return registerServerTools(server.name, rawTools);
  }

  Logger.info(`Connecting to MCP server "${server.name}"...`, server.url);

  const client = new Client({
    name: 'local-ai-agent-mcp',
    version: '1.1.0',
  });

  const transport = new StreamableHTTPClientTransport(new URL(server.url));
  await client.connect(transport);

  connections.set(server.name, { name: server.name, url: server.url, client });

  const response = await client.listTools();
  const rawTools = Array.isArray(response?.tools) ? response.tools : [];
  const registered = registerServerTools(server.name, rawTools);

  Logger.info(
    `MCP server "${server.name}" connected (${registered.length} tool(s)):`,
    registered.map((tool) => tool.name)
  );

  return registered;
}

async function connectAllServers() {
  const results = await Promise.allSettled(
    MCP_SERVERS.map((server) => connectServer(server))
  );

  const tools = [];
  let connectedCount = 0;

  results.forEach((result, index) => {
    const server = MCP_SERVERS[index];
    if (result.status === 'fulfilled') {
      connectedCount += 1;
      tools.push(...result.value);
    } else {
      connections.delete(server.name);
      Logger.error(`MCP server "${server.name}" connection failed:`, result.reason);
    }
  });

  return { tools, connectedCount, totalServers: MCP_SERVERS.length };
}

async function callMcpTool(exposedName, args = {}) {
  const entry = toolRegistry.get(exposedName);
  if (!entry) {
    const err = new Error(`Unknown MCP tool: "${exposedName}"`);
    Logger.error('MCP tool call aborted:', err);
    throw err;
  }

  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    const err = new Error(`MCP tool "${exposedName}" requires a JSON object as arguments`);
    Logger.error('MCP tool call aborted:', err);
    throw err;
  }

  let connection = connections.get(entry.serverName);
  if (!connection?.client) {
    const server = MCP_SERVERS.find((s) => s.name === entry.serverName);
    if (!server) {
      throw new Error(`MCP server config not found for "${entry.serverName}"`);
    }
    Logger.warn(`MCP server "${entry.serverName}" not connected; reconnecting...`);
    await connectServer(server);
    connection = connections.get(entry.serverName);
  }

  Logger.tool(exposedName, args);
  const startTime = Date.now();

  try {
    const result = await connection.client.callTool({
      name: entry.originalName,
      arguments: args,
    });

    Logger.info('MCP tool completed:', {
      server: entry.serverName,
      tool: entry.originalName,
      durationMs: Date.now() - startTime,
    });

    return result;
  } catch (error) {
    Logger.error('MCP tool failed:', {
      server: entry.serverName,
      tool: entry.originalName,
      durationMs: Date.now() - startTime,
      error: error.message || String(error),
    });
    throw error;
  }
}

async function disconnectAllServers() {
  const active = Array.from(connections.values());
  connections.clear();
  toolRegistry.clear();

  await Promise.allSettled(
    active.map(async ({ name, client }) => {
      try {
        await client.close();
        Logger.info(`MCP server "${name}" disconnected`);
      } catch (error) {
        Logger.error(`Error disconnecting MCP server "${name}":`, error);
      }
    })
  );
}

module.exports = {
  MCP_SERVERS,
  connectAllServers,
  callMcpTool,
  disconnectAllServers,
};
