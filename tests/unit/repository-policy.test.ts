import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

test("repository policy checks links, tracked secrets and forward-only migrations", (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "monitor-policy-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (file: string, body: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), body);
  };
  execFileSync("git", ["init", "--quiet"], { cwd: root });
  put("README.md", "# Fixture\n[Architecture](docs/architecture.md)\n");
  put("docs/architecture.md", "# Architecture\n[Diagram](assets/arch.png)\n```md\n[ignored](missing.md)\n```\n");
  put("docs/assets/arch.png", "synthetic-png-bytes");

  const run = (base = "") =>
    spawnSync(process.execPath, ["--import", "tsx", path.resolve("scripts/check-docs.ts"), root], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: { ...process.env, LOCAL_ENV_FILE: "none", MIGRATION_BASE_SHA: base },
    });

  // Migration immutability and monotonic numbering
  const sql = "src/storage/schema/053_product_docs.sql";
  const commit = (message: string) => {
    execFileSync("git", ["add", "--", "src/storage/schema"], { cwd: root });
    execFileSync(
      "git",
      ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-qm", message],
      { cwd: root },
    );
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  };
  put(sql, "SELECT 1;\n");
  const applied = commit("Applied migration");
  put("src/storage/schema/054_forward.sql", "SELECT 2;\n");
  const forward = run(applied);
  assert.equal(forward.status, 0, forward.stderr);
  put(sql, "SELECT 3;\n");
  commit("Rewritten applied migration");
  // Real guardrails must still fail loudly
  put("docs/contracts.md", "# Fixture\n[bad](../README.md#missing)\n[missing](missing.md)\n");
  put("src/storage/schema/042_a.sql", "SELECT 1;\n");
  put("src/storage/schema/042_b.sql", "SELECT 2;\n");
  put(".env.local", "APIFY_API_TOKEN=synthetic_fixture_only\n");
  execFileSync("git", ["add", "--", ".env.local"], { cwd: root });

  const invalid = run(applied);
  assert.equal(invalid.status, 1, invalid.stderr);
  for (const error of [
    /Applied migration .*053_product_docs\.sql must not be modified/,
    /Invalid Markdown anchor/,
    /Invalid repository link/,
    /Duplicate forward migration prefix 042/,
    /Private configuration tracked/,
  ]) {
    assert.match(invalid.stderr, error);
  }
});
