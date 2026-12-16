/**
 * Pure-TS Spaced Repetition Scheduler for Guitar Home (Milestone 8 / LOV-276).
 * Manages `ReviewItem` (`due_at`, `interval`, `ease`, `last_score`) across
 * phrases, lesson loops, songs, and technique drills so weak items resurface
 * sooner and clean/mastered items space out deterministically.
 *
 * Zero React, Next.js, DOM, or Node-only dependencies.
 */

import {
  ReviewItemSchema,
  type ReviewItem,
  type TargetTypeSchema,
} from "../schema/entities";
import type { z } from "zod";

export type ReviewTargetType = z.infer<typeof TargetTypeSchema>;

export const DEFAULT_REVIEW_EASE = 2.5;
export const MIN_REVIEW_EASE = 1.3;
export const MAX_REVIEW_EASE = 3.2;
export const MAX_REVIEW_INTERVAL_DAYS = 90;

const MS_PER_DAY = 86_400_000;

export type ReviewScoreBand = "struggle" | "passing" | "mastery";
export type ReviewDueStatus = "overdue" | "due_today" | "upcoming";

export interface ScheduleReviewOptions {
  /** Target type (required when creating a brand-new ReviewItem). */
  targetType?: ReviewTargetType;
  /** Target ID (required when creating a brand-new ReviewItem). */
  targetId?: string;
  /** Deterministic ReviewItem ID when creating a brand-new item. */
  id?: string;
  /** Reference ISO timestamp for when the review occurred. Defaults to now. */
  reviewedAtIso?: string;
}

export interface ReviewScheduleResult {
  item: ReviewItem;
  band: ReviewScoreBand;
  previousInterval: number;
  nextIntervalDays: number;
  easeDelta: number;
  guidance: string;
}

