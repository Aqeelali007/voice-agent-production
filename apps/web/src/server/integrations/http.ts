import { lookup, type LookupAddress } from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

// Calls an integration's endpoint from the server. The URLs come from users, so private and internal
// addresses (this machine, office networks, cloud metadata) are refused, checked on the address actually
// connected to, so a public name pointing inside fails too. Redirects aren't followed; time and size are
// capped. (BlockList also applies the IPv4 rules to IPv4 addresses written as IPv6.)

const PRIVATE = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  PRIVATE.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["64:ff9b::", 96],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const)
  PRIVATE.addSubnet(network, prefix, "ipv6");

export function isPrivateAddress(address: string) {
  const family = isIP(address);
  return family === 0 || PRIVATE.check(address, family === 4 ? "ipv4" : "ipv6");
}

class PrivateAddress extends Error {}

const publicOnly: LookupFunction = (hostname, options, callback) =>
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    const found = addresses as unknown as LookupAddress[];
    if (error) return callback(error, "", 0);
    if (found.some((a) => isPrivateAddress(a.address)))
      return callback(new PrivateAddress(), "", 0);
    if (options.all)
      return (callback as unknown as (e: null, a: LookupAddress[]) => void)(
        null,
        found,
      );
    callback(null, found[0]!.address, found[0]!.family);
  });

export type EndpointCall = {
  method: "GET" | "POST";
  url: string;
  headers: Record<string, string>;
  input: Record<string, unknown>;
  timeoutMs?: number;
};

export type EndpointResult = {
  ok: boolean;
  retryable?: boolean;
  status?: number;
  ms: number;
  body?: unknown; // parsed JSON when the endpoint sends JSON, else text
  error?: string; // why it failed, in the user's words
  executionId?: string; // the integration_executions row, set by the coordinator
};

const MAX_BYTES = 64 * 1024;

/** Calls the endpoint. `allowPrivate` exists for tests against a local server only. */
export function callEndpoint(
  call: EndpointCall,
  { allowPrivate = false } = {},
): Promise<EndpointResult> {
  const started = Date.now();
  const done = (result: Omit<EndpointResult, "ms">): EndpointResult => ({
    ...result,
    ms: Date.now() - started,
  });

  let url: URL;
  try {
    url = new URL(call.url);
  } catch {
    return Promise.resolve(
      done({ ok: false, error: "That isn't a valid web address." }),
    );
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    return Promise.resolve(
      done({ ok: false, error: "Use an http or https address." }),
    );
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!allowPrivate && isIP(host) && isPrivateAddress(host))
    return Promise.resolve(done({ ok: false, error: PRIVATE_MESSAGE }));

  const headers: Record<string, string> = {
    accept: "application/json, text/plain;q=0.9, */*;q=0.5",
    "user-agent": "VoiceAgents/1.0",
    ...call.headers,
  };
  let body: string | undefined;
  if (call.method === "GET") {
    for (const [name, value] of Object.entries(call.input))
      url.searchParams.set(
        name,
        typeof value === "string" ? value : JSON.stringify(value),
      );
  } else {
    body = JSON.stringify(call.input);
    headers["content-type"] = "application/json";
  }
  const timeoutMs = call.timeoutMs ?? 10_000;

  return new Promise((resolve) => {
    const request = (url.protocol === "https:" ? https : http).request(
      url,
      {
        method: call.method,
        headers,
        lookup: allowPrivate ? undefined : publicOnly,
        signal: AbortSignal.timeout(timeoutMs),
      },
      (response) => {
        const status = response.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          response.destroy();
          return resolve(
            done({
              ok: false,
              status,
              error: `The endpoint redirected to ${response.headers.location ?? "another address"}. Use that address instead.`,
            }),
          );
        }
        const chunks: Buffer[] = [];
        let size = 0;
        let cut = false;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BYTES) {
            cut = true;
            chunks.push(chunk.subarray(0, chunk.length - (size - MAX_BYTES)));
            response.destroy();
          } else chunks.push(chunk);
        });
        const finish = () => {
          const text = Buffer.concat(chunks).toString("utf8");
          const parsed = cut
            ? `${text}… (cut at 64 KB)`
            : parseBody(text, response.headers["content-type"]);
          resolve(
            done(
              status >= 200 && status < 300
                ? { ok: true, status, body: parsed }
                : {
                    ok: false,
                    status,
                    body: parsed,
                    error: `The endpoint answered with error ${status}.`,
                  },
            ),
          );
        };
        response.on("end", finish);
        response.on("close", () => cut && finish());
      },
    );
    request.on("error", (error: Error & { code?: string }) =>
      resolve(done({ ok: false, error: reason(error, timeoutMs) })),
    );
    request.end(body);
  });
}

const PRIVATE_MESSAGE =
  "That address is private or internal, so it can't be called. Use the endpoint's public address.";

function reason(error: Error & { code?: string }, timeoutMs: number) {
  if (error instanceof PrivateAddress || error.cause instanceof PrivateAddress)
    return PRIVATE_MESSAGE;
  if (error.name === "TimeoutError" || error.name === "AbortError")
    return `The endpoint didn't answer within ${timeoutMs / 1000} seconds.`;
  if (error.code === "ENOTFOUND")
    return "That address couldn't be found. Check the URL.";
  if (error.code === "ECONNREFUSED")
    return "The endpoint refused the connection.";
  return "The endpoint couldn't be reached.";
}

function parseBody(text: string, contentType: string | undefined) {
  if (!contentType?.includes("json")) return text;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}
