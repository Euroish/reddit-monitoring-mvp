import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Pool } from "pg";
import { buildApp } from "../../apps/api/src/app";
import { auditTableReadOwnership, auditTableWriteOwnership } from "../../scripts/check-table-ownership";
import { diversifyStories } from "../../src/modules/content/stories";

const origin = "https://invariants.example.test";
const sessionSecret = "route-auth-invariants-fixture-secret-key";

test("INV-001: unauthenticated requests to protected routes are rejected before DB access", async (t) => {
  let dbCalls = 0;
  const pool = {
    async query() {
      dbCalls++;
      return { rows: [], rowCount: 0 };
    },
  } as unknown as Pool;

  const app = await buildApp({
    pool,
    origin,
    sessionSecret,
    publicRead: true,
    mfa: { key: Buffer.alloc(32, 9), required: true },
  });
  t.after(() => app.close());

  for (const [method, url] of [
    ["GET", "/v1/sources"],
    ["GET", "/v1/projects"],
    ["GET", "/v1/workspace/queries"],
    ["GET", "/v1/access/users"],
    ["GET", "/v1/admin/ai/queue"],
    ["GET", "/v1/quotas/summary"],
    ["GET", "/v1/sources/credentials"],
  ] as const) {
    const res = await app.inject({ method, url });
    assert.equal(res.statusCode, 401, `${method} ${url} must return 401 without credentials`);
  }
  assert.equal(dbCalls, 0, "Unauthenticated rejection must occur before querying PostgreSQL");
});

test("INV-008: table write-ownership audit rejects unauthorized cross-module writes", () => {
  const dir = mkdtempSync(join(tmpdir(), "table-ownership-"));
  try {
    mkdirSync(join(dir, "src", "modules", "access"), { recursive: true });
    mkdirSync(join(dir, "src", "modules", "billing"), { recursive: true });
    writeFileSync(
      join(dir, "src", "modules", "access", "sql.ts"),
      `export const q = "UPDATE app_session SET expires_at = NOW()";`,
    );
    writeFileSync(
      join(dir, "src", "modules", "billing", "sql.ts"),
      `export const q = "DELETE FROM app_session WHERE id = $1";`,
    );
    const result = auditTableWriteOwnership(dir);
    assert.ok(result.violations.length >= 1, "Expected cross-module write violation on app_session");
    assert.match(result.violations[0], /app_session/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("INV-008: table read-ownership audit permits cross-module business reads while isolating sensitive credential tables", () => {
  const dir = mkdtempSync(join(tmpdir(), "table-read-ownership-"));
  try {
    mkdirSync(join(dir, "src", "modules", "access"), { recursive: true });
    mkdirSync(join(dir, "src", "modules", "ai"), { recursive: true });
    writeFileSync(
      join(dir, "src", "modules", "access", "auth.ts"),
      `export const q = "SELECT user_id FROM app_user_password WHERE user_id=$1";`,
    );
    writeFileSync(
      join(dir, "src", "modules", "ai", "analytics.ts"),
      `export const q = "SELECT c.id FROM content c JOIN source s ON s.id=c.source_id";`,
    );
    const allowed = auditTableReadOwnership(dir);
    assert.deepEqual(allowed.violations, []);

    writeFileSync(
      join(dir, "src", "modules", "ai", "leak.ts"),
      `export const q = "SELECT password_hash FROM app_user_password UNION SELECT secret_enc FROM source_provider_credential";`,
    );
    const denied = auditTableReadOwnership(dir);
    assert.equal(denied.violations.length, 2);
    assert.match(denied.violations[0], /app_user_password/);
    assert.match(denied.violations[1], /source_provider_credential/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("diversifyStories delays repeated sources when other sources are available", () => {
  const mkItem = (idx: number, sid: string, tier: "T1" | "T1_5" | "T2" = "T1") => ({
    storyKey: `story-${idx}`,
    representative: {
      id: `00000000-0000-0000-0000-${String(idx).padStart(12, "0")}`,
      url: null,
      platform: "web" as const,
      sourceId: sid,
      title: `Story ${idx}`,
      author: null,
      publishedAt: "2026-11-20T00:00:00.000Z",
      tier,
      thumbnail: null,
      sourceLabel: sid,
      discoveredAt: "2026-11-20T00:00:00.000Z",
    },
    excerpt: null,
    related: [],
    relatedCount: 0,
    tierBreakdown: { T1: 1, T1_5: 0, T2: 0 },
    sparkline48h: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    sourceCount: 1,
    heat48h: 5000 - idx,
    change6h: null,
    trend: "new" as const,
    badges: [],
    updatedAt: "2026-11-20T00:00:00.000Z",
  });

  const small = [
    mkItem(1, "s1"),
    mkItem(2, "s1"),
    mkItem(3, "s1"),
    mkItem(4, "s2"),
    mkItem(5, "s3"),
    mkItem(6, "s4"),
  ];
  const ordered = diversifyStories(small, 2, 12);
  assert.equal(ordered.length, 6);
  // Third s1 item is pushed to wave 1 after s2, s3, s4 when enough sources exist.
  assert.equal(ordered[2].representative.sourceId, "s2");

});
