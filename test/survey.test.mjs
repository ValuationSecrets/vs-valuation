import { test } from "node:test";
import assert from "node:assert/strict";
import { conditionFromRooms, photoCrossCheck, surveyRooms } from "../worker.js";

const all = (v) => surveyRooms({ kitchen: v, bathroom: v, decoration: v, floors: v, windows_doors: v, heating: v, electrics: v, damp_structure: v, outside: v });

test("condition from room ratings", () => {
  assert.equal(conditionFromRooms(all("high_end")), 5);
  assert.equal(conditionFromRooms(all("good")), 4);
  assert.equal(conditionFromRooms(all("fair")), 2);
  assert.equal(conditionFromRooms(all("poor")), 1);
  assert.equal(conditionFromRooms({ ...all("good"), kitchen: "fair", bathroom: "fair", decoration: "fair" }), 3);
  assert.equal(conditionFromRooms({ ...all("good"), bathroom: "poor" }), 2);
  assert.equal(conditionFromRooms({ ...all("good"), heating: "poor", electrics: "poor" }), 1);
  assert.equal(conditionFromRooms(surveyRooms({ outside: "good", floors: "good", decoration: "good" })), null);
  assert.equal(conditionFromRooms(surveyRooms({ kitchen: "good" })), null);
});

test("refresh cost is only a loose flag", () => {
  assert.equal(photoCrossCheck(100000, 120000, { low: 8000, high: 12000 }).flag, null);
  const c = photoCrossCheck(115000, 120000, { low: 8000, high: 12000 });
  assert.equal(c.cosmeticCost, 11000);
  assert.equal(c.flag, "uplift_below_cost");
  assert.equal(photoCrossCheck(100000, 120000, null), null);
});

test("survey prompt parts only sent when switched on", async () => {
  const { surveyPrompt } = await import("../worker.js");
  const t = "A [[S]]rooms[[/S]]B";
  assert.equal(surveyPrompt(t, {}), "A B");
  assert.equal(surveyPrompt(t, { AVM_PHOTO_SURVEY: "1" }), "A roomsB");
});
