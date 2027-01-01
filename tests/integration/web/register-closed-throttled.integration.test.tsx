/**
 * @license
 * t_b60f309d: RegisterPage messages for the POST /auth/register abuse controls
 * added by t_527182b2 (PR #279), full stack.
 *
 * Test type: integration — real Fastify server (createServer) + real SQLite +
 * the real web app (buildRoutes) rendered in jsdom, with the REAL client
 * derivation (Argon2id WASM) before each POST. global.fetch is routed to
 * server.inject(); the Retry-After header is forwarded, as a same-origin
 * browser would see it.
 *
 *   - REGISTRATION_ENABLED=false → 403 (ADR-004 envelope, code FORBIDDEN):
 *     the page says registration is closed, with no "try again", and the
 *     submit stays disabled.
 *   - more than 20 requests per minute from one IP → 429 + Retry-After: the
 *     page shows "Too many attempts — try again in N s." with N = the header.
 *
 * AR-4: synthetic data only (example.test identities, generated passwords).
 */

import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import { configure, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";

import { createServer } from "../../../apps/services/api/src/server";
import { REGISTER_RATE_LIMIT } from "../../../apps/services/api/src/auth/register";
import { openTestSqlite } from "../../../apps/services/api/tests/helpers/test-sqlite";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import * as schema from "../../../apps/services/api/src/schema";
import { setTestDbOverride } from "../../../apps/services/api/src/db";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildRoutes } from "../../../apps/web/src/routes";
import { REGISTER_MESSAGES } from "../../../apps/web/src/pages/RegisterPage";
import { createQueryClient } from "../../../apps/web/src/queryClient";

// Each submit runs a real Argon2id derivation (~1 s here).
configure({ asyncUtilTimeout: 20_000 });
const SLOW = 60_000;

const tmpDir = mkdtempSync(join(tmpdir(), "pm-t_b60f309d-"));
const dbPath = join(tmpDir, "test.db");

const MASTER_PW = "b60f-Synthetic-Master-Password-2027";

// Two instances on the same DB: one closed by the operator, one open (limited).
let closedServer: ReturnType<typeof createServer>;
let openServer: ReturnType<typeof createServer>;
let target: ReturnType<typeof createServer>;

beforeAll(async () => {
  const setupDb = openTestSqlite(dbPath);
  migrate(drizzle(setupDb, { schema }), {
    migrationsFolder: `${import.meta.dirname}/../../../apps/services/api/migrations`,
  });
  setupDb.close();
  setTestDbOverride(drizzle(openTestSqlite(dbPath), { schema }));

  // REGISTRATION_ENABLED is read once, in createServer().
  vi.stubEnv("REGISTRATION_ENABLED", "false");
  try {
    closedServer = createServer({ logger: false });
  } finally {
    vi.unstubAllEnvs();
  }
  openServer = createServer({ logger: false });
  await Promise.all([closedServer.ready(), openServer.ready()]);
});

afterAll(async () => {
  await Promise.all([closedServer.close(), openServer.close()]);
  try {
    rmSync(tmpDir, { recursive: true, force: true });
  } catch {}
});

// ── Network capture: global.fetch → target.inject() ─────────────────────────────
interface WireRecord {
  method: string;
  url: string;
  status: number;
  retryAfter: string | undefined;
  responseBody: string;
}

let wire: WireRecord[] = [];

function stubFetchForServer() {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const urlStr = typeof url === "string" ? url : url.toString();
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? init.body : "";
    const res = await target.inject({
      method: method as "GET" | "POST",
      url: urlStr,
      payload: body ? JSON.parse(body) : undefined,
      headers: init?.headers
        ? Object.fromEntries(new Headers(init.headers))
        : {},
    });
    const retryAfter = res.headers["retry-after"];
    wire.push({
      method,
      url: urlStr,
      status: res.statusCode,
      retryAfter: retryAfter === undefined ? undefined : String(retryAfter),
      responseBody: res.body,
    });
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (retryAfter !== undefined) headers["Retry-After"] = String(retryAfter);
    return new Response(res.body, { status: res.statusCode, headers });
  });
}

