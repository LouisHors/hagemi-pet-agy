// Stdio JSON-RPC 2.0 MCP server for Hagemi Pet. Never write non-JSON-RPC logs to stdout.
import { createInterface } from 'node:readline';
import { createMcpHandler } from './handlers.mjs';

const handle = createMcpHandler();
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', async line => {
  const trimmed = line.trim();
  if (trimmed === '') return;
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`);
    return;
  }

  try {
    const response = await handle(message);
    if (response !== null && response !== undefined) {
      process.stdout.write(`${JSON.stringify(response)}\n`);
    }
  } catch (error) {
    process.stderr.write(`[hagemi-mcp] ${error?.stack || error?.message || error}\n`);
    if (Object.hasOwn(message, 'id') && message.id !== undefined) {
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: 'Internal error' } })}\n`,
      );
    }
  }
});

rl.on('close', () => {
  process.exit(0);
});
