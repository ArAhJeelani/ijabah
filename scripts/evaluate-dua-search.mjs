import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  benchmarkRounds, describeEnvironment, describeRetrieval, describeSemanticAsset, latency, measureIndex, measureSearch, roundMs,
} from "./dua-search-benchmark.mjs";
import {
  defaultJudgments, openEvaluation, openEvaluationSearch, openFrozenBaseline, publishedDuas, queryPlan, searchModes, selectQueries, sha256,
} from "./dua-search-eval-support.mjs";
import { evaluationFingerprint, freezeEvaluation, judgmentsFingerprint, requireFreeze, saveFinalEvaluation } from "./dua-search-freeze.mjs";
import { comparePrecision, isReviewed, measureRanking, summarizeRankings } from "./dua-search-metrics.mjs";

const catalogSize = publishedDuas.length;
const finalPass = { warmupRounds: 0, measuredRounds: 1 };
const metricPolicy = {
  precisionAt5: "Grades 1 and 2 both count. Denominator is five even when fewer results are returned.",
  recallAt5: "Divide top-five grade 1 or 2 hits by the total number in the full catalog.",
  meanReciprocalRank: "Average the reciprocal position of the first grade 1 or 2 in the full ranking.",
  ndcgAt5: "Use gains 0, 1 and 3 for grades 0, 1 and 2, and divide by the ideal discounted gain.",
  zeroRelevant: "Precision and reciprocal rank are zero. Recall and nDCG are omitted from their averages.",
  queryCoverage: "Fraction of queries returning at least one result, independent of relevance.",
};

function reviewStatus(queries) {
  const independentlyLabeledQueries = queries.filter(query => isReviewed(query, catalogSize)).length;
  return {
    queryCount: queries.length,
    independentlyLabeledQueries,
    pendingQueries: queries.length - independentlyLabeledQueries,
  };
}

function labelingCommand(split, judgments) {
  const command = `npm.cmd run search:review -- --reviewer "Your initials" --split ${split}`;
  return judgments === undefined || resolve(judgments) === defaultJudgments
    ? command
    : `${command} --judgments '${judgments.replaceAll("'", "''")}'`;
}

function timing(run) {
  const samples = [...run.elapsed.values()].flat();
  return { samples: samples.length, latencyMs: latency(samples) };
}

function compareModes(queries, baseline, observed, warmed, split, details) {
  return Object.fromEntries(searchModes.map(mode => {
    const { rankings } = observed[mode];
    const before = baseline.rankings[mode];
    const current = summarizeRankings(queries, rankings, catalogSize);
    const original = summarizeRankings(queries, before, catalogSize);
    return [mode, {
      ...current,
      warmDevelopmentTiming: timing(warmed[mode]),
      ...(split === "holdout" ? { heldoutSinglePassTiming: timing(observed[mode]) } : {}),
      baseline: original,
      precisionAt5BeforeAfter: comparePrecision(
        original.relevanceMetrics?.precisionAt5 ?? null,
        current.relevanceMetrics?.precisionAt5 ?? null,
      ),
      ...(details ? { perQuery: queries.map(query => ({
        id: query.id,
        group: query.group,
        query: query.query,
        rankings: { baseline: before.get(query.id), candidate: rankings.get(query.id) },
        relevance: {
          baseline: measureRanking(query, before.get(query.id), catalogSize),
          candidate: measureRanking(query, rankings.get(query.id), catalogSize),
        },
      })) } : {}),
    }];
  }));
}

function resumeEvidence(modes, version, review) {
  const precision = comparePrecision(
    modes.keyword.baseline.relevanceMetrics.precisionAt5,
    modes.hybrid.relevanceMetrics.precisionAt5,
  );
  const { p50, p95 } = modes.hybrid.warmDevelopmentTiming.latencyMs;
  const meetsTarget = precision.percentagePointChange > 0 && p50 < 1;
  const percent = fraction => `${(fraction * 100).toFixed(4).replace(/\.?0+$/, "")}%`;
  return {
    baselineKeywordPrecisionAt5: precision.before,
    finalHybridPrecisionAt5: precision.after,
    improvementPercentagePoints: precision.percentagePointChange,
    relativePercentageImprovement: precision.relativePercentageChange,
    warmDevelopmentHybridLatencyMs: { p50, p95 },
    publishedDocuments: catalogSize,
    independentlyLabeledQueries: review.independentlyLabeledQueries,
    implementationVersion: version.implementationSha256,
    meetsTarget,
    resumeBullet: meetsTarget
      ? `Designed a hybrid du’a search pipeline combining lexical matching and vector similarity, improving held-out Precision@5 from ${percent(precision.before)} to ${percent(precision.after)} over keyword-only retrieval with a ${p50} ms warm median search latency.`
      : null,
    limitations: [
      "The small held-out set yields a point estimate for this catalog and these prompts.",
      "One human reviewer supplied the grades. Inter-reviewer agreement was not measured.",
      "Comparable latency uses repeated development queries on the reported machine and excludes rendering, network transfer and model initialization.",
    ],
  };
}