function renderRegister() {
  const router = createMemoryRouter(buildRoutes(), {
    initialEntries: ["/register"],
  });
  render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

async function fillAndSubmit(
  user: ReturnType<typeof userEvent.setup>,
  tag: string,
) {
  await user.type(screen.getByLabelText("Email"), `${tag}@example.test`);
  await user.type(screen.getByLabelText("Username"), tag);
  await user.click(screen.getByLabelText("Master password"));
  await user.paste(MASTER_PW);
  await user.click(screen.getByLabelText("Confirm master password"));
  await user.paste(MASTER_PW);
  // SEC-001 V6 (PR #281): registration needs the acknowledgement, as for a user.
  await user.click(
    screen.getByRole("checkbox", { name: REGISTER_MESSAGES.acknowledge }),
  );
  await user.click(screen.getByRole("button", { name: "Create account" }));
}

beforeEach(() => {
  wire = [];
  vi.stubGlobal("fetch", stubFetchForServer());
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("t_b60f309d: registration closed by the operator (403)", () => {
  it(
    "says registration is closed, never invites a retry, and keeps the submit disabled",
    async () => {
      target = closedServer;
      const user = userEvent.setup();
      renderRegister();

      await fillAndSubmit(user, "closeduser");

      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(REGISTER_MESSAGES.closed);
      expect(alert.textContent).not.toMatch(/try again|retry/i);

      // The real server answered the ADR-004 403, and the UI did not show its text.
      expect(wire.map((r) => `${r.method} ${r.url} ${r.status}`)).toEqual([
        "POST /auth/register 403",
      ]);
      const envelope = JSON.parse(wire[0].responseBody) as {
        body: { errors: { code: string; message: string }[] };
      };
      expect(envelope.body.errors[0].code).toBe("FORBIDDEN");
      expect(document.body.textContent).not.toContain(
        envelope.body.errors[0].message,
      );

      // Re-filling the passwords does not make the form submittable again.
      await user.click(screen.getByLabelText("Master password"));
      await user.paste(MASTER_PW);
      await user.click(screen.getByLabelText("Confirm master password"));
      await user.paste(MASTER_PW);
      // The acknowledgement is still ticked, so `closed` alone keeps it disabled.
      expect(
        (
          screen.getByRole("checkbox", {
            name: REGISTER_MESSAGES.acknowledge,
          }) as HTMLInputElement
        ).checked,
      ).toBe(true);
      expect(
        screen.getByRole("button", { name: "Create account" }),
      ).toBeDisabled();
      expect(wire).toHaveLength(1);
    },
    SLOW,
  );
});

describe("t_b60f309d: per-IP registration limit (429 + Retry-After)", () => {
  it(
    'shows "Too many attempts — try again in N s." with N taken from the real Retry-After',
    async () => {
      target = openServer;
      // Spend this IP's budget (inject's default remote address, same as the UI's requests).
      // The limiter runs before body parsing, so an empty body counts too.
      for (let i = 0; i < REGISTER_RATE_LIMIT; i++) {
        const res = await openServer.inject({
          method: "POST",
          url: "/auth/register",
          payload: {},
        });
        expect(res.statusCode).toBe(400);
      }

      const user = userEvent.setup();
      renderRegister();
      await fillAndSubmit(user, "throttleduser");

      const alert = await screen.findByRole("alert");
      expect(wire.map((r) => `${r.method} ${r.url} ${r.status}`)).toEqual([
        "POST /auth/register 429",
      ]);
      const envelope = JSON.parse(wire[0].responseBody) as {
        body: { errors: { code: string; message: string }[] };
      };
      expect(envelope.body.errors[0].code).toBe("RATE_LIMITED");
      expect(document.body.textContent).not.toContain(
        envelope.body.errors[0].message,
      );
      const retryAfter = Number(wire[0].retryAfter);
      expect(
        Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 60,
      ).toBe(true);
      expect(alert).toHaveTextContent(
        `Too many attempts — try again in ${retryAfter} s.`,
      );
      expect(alert.textContent).toBe(REGISTER_MESSAGES.throttledIn(retryAfter));
      expect(screen.getByLabelText("Master password")).toHaveValue("");
    },
    SLOW,
  );
});
