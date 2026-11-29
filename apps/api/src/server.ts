import {
  accountEmailProvider,
  bootstrapOwner,
  mfaConfig,
  pruneAccessArtifacts,
} from "../../../src/modules/access/index";
import { createAiCredentialVault, startAiSyncScheduler } from "../../../src/modules/ai/index";
import { pruneFeedArtifacts } from "../../../src/modules/feed/index";
import {
  authorizeScheduledSourceDispatch,
  hydrateHotCommunityPost,
  refreshRollupsForSource,
} from "../../../src/modules/intelligence/index";
import { attachBatchToProjectInTx } from "../../../src/modules/projects/index";
import type { ArchiveRuntimeFacade } from "../../../src/modules/archive-analysis/index";
import { startReportScheduler } from "../../../src/modules/reports/index";
import { createCredentialVault, startWorker } from "../../../src/modules/collection/index";
import { BlueskyAppViewContentConnector } from "../../../src/connectors/bluesky/bluesky-appview-content.connector";
import { createApifyFetch } from "../../../src/connectors/reddit/apify-fetch";
import { resolveKaixConfig } from "../../../src/connectors/reddit/kaix.config";
import { KaixContentConnector } from "../../../src/connectors/reddit/kaix-content.connector";
import { redCrawler } from "../../../src/connectors/reddit/red-crawler";
import { webSource } from "../../../src/connectors/web/sources";
import { scrapeBadger } from "../../../src/connectors/x/scrapebadger";
import { twitterApis } from "../../../src/connectors/x/twitterapis";
import { createPool } from "../../../src/storage/db";
import { buildApp } from "./app";

export async function main() {
  const origin = process.env.APP_ORIGIN ?? "http://localhost:3000";
  const localHttp =
    process.env.ALLOW_HTTP_DEV === "true" &&
    process.env.NODE_ENV !== "production";
  if (new URL(origin).protocol !== "https:" && !localHttp) {
    throw new Error("HTTPS APP_ORIGIN required; local testing needs ALLOW_HTTP_DEV=true");
  }
  const emailProvider = accountEmailProvider(process.env, origin);
  const mfa = mfaConfig(process.env);
  if (mfa && new URL(origin).protocol !== "https:") throw new Error("Administrator MFA requires HTTPS");
  const pool = createPool(undefined, 8);
  const workerPool = createPool(undefined, 4);
  try {
    const sessionSecret = process.env.SESSION_SECRET ?? "";
    const authThrottleKey = process.env.AUTH_THROTTLE_KEY || undefined;
    if (authThrottleKey && (authThrottleKey.length < 32 || authThrottleKey === sessionSecret)) {
      throw new Error("AUTH_THROTTLE_KEY must be independent and at least 32 characters");
    }
    const vault = createCredentialVault(pool, sessionSecret);
    await vault.reload();
    const aiVault = createAiCredentialVault(pool, sessionSecret);
    await aiVault.reload();
    const apifyFetch = createApifyFetch(process.env);
    const providers = [
      twitterApis(process.env, fetch, () => vault.getSecret("twitterapis")),
      scrapeBadger(process.env, fetch, () => vault.getSecret("scrapebadger")),
      webSource("newsnow"),
      webSource("feed"),
      redCrawler(process.env, apifyFetch, () => vault.getSecret("red_crawler")),
      new KaixContentConnector(
        {
          ...resolveKaixConfig(),
          getApiToken: () => vault.getSecret("kaix"),
        },
        apifyFetch,
      ),
      new BlueskyAppViewContentConnector({
        networkEnabled: process.env.SOURCE_NETWORK_ENABLED === "true",
      }),
    ];
    const strongerPasswords = process.env.AUTH_SCRYPT_V2_WRITE_ENABLED === "true";
    if (process.env.ADMIN_BOOTSTRAP_PASSWORD) {
      await bootstrapOwner(
        pool,
        process.env.ADMIN_BOOTSTRAP_PASSWORD,
        process.env.ADMIN_BOOTSTRAP_EMAIL,
        strongerPasswords,
      );
    }
    let archiveRuntime: ArchiveRuntimeFacade | undefined;
    const app = await buildApp({
      pool,
      providers,
      credentialVault: vault,
      aiCredentialVault: aiVault,
      sessionSecret,
      strongerPasswords,
      authThrottleKey,
      mfa,
      origin,
      secureCookies: !localHttp,
      logger: true,
      trustedProxyAddress: process.env.TRUST_PROXY_ADDRESS,
      publicRead: process.env.PUBLIC_READ_ENABLED !== "false",
      publicRegistration:
        process.env.NODE_ENV !== "production" &&
        process.env.PUBLIC_REGISTRATION_ENABLED === "true",
      onArchiveRuntime: (rt) => {
        archiveRuntime = rt;
      },
      accountEmail: emailProvider
        ? {
            provider: emailProvider,
            publicRegistration: process.env.PUBLIC_REGISTRATION_ENABLED === "true",
          }
        : undefined,
    });
    await app.listen({
      host: process.env.HOST ?? "127.0.0.1",
      port: Number(process.env.PORT ?? 3000),
    });
    const worker = startWorker(
      workerPool,
      providers,
      (error) => app.log.error({ err: error }, "Collection worker failed"),
      {
        onProjectBatchCommitted: attachBatchToProjectInTx,
        authorizeScheduledSourceDispatch,
        onSourceContentCommitted: async (sourceId, { changed, hydration }) => {
          await Promise.all([
            changed && refreshRollupsForSource(workerPool, sourceId).catch((error) =>
              app.log.error({ err: error, sourceId }, "Intelligence rollup refresh failed")),
            !hydration && hydrateHotCommunityPost(workerPool, providers, sourceId).catch((error) =>
              app.log.error({ err: error, sourceId }, "Automatic community hydration failed")),
          ]);
        },
      },
    );
    const stopAiScheduler = startAiSyncScheduler(workerPool, aiVault);
    const stopReportScheduler = startReportScheduler({
      pool: workerPool,
      archiveRuntime,
      providers,
      resolveReportLlm: async () => {
        await aiVault.ensureLoaded();
        const resolved = aiVault.resolve("report_llm");
        return {
          source: resolved.source,
          enabled: resolved.enabled,
          baseUrl: resolved.config.apiUrl,
          apiKey: resolved.apiKey,
          model: resolved.config.model,
        };
      },
      logError: (err, msg) => app.log.error({ err }, msg),
    });
    const sessionCleanup = setInterval(() => {
      void pruneAccessArtifacts(workerPool).catch(() =>
        app.log.error("Access challenge and session cleanup failed"),
      );
      void pruneFeedArtifacts(workerPool).catch(() =>
        app.log.error("Feed seen/event artifact cleanup failed"),
      );
    }, 60 * 60 * 1000);
    sessionCleanup.unref();
    let stopping = false;
    const stop = async () => {
      if (stopping) return;
      stopping = true;
      const deadline = setTimeout(() => process.exit(1), 15000);
      deadline.unref();
      stopAiScheduler();
      stopReportScheduler();
      clearInterval(sessionCleanup);
      await Promise.all([app.close(), worker.stop()]);
      await Promise.all([pool.end(), workerPool.end()]);
      clearTimeout(deadline);
    };
    process.once("SIGTERM", () => {
      void stop();
    });
    process.once("SIGINT", () => {
      void stop();
    });
  } catch (error) {
    await Promise.all([pool.end(), workerPool.end()]);
    throw error;
  }
}

if (require.main === module) {
  void main().catch((error) => {
    console.error(error instanceof Error ? error.message : "Startup failed");
    process.exitCode = 1;
  });
}
