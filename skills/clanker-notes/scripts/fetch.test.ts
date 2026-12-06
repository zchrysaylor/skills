import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { chicago, isoDate, renderTranscript, timestamp, youtubeId } from "./fetch.ts";

const cli = fileURLToPath(new URL("./fetch.ts", import.meta.url));
const videoUrl = "https://www.youtube.com/watch?v=zjkBMFhNj_g";

describe("fetch", () => {
  it("recognizes every YouTube link form", () => {
    for (const url of [
      "https://www.youtube.com/watch?v=zjkBMFhNj_g&t=754s",
      "https://youtu.be/zjkBMFhNj_g?si=abc",
      "https://m.youtube.com/watch?v=zjkBMFhNj_g",
      "https://www.youtube.com/shorts/zjkBMFhNj_g",
      "https://www.youtube.com/live/zjkBMFhNj_g",
    ]) assert.equal(youtubeId(url), "zjkBMFhNj_g", url);
    assert.equal(youtubeId("https://lalitm.com/post/git-history/"), null);
    assert.equal(youtubeId("ftp://youtu.be/zjkBMFhNj_g"), null);
  });

  it("requires local captions and rejects a remote captions path", () => {
    const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", timeout: 5000 });
    const missing = run(videoUrl);
    assert.equal(missing.status, 2, missing.stderr);
    assert.match(missing.stderr, /<local-captions\.json3>/);
    const remote = run(videoUrl, "https://www.youtube.com/captions.json3");
    assert.equal(remote.status, 1, remote.stderr);
    assert.equal(JSON.parse(remote.stdout).error, "BadPath");
  });

  it("formats local captions and metadata with Node permissions enabled", (t) => {
    const dir = mkdtempSync(join(realpathSync(tmpdir()), "clanker-notes-test-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const captions = join(dir, "captions.json3");
    const metadata = join(dir, "info.json");
    writeFileSync(captions, JSON.stringify({ events: [{ tStartMs: 65_000, segs: [{ utf8: "first topic" }] }] }));
    writeFileSync(metadata, JSON.stringify({
      title: "Local test", channel: "Jane Smith", upload_date: "20261130",
      chapters: [{ start_time: 60, title: "Topic" }],
    }));
    const run = (...args: string[]) => spawnSync(process.execPath, [
      "--permission", `--allow-fs-read=${realpathSync(cli)}`, `--allow-fs-read=${dir}`, `--allow-fs-write=${dir}`,
      realpathSync(cli), videoUrl, captions, ...args,
    ], { encoding: "utf8", timeout: 5000, env: { ...process.env, TMPDIR: dir, TMP: dir, TEMP: dir } });
    const result = run(metadata);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const { contentPath, citation, url } = JSON.parse(result.stdout);
    assert.equal(url, videoUrl);
    assert.equal(citation, `Smith, Jane. "Local test." YouTube video. November 30, 2026. <${videoUrl}>.`);
    assert.match(readFileSync(contentPath, "utf8"), /### 1:00 Topic\n\n\[1:05\] first topic/);

    const withoutMetadata = run();
    assert.equal(withoutMetadata.status, 0, withoutMetadata.stderr || withoutMetadata.stdout);
    assert.match(readFileSync(JSON.parse(withoutMetadata.stdout).contentPath, "utf8"), /\[1:05\] first topic/);

    const remote = run("https://www.youtube.com/info.json");
    assert.equal(remote.status, 1, remote.stderr);
    assert.equal(JSON.parse(remote.stdout).error, "BadPath");
  });

  it("renders windows of speech under chapter headings", () => {
    const json3 = {
      events: [
        { tStartMs: 0, segs: [{ utf8: "hello" }, { utf8: " everyone" }] },
        { tStartMs: 2000, aAppend: 1, segs: [{ utf8: "\n" }] },
        { tStartMs: 10_000, segs: [{ utf8: "welcome" }] },
        { tStartMs: 65_000, segs: [{ utf8: "first topic" }] },
        { tStartMs: 99_000, segs: [{ utf8: "more" }] },
      ],
    };
    assert.equal(
      renderTranscript(json3, [{ start: 60, title: "Topic" }], 30),
      "[0:00] hello everyone welcome\n\n### 1:00 Topic\n\n[1:05] first topic\n[1:39] more",
    );
  });

  it("writes Chicago entries with a clickable URL", () => {
    const base = { durationSeconds: null, accessed: "2026-11-30" };
    assert.equal(
      chicago({ ...base, title: "But what is a neural network?", author: "3Blue1Brown", published: "2017-10-05", durationSeconds: 1131, url: "https://www.youtube.com/watch?v=aircAruvnKk" }),
      `3Blue1Brown. "But what is a neural network?" YouTube video, 18:51. October 5, 2017. <https://www.youtube.com/watch?v=aircAruvnKk>.`,
    );
    assert.equal(
      chicago({ ...base, title: "Notes", author: "Jane Smith", published: null, url: "https://youtu.be/zjkBMFhNj_g" }),
      `Smith, Jane. "Notes." YouTube video. Accessed November 30, 2026. <https://youtu.be/zjkBMFhNj_g>.`,
    );
  });

  it("formats timestamps and dates", () => {
    assert.equal(timestamp(754), "12:34");
    assert.equal(timestamp(3723), "1:02:03");
    assert.equal(isoDate("20231123"), "2023-11-23");
    assert.equal(isoDate("2023-04-10T00:00:00+10:00"), "2023-04-10");
  });
});