export interface ReviewItemUrgency {
  item: ReviewItem;
  status: ReviewDueStatus;
  isDue: boolean;
  /** Positive if overdue, 0 if due right now, negative if upcoming. */
  overdueDays: number;
  /** Higher score = higher priority in the daily review queue. */
  urgencyScore: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function round2(v: number): number {
  return Number(v.toFixed(2));
}

/**
 * Classifies a 0-100 attempt score into struggle, passing, or mastery bands.
 */
export function classifyReviewScoreBand(score: number): ReviewScoreBand {
  const s = clamp(score, 0, 100);
  if (s < 70) return "struggle";
  if (s < 88) return "passing";
  return "mastery";
}

/**
 * Generates a deterministic review item ID for a given `(targetType, targetId)` pair.
 */
export function buildReviewItemId(
  targetType: ReviewTargetType,
  targetId: string,
): string {
  return `review-${targetType}-${targetId}`;
}

/**
 * Computes the next spaced-repetition schedule (`due_at`, `interval`, `ease`, `last_score`)
 * for a `ReviewItem` after a scored attempt (0..100).
 *
 * Rules:
 *  - Struggle (< 70): resets interval short (0.5d if < 50, 1d if 50..69.9) and lowers ease
 *    so weak spots resurface immediately.
 *  - Passing (70..87.9): modest interval growth (1d -> 2d -> prev * max(1.25, ease * 0.8))
 *    with gentle ease calibration.
 *  - Mastery (>= 88): strong interval expansion (3d/4d -> 6d -> prev * ease) and ease boost
 *    so clean items space out cleanly (capped at 90 days).
 */
export function scheduleReviewItem(
  existing: ReviewItem | null,
  rawScore: number,
  options: ScheduleReviewOptions = {},
): ReviewScheduleResult {
  const score = round2(clamp(rawScore, 0, 100));
  const reviewedAtIso = options.reviewedAtIso ?? new Date().toISOString();
  const reviewedAtMs = Date.parse(reviewedAtIso);
  if (!Number.isFinite(reviewedAtMs)) {
    throw new Error(`Invalid reviewedAtIso timestamp: ${reviewedAtIso}`);
  }

  const targetType = existing?.target_type ?? options.targetType;
  const targetId = existing?.target_id ?? options.targetId;
  if (!targetType || !targetId) {
    throw new Error(
      "scheduleReviewItem requires targetType and targetId when existing is null",
    );
  }

  const id = existing?.id ?? options.id ?? buildReviewItemId(targetType, targetId);
  const prevInterval = existing?.interval ?? 0;
  const prevEase = existing?.ease ?? DEFAULT_REVIEW_EASE;
  const band = classifyReviewScoreBand(score);

  let nextInterval: number;
  let nextEase: number;
  let guidance: string;

  if (band === "struggle") {
    if (score < 50) {
      nextInterval = 0.5;
      nextEase = clamp(prevEase - 0.3, MIN_REVIEW_EASE, MAX_REVIEW_EASE);
      guidance =
        "Errors clustered (< 50%). Resurfaced in 12 hours — retry at 80% speed.";
    } else {
      nextInterval = 1;
      nextEase = clamp(prevEase - 0.2, MIN_REVIEW_EASE, MAX_REVIEW_EASE);
      guidance =
        "Needs reinforcement (< 70%). Scheduled for tomorrow — keep tempo controlled.";
    }
  } else if (band === "passing") {
    if (prevInterval < 1) {
      nextInterval = score >= 80 ? 2 : 1;
    } else {
      const growthFactor = Math.max(1.25, prevEase * 0.8);
      nextInterval = Math.min(
        MAX_REVIEW_INTERVAL_DAYS,
        Math.max(prevInterval + 1, prevInterval * growthFactor),
      );
    }
    const easeAdj = score >= 82 ? 0.05 : -0.05;
    nextEase = clamp(prevEase + easeAdj, MIN_REVIEW_EASE, MAX_REVIEW_EASE);
    guidance =
      "Solid passing take. Interval modestly extended; hold tempo until 3 clean passes.";
  } else {
    // Mastery (>= 88)
    const masteryBonus = score >= 95 ? 1.15 : 1.0;
    if (prevInterval < 1) {
      nextInterval = score >= 95 ? 4 : 3;
    } else if (prevInterval < 3) {
      nextInterval = 6;
    } else {
      nextInterval = Math.min(
        MAX_REVIEW_INTERVAL_DAYS,
        prevInterval * prevEase * masteryBonus,
      );
    }
    nextEase = clamp(
      prevEase + (score >= 95 ? 0.15 : 0.1),
      MIN_REVIEW_EASE,
      MAX_REVIEW_EASE,
    );
    guidance =
      "Clean mastery take! Interval spaced out — ready to challenge a higher tempo ceiling.";
  }

  const roundedInterval = round2(nextInterval);
  const roundedEase = round2(nextEase);
  const dueAtIso = new Date(
    reviewedAtMs + Math.round(roundedInterval * MS_PER_DAY),
  ).toISOString();

  const item = ReviewItemSchema.parse({
    id,
    target_type: targetType,
    target_id: targetId,
    due_at: dueAtIso,
    interval: roundedInterval,
    ease: roundedEase,
    last_score: score,
  });

  return {
    item,
    band,
    previousInterval: prevInterval,
    nextIntervalDays: roundedInterval,
    easeDelta: round2(roundedEase - prevEase),
    guidance,
  };
}

/**
 * Evaluates due status and priority urgency for a `ReviewItem` as of `nowIso`.
 */
export function evaluateReviewUrgency(
  item: ReviewItem,
  nowIso: string = new Date().toISOString(),
): ReviewItemUrgency {
  const nowMs = Date.parse(nowIso);
  const dueMs = Date.parse(item.due_at);
  const overdueDays = round2((nowMs - dueMs) / MS_PER_DAY);
  const nowDate = new Date(nowMs).toISOString().slice(0, 10);
  const dueDate = new Date(dueMs).toISOString().slice(0, 10);

  let status: ReviewDueStatus;
  let isDue: boolean;

  if (dueMs <= nowMs) {
    status = dueDate < nowDate ? "overdue" : "due_today";
    isDue = true;
  } else if (dueDate === nowDate) {
    status = "due_today";
    isDue = true;
  } else {
    status = "upcoming";
    isDue = false;
  }

  // Prioritize: due items first, then most overdue, then lowest last_score
  const weaknessBonus = item.last_score !== null ? (100 - item.last_score) * 0.5 : 25;
  const urgencyScore = round2(
    (isDue ? 1000 : 0) + overdueDays * 20 + weaknessBonus,
  );

  return {
    item,
    status,
    isDue,
    overdueDays,
    urgencyScore,
  };
}

/**
 * Sorts `ReviewItem`s with highest-urgency due items first, followed by upcoming items soonest-first.
 */
export function sortReviewQueue(
  items: readonly ReviewItem[],
  nowIso: string = new Date().toISOString(),
): ReviewItemUrgency[] {
  return items
    .map((item) => evaluateReviewUrgency(item, nowIso))
    .sort((a, b) => {
      if (a.isDue !== b.isDue) return a.isDue ? -1 : 1;
      if (a.isDue && b.isDue) {
        if (b.urgencyScore !== a.urgencyScore) {
          return b.urgencyScore - a.urgencyScore;
        }
      }
      return a.item.due_at.localeCompare(b.item.due_at);
    });
}

/**
 * Formats an interval in days into a compact human-readable label (e.g. "12h", "1d", "6d").
 */
export function formatReviewInterval(intervalDays: number): string {
  if (intervalDays < 1) {
    const hours = Math.max(1, Math.round(intervalDays * 24));
    return `${hours}h`;
  }
  if (intervalDays === 1) return "1 day";
  return `${Number(intervalDays.toFixed(1))} days`;
}
