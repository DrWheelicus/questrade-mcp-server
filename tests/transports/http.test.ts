import { request } from "node:http";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { TokenManager } from "@/auth/token-manager.js";
import { createServer } from "@/server.js";
import { startHttp } from "@/transports/http.js";

async function getFreePort(): Promise<number> {
  const probe = createNetServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

describe("startHttp", () => {
  let baseUrl: string;
  let shutdown: () => void;

  beforeEach(async () => {
    vi.spyOn(TokenManager.prototype, "initialize").mockResolvedValue();
    // Capture the signal handler so the test can stop the server without a real signal
    const onSpy = vi.spyOn(process, "on").mockReturnValue(process);

    const port = await getFreePort();
    const ctx = await createServer({ environment: "practice", transport: "http", host: "127.0.0.1", port });
    await startHttp(ctx, port, "127.0.0.1");

    shutdown = onSpy.mock.calls.find(([event]) => event === "SIGTERM")![1] as () => void;
    onSpy.mockRestore();
    baseUrl = `http://127.0.0.1:${port}`;
    await vi.waitFor(() => fetch(`${baseUrl}/health`));
  });

  afterEach(() => {
    shutdown();
    vi.restoreAllMocks();
  });

  async function connect(): Promise<Client> {
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`)));
    return client;
  }

  it("serves MCP requests over HTTP", async () => {
    const client = await connect();

    const { tools } = await client.listTools();

    expect(tools.map((t) => t.name)).toContain("getPortfolio");
    await client.close();
  });

  it("serves two clients at the same time", async () => {
    const first = await connect();
    const second = await connect();

    expect((await first.listTools()).tools).not.toHaveLength(0);
    expect((await second.listTools()).tools).not.toHaveLength(0);
    await first.close();
    await second.close();
  });

  // fetch() cannot override Host, so use node:http
  function getStatus(host: string): Promise<number | undefined> {
    return new Promise((resolve, reject) => {
      request(`${baseUrl}/health`, { headers: { host } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      })
        .on("error", reject)
        .end();
    });
  }

  it("rejects non-local Host headers to block DNS rebinding", async () => {
    expect(await getStatus("evil.example:3100")).toBe(403);
    expect(await getStatus("localhost:3100")).toBe(200);
  });
});
