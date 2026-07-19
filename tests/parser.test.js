"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const parser = require("../parser.js");

const fixturesDir = path.join(__dirname, "fixtures");

const historyHtml = fs.readFileSync(path.join(fixturesDir, "sample-history.html"), "utf8");
const watchLaterHtml = fs.readFileSync(path.join(fixturesDir, "sample-watch-later.html"), "utf8");

const history = parser.parseQueueFromHtml(historyHtml, "history");
const watchLater = parser.parseQueueFromHtml(watchLaterHtml, "watchLater");
const queue = parser.dedupeAndOrder(history, watchLater, 10);

assert.equal(history.length, 1);
assert.equal(history[0].id, "history1");
assert.equal(history[0].progressPercent, 42);
assert.equal(history[0].source, "history");

assert.equal(watchLater.length, 2);
assert.equal(watchLater[0].id, "watch1");
assert.equal(watchLater[0].thumbnail, "https://i.ytimg.com/vi/watch1/hqdefault.jpg");
assert.equal(watchLater[0].setVideoId, "SET_WATCH1");
assert.equal(watchLater[0].durationSeconds, 428); // 7:08

assert.deepEqual(queue.map((item) => item.id), ["history1", "watch1"]);

// parseDurationText
assert.equal(parser.parseDurationText("12:50"), 770);
assert.equal(parser.parseDurationText("1:02:03"), 3723);
assert.equal(parser.parseDurationText("0:45"), 45);
assert.equal(parser.parseDurationText(""), null);
assert.equal(parser.parseDurationText("LIVE"), null);

console.log("parser tests passed");
