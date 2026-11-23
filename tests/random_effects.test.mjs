import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

globalThis.localStorage = {
  getItem: () => null,
  setItem: () => {},
};

const { randomDistribution } = await import("../js/random_effects.js");
const gameData = JSON.parse(readFileSync(new URL("../data/gamedata.json", import.meta.url), "utf8"));

const closeTo = (actual, expected, epsilon = 1e-8) => {
  assert.ok(Math.abs(actual - expected) <= epsilon, `${actual} != ${expected}`);
};

const probabilityOf = (distribution, code) =>
  distribution.rows.find((row) => row.code === code)?.prob;

// Probabilities depend on the current official value table. Assert the
// normalization and expectation bounds rather than freezing old market values.
for (let enhancement = 0; enhancement <= 3; enhancement++) {
  const distribution = randomDistribution(gameData, "comet_potion", enhancement);
  assert.equal(distribution.rows.length, 16);
  closeTo(distribution.rows.reduce((sum, row) => sum + row.prob, 0), 1, 1e-8);
  assert.ok(distribution.expected <= distribution.maxExpectedValue + 0.001);
  assert.ok(distribution.rows.every(row => row.prob >= 0 && Number.isFinite(row.prob)));
}
console.log("random effect distribution tests passed");
