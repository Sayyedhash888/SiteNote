import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { privateHeaders, readBytes, reply } from './worker-http.js';

export async function mcpHttp(request, makeServer) {
  if (request.method !== 'POST') return reply(null, 405, { Allow: 'POST' });
  const body = await readBytes(request, 16 * 1024, 'The MCP request is too large.');
  const server = makeServer();
  try {
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
    await server.connect(transport);
    const response = await transport.handleRequest(new Request(request, { body }));
    const headers = new Headers(response.headers);
    for (const [name, value] of Object.entries(privateHeaders)) headers.set(name, value);
    return new Response(response.body, { status: response.status, headers });
  } finally { await server.close(); }
}
