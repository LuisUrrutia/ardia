import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/mcp")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const { handleMcpRequest } = await import("../server/mcp-server");
        return handleMcpRequest(request);
      },
      POST: async ({ request }) => {
        const { handleMcpRequest } = await import("../server/mcp-server");
        return handleMcpRequest(request);
      },
      DELETE: async ({ request }) => {
        const { handleMcpRequest } = await import("../server/mcp-server");
        return handleMcpRequest(request);
      },
    },
  },
});
