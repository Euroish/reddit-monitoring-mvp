import assert from "node:assert/strict";
import test from "node:test";
import { compileContentFilter } from "../../src/modules/content/search";
import { deriveTargetIdentity } from "../../src/modules/projects/index";
import {
  interpretEngagement,
  interpretKeywords,
  interpretKinds,
  interpretPlatforms,
  interpretScale,
  interpretSources,
  interpretTrend,
} from "../../src/modules/projects/research-interpret";

test("research filters bind normalized communities and use the selected time basis", () => {
  const collected = compileContentFilter({ allowedSourceIds: null }, {
    platforms: ["reddit", "x"], kinds: ["post", "comment"],
    communities: ["r/LocalLLaMA", "MachineLearning"], languages: ["en", "zh"],
    timeBasis: "collected", from: "2026-11-01T00:00:00.000Z",
  });
  assert.ok(collected.values.some(value => JSON.stringify(value) === '["localllama","machinelearning"]'));
  assert.match(collected.text, /c\.first_seen_at>=/);
  const disabled = compileContentFilter({ role: "viewer", allowedSourceIds: [] }, {
    batchIds: ["aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1"],
  });
  assert.match(disabled.text, /d\.collection_source_id=ANY\(\$/);
  assert.deepEqual(disabled.values[0], []);
});

test("research target identity groups search, community, account and fallback sources", () => {
  assert.deepEqual(
    deriveTargetIdentity({ id: "s1", label: "x", target: { type: "search", query: "  Cursor IDE " } }),
    { key: "search:cursor ide", label: "Cursor IDE", targetType: "search" },
  );
  assert.deepEqual(
    deriveTargetIdentity({ id: "s2", label: "r/LocalLLaMA", target: { type: "community", community: "r/LocalLLaMA" } }),
    { key: "community:localllama", label: "r/LocalLLaMA", targetType: "community" },
  );
  assert.deepEqual(
    deriveTargetIdentity({ id: "s3", label: "@karpathy", target: { type: "account", account: "@karpathy" } }),
    { key: "account:karpathy", label: "@karpathy", targetType: "account" },
  );
  assert.deepEqual(
    deriveTargetIdentity({ id: "s4", label: "HN RSS", target: {} }),
    { key: "source:s4", label: "HN RSS", targetType: "source" },
  );
});

test("research interpretations distinguish empty selections, ties, missing dates and genuine zeroes", () => {
  const empty = {
    deduplicatedContentCount: 0, threadAnchorCount: 0,
    postsCount: 0, commentsCount: 0, articlesCount: 0,
    sourcesCount: 0, communitiesCount: 0, authorsCount: 0,
    reportedPlatformCommentsSum: 0, undatedCount: 0, multiTargetOverlapCount: 0,
  };
  assert.match(interpretScale(empty, true, "zh").summaryText, /未选择/);
  const overlap = interpretScale({
    ...empty, deduplicatedContentCount: 5, threadAnchorCount: 3,
    postsCount: 3, commentsCount: 2, sourcesCount: 2, communitiesCount: 2, authorsCount: 4,
    reportedPlatformCommentsSum: 14, undatedCount: 1, multiTargetOverlapCount: 1,
  }, false, "zh");
  assert.match(overlap.summaryText, /5 条/);
  assert.ok(overlap.summaryBullets.some(text => text.includes("同时命中")));
  assert.ok(overlap.summaryBullets.some(text => text.includes("缺少原始发布时间")));

  const single = interpretTrend(
    [{ bucket: "2026-11-20", totalCount: 3, postsCount: 2, commentsCount: 1, articlesCount: 0, byPlatform: [] }],
    0, false, "zh",
  );
  assert.match(single.summaryText, /1 个时间分桶/);
  const tie = interpretKeywords(["Alpha", "Beta"].map(label => ({
    targetKey: label, label, targetType: "search", platforms: ["reddit"], contentCount: 3,
    sharePct: 60, overlapCount: 1, exclusiveCount: 2, postsCount: 2, commentsCount: 1, articlesCount: 0,
  })), 5, 1, "zh");
  assert.match(tie.summaryText, /并列/);

  const platform = interpretPlatforms(
    [{ platform: "reddit", contentCount: 4, postsCount: 2, commentsCount: 2, articlesCount: 0, sharePct: 100 }], 4, "en",
  );
  assert.match(platform.summaryText, /100\.0%/);
  assert.match(platform.summaryText, /Reddit/);
  assert.match(interpretSources([], [], 0, "zh").summaryText, /暂无/);
  assert.match(interpretKinds({ posts: 0, comments: 0, articles: 0, total: 0 }, [], "en").summaryText, /No content type/);
  const zero = interpretEngagement([{
    platform: "reddit", sampleCount: 2, postCount: 2, primaryMetricLabel: "Score",
    totalPrimaryMetric: 0, avgPrimaryMetric: 0, reportedRepliesSum: 0, collectedCommentsCount: 0,
    totalViews: 0, totalReposts: 0, avgEngagementScore: 0, avgDiscussionRatio: 0,
  }], { reportedPlatformComments: 0, collectedComments: 0 }, "zh");
  assert.match(zero.summaryText, /累计 Score 0/);
});
