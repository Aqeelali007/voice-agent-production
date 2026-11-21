import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { callEndpoint, isPrivateAddress } from "@/server/integrations/http";

// A local server stands in for the business's API: nothing leaves this machine.

let server: Server;
let base: string;
const seen: {
  method?: string;
  url?: string;
  headers: IncomingMessage["headers"];
  body: string;
}[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (c) => (body += c));
    request.on("end", () => {
      seen.push({
        method: request.method,
        url: request.url,
        headers: request.headers,
        body,
      });
      const path = request.url?.split("?")[0];
      if (path === "/status")
        return response
          .writeHead(200, { "content-type": "application/json" })
          .end('{"status":"out for delivery"}');
      if (path === "/missing")
        return response.writeHead(404).end("no such order");
      if (path === "/moved")
        return response
          .writeHead(301, { location: "https://example.com/new" })
          .end();
      if (path === "/slow") return setTimeout(() => response.end("late"), 1500);
      if (path === "/huge") return response.end("x".repeat(200 * 1024));
      response.end("ok");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

const local = { allowPrivate: true };

describe("calling an integration's endpoint", () => {
  test("GET sends the input as query parameters, with the sign-in header", async () => {
    const result = await callEndpoint(
      {
        method: "GET",
        url: `${base}/status`,
        headers: { authorization: "Bearer t0k" },
        input: { phone: "98480 12345", n: 2 },
      },
      local,
    );

    expect(result).toMatchObject({
      ok: true,
      status: 200,
      body: { status: "out for delivery" },
    });
    expect(seen.at(-1)).toMatchObject({
      method: "GET",
      url: "/status?phone=98480+12345&n=2",
    });
    expect(seen.at(-1)?.headers.authorization).toBe("Bearer t0k");
  });

  test("POST sends the input as JSON", async () => {
    await callEndpoint(
      {
        method: "POST",
        url: `${base}/orders`,
        headers: {},
        input: { size: 19, qty: 1 },
      },
      local,
    );

    expect(seen.at(-1)).toMatchObject({
      method: "POST",
      body: '{"size":19,"qty":1}',
    });
    expect(seen.at(-1)?.headers["content-type"]).toBe("application/json");
  });

  test.each([
    ["/missing", "The endpoint answered with error 404."],
    [
      "/moved",
      "The endpoint redirected to https://example.com/new. Use that address instead.",
    ],
  ])("a failure is explained: %s", async (path, error) => {
    expect(
      await callEndpoint(
        { method: "GET", url: base + path, headers: {}, input: {} },
        local,
      ),
    ).toMatchObject({
      ok: false,
      error,
    });
  });

  test("time and size are capped", async () => {
    expect(
      await callEndpoint(
        {
          method: "GET",
          url: `${base}/slow`,
          headers: {},
          input: {},
          timeoutMs: 300,
        },
        local,
      ),
    ).toMatchObject({
      ok: false,
      error: "The endpoint didn't answer within 0.3 seconds.",
    });
    const huge = await callEndpoint(
      { method: "GET", url: `${base}/huge`, headers: {}, input: {} },
      local,
    );
    expect(String(huge.body)).toMatch(/cut at 64 KB\)$/);
    expect(String(huge.body).length).toBeLessThan(66 * 1024);
  });

  test.each([
    "http://127.0.0.1:9/x",
    "http://169.254.169.254/latest/meta-data/",
    "http://[::1]/x",
    "http://10.1.2.3/x",
    "http://localhost/x", // a name that points inside: refused on the address it resolves to
  ])("private and internal addresses are refused: %s", async (url) => {
    expect(
      await callEndpoint({ method: "GET", url, headers: {}, input: {} }),
    ).toMatchObject({
      ok: false,
      error: expect.stringMatching(/private or internal/),
    });
  });

  test("only web addresses", async () => {
    expect(
      await callEndpoint({
        method: "GET",
        url: "file:///etc/passwd",
        headers: {},
        input: {},
      }),
    ).toMatchObject({
      error: "Use an http or https address.",
    });
  });

  test.each([
    ["8.8.8.8", false],
    ["2606:4700::1111", false],
    ["192.168.1.10", true],
    ["172.20.0.1", true],
    ["100.64.0.1", true],
    ["::ffff:127.0.0.1", true],
    ["fd00::1", true],
    ["not an address", true],
  ])("isPrivateAddress(%s) is %s", (address, expected) => {
    expect(isPrivateAddress(address)).toBe(expected);
  });
});
