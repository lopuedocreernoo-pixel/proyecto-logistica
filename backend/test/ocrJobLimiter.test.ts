import assert from "node:assert/strict";
import test from "node:test";
import { OcrCapacityError, OcrJobLimiter } from "../src/services/ocrJobLimiter";

test("limits concurrent jobs, queues in order, and releases capacity", async () => {
  const limiter = new OcrJobLimiter(1, 2);
  const releaseFirst = await limiter.acquire();
  let secondStarted = false;
  const secondJob = limiter.acquire().then((release) => {
    secondStarted = true;
    return release;
  });

  assert.equal(secondStarted, false);
  releaseFirst();
  const releaseSecond = await secondJob;
  assert.equal(secondStarted, true);
  releaseSecond();

  const releaseThird = await limiter.acquire();
  releaseThird();
});

test("rejects jobs beyond the configured queue", async () => {
  const limiter = new OcrJobLimiter(1, 1);
  const release = await limiter.acquire();
  const queued = limiter.acquire();

  await assert.rejects(limiter.acquire(), OcrCapacityError);
  release();
  (await queued)();
});

test("validates concurrency limits", () => {
  assert.throws(() => new OcrJobLimiter(0, 1), /enteros válidos/);
  assert.throws(() => new OcrJobLimiter(1, -1), /enteros válidos/);
});
