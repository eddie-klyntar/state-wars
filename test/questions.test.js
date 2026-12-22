import test from "node:test";
import assert from "node:assert/strict";
import { QUESTIONS, CATEGORIES, buildQuestionSet } from "../src/questions.js";

test("question bank contains 60 complete questions: 12 per category", () => {
  assert.equal(QUESTIONS.length, 60);
  for (const category of CATEGORIES) {
    assert.equal(QUESTIONS.filter((question) => question.category === category.id).length, 12);
  }
});

test("every question has four distinct choices and a valid answer index", () => {
  for (const question of QUESTIONS) {
    assert.ok(question.id);
    assert.ok(question.prompt.length > 10);
    assert.equal(question.options.length, 4, question.id);
    assert.equal(new Set(question.options).size, 4, question.id);
    assert.ok(Number.isInteger(question.answer) && question.answer >= 0 && question.answer <= 3, question.id);
    assert.ok(question.explanation.length > 20, question.id);
  }
});

test("each match receives one question from each of the five categories", () => {
  for (let run = 0; run < 50; run += 1) {
    const set = buildQuestionSet();
    assert.equal(set.length, 5);
    assert.deepEqual(set.map((question) => question.category), CATEGORIES.map((category) => category.id));
    assert.equal(new Set(set.map((question) => question.id)).size, 5);
  }
});