export async function evaluate(args = process.argv.slice(2)) {
  const { values: options } = parseArgs({ args, options: {
    judgments: { type: "string" },
    split: { type: "string", default: "development" },
    details: { type: "boolean" },
    freeze: { type: "string" },
    frozen: { type: "string" },
  } });
  const { split } = options;
  if (options.freeze !== undefined && (!options.freeze || split !== "development" || options.frozen !== undefined || options.details)) {
    throw new Error("Use --freeze <path> with optional --judgments <path>.");
  }
  if (split === "holdout" && !options.frozen) throw new Error("Holdout evaluation requires --frozen <path>.");
  if (split !== "holdout" && options.frozen !== undefined) throw new Error("--frozen requires --split holdout.");

  const { data, path: judgmentsPath } = await openEvaluation(options.judgments);
  const selected = selectQueries(data, split);
  const development = split === "development" ? selected : selectQueries(data, "development");
  const review = reviewStatus(selected);
  const developmentReview = split === "development" ? review : reviewStatus(development);
  const freezeRequested = options.freeze !== undefined;
  if ((freezeRequested || split === "holdout") && developmentReview.pendingQueries) {
    return {
      status: "pending human evaluation",
      pendingSplit: "development",
      ...developmentReview,
      relevanceMetrics: null,
      labelingCommand: labelingCommand("development", options.judgments),
    };
  }

  const [baseline, search] = await Promise.all([openFrozenBaseline(selected), openEvaluationSearch()]);
  if (!baseline.rankings) throw new Error(baseline.status);
  const version = await evaluationFingerprint(data.queries, development, baseline.sha256, search.file);
  if (freezeRequested) {
    const path = resolve(options.freeze);
    const manifest = await freezeEvaluation(path, version);
    return { status: "frozen", path, ...manifest };
  }

  const manifest = split === "holdout" ? await requireFreeze(resolve(options.frozen), version) : null;
  if (manifest && review.pendingQueries) return {
    status: "pending human evaluation",
    pendingSplit: "holdout",
    ...review,
    relevanceMetrics: null,
    labelingCommand: labelingCommand("holdout", options.judgments),
  };

  const index = measureIndex(search.model, publishedDuas);
  const warmed = measureSearch(search.rank, development, benchmarkRounds);
  const report = {
    status: review.pendingQueries ? "pending human evaluation" : "evaluated",
    split,
    publishedDocuments: catalogSize,
    ...review,
    ...(review.pendingQueries ? { labelingCommand: labelingCommand(split, options.judgments) } : {}),
    metricPolicy,
    environment: describeEnvironment(),
    retrieval: describeRetrieval(),
    version,
    judgments: { path: resolve(judgmentsPath), splitSha256: judgmentsFingerprint(selected) },
    semanticAsset: describeSemanticAsset(search.file),
    index: {
      lexicalIndexBuildMs: roundMs(search.indexBuildMs),
      semanticModelReadAndDecodeMs: roundMs(search.modelReadAndDecodeMs),
      ...index,
    },
    warmBenchmark: { split: "development", queryCount: development.length, ...benchmarkRounds },
  };

  if (!manifest) return { ...report, modes: compareModes(selected, baseline, warmed, warmed, split, options.details) };

  const holdoutId = sha256(JSON.stringify(queryPlan(selected)));
  const reportPath = fileURLToPath(new URL(`../test-results/dua-search-holdout-${holdoutId}.json`, import.meta.url));
  const final = await saveFinalEvaluation(reportPath, manifest, () => {
    const observed = measureSearch(search.rank, selected, finalPass);
    const modes = compareModes(selected, baseline, observed, warmed, split, true);
    return {
      ...report,
      finalReportPath: reportPath,
      heldoutSinglePass: { split, queryCount: selected.length, ...finalPass },
      modes,
      resumeEvidence: resumeEvidence(modes, version, review),
    };
  });
  if (!options.details) {
    for (const mode of searchModes) delete final.modes[mode].perQuery;
  }
  return final;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(await evaluate(), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
