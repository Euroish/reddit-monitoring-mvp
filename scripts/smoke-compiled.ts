import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readdir } from "node:fs/promises";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { createTestDatabase } from "../tests/helpers/database";

async function main() {
  const migrations = async (dir: string) =>
    (await readdir(dir)).filter(file => /^\d{3}_[a-z0-9_]+\.sql$/.test(file)).sort();
  const expected = await migrations("src/storage/schema");
  assert.deepEqual(await migrations("dist/src/storage/schema"), expected, "Compiled SQL chain differs from source");
  const db = await createTestDatabase();
  try {
    // Do not inherit application configuration, credentials, or Node preload flags.
    const env = {
      ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      DATABASE_URL: db.url,
      NODE_ENV: "production",
      SOURCE_NETWORK_ENABLED: "false",
      AI_SYNC_ENABLED: "false",
    };
    const migrate = spawn(process.execPath, ["dist/src/storage/schema/run-migrations.js"], { env, stdio: "inherit" });
    assert.equal((await once(migrate, "close"))[0], 0, "Compiled migration failed");

    const socket = createServer();
    socket.listen(0, "127.0.0.1");
    await once(socket, "listening");
    const address = socket.address();
    assert.ok(address && typeof address === "object");
    await new Promise<void>((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
    const origin = `http://127.0.0.1:${address.port}`;
    const publicOrigin = "https://compiled-fixture.example.test";
    const server = spawn(process.execPath, ["dist/apps/api/src/server.js"], {
      env: { ...env, PORT: String(address.port), HOST: "127.0.0.1", APP_ORIGIN: publicOrigin,
        PUBLIC_REGISTRATION_ENABLED: "true", SESSION_SECRET: "compiled-smoke-fixture-secret".repeat(2),
        ADMIN_BOOTSTRAP_EMAIL: "compiled@example.test", ADMIN_BOOTSTRAP_PASSWORD: "compiled-fixture-password" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let logs = "";
    server.stdout.on("data", data => { logs += data; });
    server.stderr.on("data", data => { logs += data; });
    const closed = once(server, "close");
    void closed.catch(() => {}); // Await after cleanup even if spawn fails during readiness polling.
    const request = (path: string, init?: RequestInit) =>
      fetch(`${origin}${path}`, { ...init, signal: AbortSignal.timeout(3000) });
    let passed = false;
    try {
      let ready = false;
      const deadline = Date.now() + 15_000;
      while (!ready && Date.now() < deadline && server.exitCode === null && server.signalCode === null && server.pid) {
        ready = await request("/readyz").then(r => r.ok, () => false);
        if (!ready) await delay(100);
      }
      assert.ok(ready, logs);
      const session = await request("/v1/auth/session");
      assert.equal(session.headers.get("cache-control"), "no-store");
      assert.equal((await session.json()).publicRegistration, false);
      const response = await request("/v1/auth/login", {
        method: "POST", headers: { origin: publicOrigin, "content-type": "application/json" },
        body: JSON.stringify({ email: "compiled@example.test", password: "compiled-fixture-password" }),
      });
      assert.equal(response.status, 200, await response.clone().text());
      const cookie = response.headers.get("set-cookie")?.split(";")[0];
      assert.ok(cookie);
      assert.equal((await request("/v1/sources", { headers: { cookie } })).status, 200);
      passed = true;
    } finally {
      server.kill("SIGTERM");
      const timer = setTimeout(() => server.kill("SIGKILL"), 16_000);
      try {
        const [code, signal] = await closed;
        // Node signals terminate the Windows child directly rather than invoking its handler.
        if (passed && process.platform !== "win32") assert.equal(code, 0, `Shutdown failed (${signal}): ${logs}`);
      } finally {
        clearTimeout(timer);
      }
    }
    console.log(`Compiled PG16 smoke passed: ${expected.length} migrations, readyz, login and authenticated read${process.platform === "win32" ? " (graceful shutdown checked on Linux only)" : " and graceful shutdown"}`);
  } finally {
    await db.close();
  }
}

void main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
