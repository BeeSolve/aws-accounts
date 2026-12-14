import assert from "node:assert/strict";
import test from "node:test";

import { mapWithConcurrency } from "./helpers.js";

test("mapWithConcurrency keeps input order regardless of completion order", async () => {
  const result = await mapWithConcurrency({
    items: [30, 1, 10, 2],
    concurrency: 3,
    mapper: async (delayMs, index) => {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      return `${index}:${delayMs}`;
    },
  });

  assert.deepEqual(result, ["0:30", "1:1", "2:10", "3:2"]);
});

test("mapWithConcurrency never exceeds the concurrency limit and uses all slots", async () => {
  let inFlight = 0;
  let maxInFlight = 0;

  await mapWithConcurrency({
    items: Array.from({ length: 20 }, (_, index) => index),
    concurrency: 4,
    mapper: async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 2));
      inFlight--;
    },
  });

  assert.equal(maxInFlight, 4);
});

test("mapWithConcurrency handles empty input and limits larger than the input", async () => {
  assert.deepEqual(
    await mapWithConcurrency({ items: [], concurrency: 5, mapper: async () => 1 }),
    [],
  );
  assert.deepEqual(
    await mapWithConcurrency({ items: [1, 2], concurrency: 50, mapper: async (item) => item * 2 }),
    [2, 4],
  );
});

test("mapWithConcurrency rejects with the first failure", async () => {
  await assert.rejects(
    () =>
      mapWithConcurrency({
        items: [1, 2, 3],
        concurrency: 2,
        mapper: async (item) => {
          if (item === 2) throw new Error("boom");
          return item;
        },
      }),
    /boom/,
  );
});

test("mapWithConcurrency rejects invalid concurrency", async () => {
  for (const concurrency of [0, -1, 1.5, Number.NaN]) {
    await assert.rejects(
      () => mapWithConcurrency({ items: [1], concurrency, mapper: async (item) => item }),
      /positive integer/,
    );
  }
});
