#!/usr/bin/env node
/**
 * Formats local YouTube captions for clanker-notes. The URL is used only for the citation.
 *
 *   node fetch.ts <youtube-video-url> <local-captions.json3> [local-info.json]
 */
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Metadata and transcript path printed on success. */
type FormattedVideo = {
  readonly kind: "video";
  readonly url: string;
  readonly title: string;
  readonly author: string | null;
  readonly published: string | null;
  readonly durationSeconds: number | null;
  readonly words: number;
  /** The Chicago notes-and-bibliography entry, for the note's `[^1]`. */
  readonly citation: string;
  /** Markdown with the video's description, chapters, and timestamped transcript. */
  readonly contentPath: string;
};

type LocalError = "BadUrl" | "BadPath" | "ReadFailed" | "InvalidJson" | "NoCaptions" | "WriteFailed";

type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: LocalError; readonly message: string };

// ── Pure parts ──────────────────────────────────────────────────────────────

/**
 * The YouTube video id of a watch, youtu.be, shorts, live or embed URL.
 *
 * @param input - A URL.
 * @returns The 11-character id, or null for anything that isn't a YouTube video.
 */
export function youtubeId(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase().replace(/^(www|m|music)\./, "");
  const parts = url.pathname.split("/").filter((p) => p !== "");
  const id =
    host === "youtu.be"
      ? parts[0]
      : host === "youtube.com" || host === "youtube-nocookie.com"
        ? parts[0] === "watch"
          ? url.searchParams.get("v")
          : ["shorts", "live", "embed", "v"].includes(parts[0] ?? "")
            ? parts[1]
            : undefined
        : undefined;
  return id !== undefined && id !== null && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
}

/**
 * Turn a YouTube json3 caption file into a transcript: `### m:ss Chapter` headings and one `[m:ss] text` line per
 * `windowSeconds` of speech.
 *
 * @param data - Parsed JSON from the caption file.
 * @param chapters - The video's chapters, possibly none.
 * @param windowSeconds - How much speech one line holds.
 * @returns The transcript, empty when the file has no text.
 */
export function renderTranscript(
  data: unknown,
  chapters: ReadonlyArray<{ readonly start: number; readonly title: string }>,
  windowSeconds: number,
): string {
  const events = typeof data === "object" && data !== null && "events" in data && Array.isArray(data.events) ? data.events : [];
  const cues: Array<{ start: number; text: string }> = [];
  for (const e of events) {
    if (typeof e !== "object" || e === null || !("tStartMs" in e) || typeof e.tStartMs !== "number" || !("segs" in e) || !Array.isArray(e.segs)) continue;
    const text = e.segs
      .map((s: unknown) => (typeof s === "object" && s !== null && "utf8" in s && typeof s.utf8 === "string" ? s.utf8 : ""))
      .join("")
      .replace(/\s+/g, " ")
      .trim();
    if (text !== "") cues.push({ start: Math.floor(e.tStartMs / 1000), text });
  }
  cues.sort((a, b) => a.start - b.start);

  const pending = [...chapters].sort((a, b) => a.start - b.start);
  const lines: string[] = [];
  let lineStart: number | null = null;
  let words: string[] = [];
  const flush = () => {
    if (lineStart !== null && words.length > 0) lines.push(`[${timestamp(lineStart)}] ${words.join(" ")}`);
    lineStart = null;
    words = [];
  };
  for (const cue of cues) {
    if (pending[0] !== undefined && cue.start >= pending[0].start) {
      flush();
      while (pending[0] !== undefined && cue.start >= pending[0].start) {
        const chapter = pending.shift();
        if (chapter !== undefined) lines.push("", `### ${timestamp(chapter.start)} ${chapter.title}`, "");
      }
    }
    if (lineStart !== null && cue.start - lineStart >= windowSeconds) flush();
    lineStart ??= cue.start;
    words.push(cue.text);
  }
  flush();
  return lines.join("\n").trim();
}

/**
 * Seconds as YouTube writes them: `m:ss`, or `h:mm:ss` from an hour.
 *
 * @param totalSeconds - Seconds.
 * @returns The timestamp.
 */
export function timestamp(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/**
 * Turn a compact `YYYYMMDD` date or an ISO timestamp into `YYYY-MM-DD`.
 *
 * @param input - The date text, or null.
 * @returns The ISO date, or null when there is none.
 */
export function isoDate(input: string | null): string | null {
  if (input === null) return null;
  const m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(input.trim());
  return m === null ? null : `${m[1]}-${m[2]}-${m[3]}`;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;
const ORGANIZATION_WORDS = new Set(["inc", "llc", "ltd", "co", "corp", "labs", "lab", "news", "tv", "channel", "podcast", "show", "studio", "studios", "university", "institute", "foundation", "academy", "media", "group", "official", "network", "club", "school", "team", "the", "blog", "magazine", "times", "press"]);

type VideoCitationInput = {
  readonly title: string;
  /** The creator or channel. */
  readonly author: string | null;
  /** `YYYY-MM-DD`, or null. */
  readonly published: string | null;
  readonly durationSeconds: number | null;
  /** `YYYY-MM-DD`, used when there is no publication date. */
  readonly accessed: string;
  readonly url: string;
};

/**
 * A Chicago notes-and-bibliography entry. A name is inverted ("Maganti, Lalit") only when it looks like a person's;
 * channel and organization names stay as they are. The URL is an autolink so it stays clickable in Obsidian.
 *
 * @param input - The Source's details.
 * @returns The entry in Markdown.
 */
export function chicago(input: VideoCitationInput): string {
  const parts: string[] = [];
  const names = input.author === null ? [] : input.author.split(/\s*(?:,|;|\band\b|&)\s*/i).filter((n) => n.trim() !== "");
  if (names.length > 0) parts.push(sentence(joinNames(names)));
  parts.push(`"${sentence(input.title.trim())}"`);
  const date = longDate(input.published);
  parts.push(`YouTube video${input.durationSeconds === null ? "" : `, ${timestamp(input.durationSeconds)}`}.`);
  parts.push(date === null ? `Accessed ${longDate(input.accessed) ?? input.accessed}.` : `${date}.`);
  parts.push(`<${input.url}>.`);
  return parts.join(" ");
}

function joinNames(names: ReadonlyArray<string>): string {
  const [first, ...rest] = names.map((n) => n.trim());
  if (first === undefined) return "";
  const tokens = first.split(/\s+/);
  const personal =
    tokens.length >= 2 &&
    tokens.length <= 3 &&
    tokens.every((t) => /^\p{Lu}[\p{L}'’.-]*$/u.test(t) && t !== t.toUpperCase()) &&
    !tokens.some((t) => ORGANIZATION_WORDS.has(t.toLowerCase()));
  const lead = personal ? `${tokens[tokens.length - 1]}, ${tokens.slice(0, -1).join(" ")}` : first;
  if (rest.length === 0) return lead;
  if (rest.length === 1) return `${lead}, and ${rest[0]}`;
  return `${lead}, ${rest.slice(0, -1).join(", ")}, and ${rest[rest.length - 1]}`;
}

function longDate(iso: string | null): string | null {
  const m = iso === null ? null : /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (m === null) return null;
  return `${MONTHS[Number(m[2]) - 1] ?? "?"} ${Number(m[3])}, ${m[1]}`;
}

function sentence(text: string): string {
  return /[.?!]["”’)]?$/.test(text) ? text : `${text}.`;
}

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// ── Local files ─────────────────────────────────────────────────────────────

async function readJson(path: string, label: string): Promise<Result<unknown>> {
  if (/^[a-z][a-z0-9+.-]*:/i.test(path)) {
    return { ok: false, error: "BadPath", message: `Pass a local filesystem path for ${label}, not a URL.` };
  }
  let contents: string;
  try {
    contents = await readFile(path, "utf8");
  } catch {
    return { ok: false, error: "ReadFailed", message: `Could not read the local ${label} file.` };
  }
  try {
    return { ok: true, value: JSON.parse(contents) as unknown };
  } catch {
    return { ok: false, error: "InvalidJson", message: `The local ${label} file is not valid JSON.` };
  }
}

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === "object" && input !== null && !Array.isArray(input);
}

async function formatVideo(id: string, captions: unknown, metadata: unknown): Promise<Result<FormattedVideo>> {
  const url = `https://www.youtube.com/watch?v=${id}`;
  const info = isRecord(metadata) ? metadata : {};
  const text = (key: string) => {
    const value = info[key];
    return typeof value === "string" && value.trim() !== "" ? value : null;
  };
  const chapters = Array.isArray(info["chapters"])
    ? info["chapters"].flatMap((c: unknown) =>
        typeof c === "object" && c !== null && "start_time" in c && typeof c.start_time === "number" && "title" in c && typeof c.title === "string" ? [{ start: c.start_time, title: c.title }] : [],
      )
    : [];
  const transcript = renderTranscript(captions, chapters, 30);
  if (transcript === "") {
    return { ok: false, error: "NoCaptions", message: "The local JSON3 file has no timestamped caption text." };
  }

  const title = text("title") ?? url;
  const author = text("channel") ?? text("uploader");
  const duration = typeof info["duration"] === "number" ? info["duration"] : null;
  const header = [
    `# ${title}`,
    "",
    `Channel: ${author ?? "unknown"} · Published: ${isoDate(text("upload_date")) ?? "unknown"} · Length: ${duration === null ? "unknown" : timestamp(duration)}`,
    "",
    "## Chapters",
    "",
    chapters.length === 0 ? "(none)" : chapters.map((c) => `- ${timestamp(c.start)} ${c.title}`).join("\n"),
    "",
    "## Description",
    "",
    text("description") ?? "(none)",
    "",
    "## Transcript",
    "",
    transcript,
  ].join("\n");
  const published = isoDate(text("upload_date"));
  let contentPath: string;
  try {
    contentPath = join(await mkdtemp(join(tmpdir(), "clanker-notes-")), `youtube-${id}.md`);
    await writeFile(contentPath, `${header}\n`);
  } catch {
    return { ok: false, error: "WriteFailed", message: "Could not write the formatted transcript." };
  }
  return {
    ok: true,
    value: {
      kind: "video",
      url,
      title,
      author,
      published,
      durationSeconds: duration,
      words: transcript.split(/\s+/).length,
      citation: chicago({ title, author, published, durationSeconds: duration, accessed: today(), url }),
      contentPath,
    },
  };
}

async function main(args: ReadonlyArray<string>): Promise<number> {
  const [target, captionsPath, metadataPath] = args;
  if (target === undefined || captionsPath === undefined || args.length > 3) {
    process.stderr.write("usage: node fetch.ts <youtube-video-url> <local-captions.json3> [local-info.json]\n");
    return 2;
  }
  const id = youtubeId(target);
  if (id === null) return reportError("BadUrl", "Pass a YouTube video URL for the citation.");

  const captions = await readJson(captionsPath, "captions");
  if (!captions.ok) return reportError(captions.error, captions.message);
  const metadata: Result<unknown> = metadataPath === undefined ? { ok: true, value: null } : await readJson(metadataPath, "metadata");
  if (!metadata.ok) return reportError(metadata.error, metadata.message);

  const formatted = await formatVideo(id, captions.value, metadata.value);
  if (!formatted.ok) return reportError(formatted.error, formatted.message);
  process.stdout.write(`${JSON.stringify(formatted.value, null, 2)}\n`);
  return 0;
}

function reportError(error: LocalError, message: string): 1 {
  process.stdout.write(`${JSON.stringify({ error, message }, null, 2)}\n`);
  return 1;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
