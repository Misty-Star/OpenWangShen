import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import { chromium } from "playwright";

// The test runner merges V8 files in NODE_V8_COVERAGE across test workers.
// Playwright serializes callbacks as "(function ...)" in a separate V8 isolate.
const directory = process.env.NODE_V8_COVERAGE;
const sourceDirectory = new URL("../src/", import.meta.url);
let sources;

function readSources() {
  return readdirSync(sourceDirectory)
    .filter((name) => name.endsWith(".ts"))
    .map((name) => {
      const url = new URL(name, sourceDirectory);
      return {
        url: url.href,
        code: stripTypeScriptTypes(readFileSync(url, "utf8"), {
          sourceUrl: url.href,
        }),
      };
    });
}

function mapCallback(entry) {
  if (
    !/^\((?:async )?function \w+\(/.test(entry.source) ||
    !entry.source.endsWith(")")
  )
    return;
  const callback = entry.source.slice(1, -1);
  sources ??= readSources();
  const matches = sources.filter(({ code }) => code.includes(callback));
  if (matches.length !== 1) return;
  const [{ code, url }] = matches;
  const start = code.indexOf(callback);
  if (start !== code.lastIndexOf(callback)) return;
  // Type stripping in strip-only mode preserves UTF-16 source offsets.
  // Ignore the eval wrapper; it doesn't correspond to any application code.
  const functions = entry.functions
    .filter((fn) => fn.ranges[0].startOffset > 0)
    .map((fn) => ({
      ...fn,
      ranges: fn.ranges.map(({ startOffset, endOffset, count }) => ({
        startOffset: startOffset + start - 1,
        endOffset: endOffset + start - 1,
        count,
      })),
    }));
  // Keep the module scope first, as in Node's own V8 output. Zero means
  // Chromium did not run the module; Node supplies its actual module count.
  functions.unshift({
    functionName: "",
    isBlockCoverage: false,
    ranges: [{ startOffset: 0, endOffset: code.length, count: 0 }],
  });
  return { url, functions };
}

// Coverage is confined to the local Chromium instances opened by tests.
if (directory) {
  let sequence = 0;
  const launch = chromium.launch.bind(chromium);
  chromium.launch = async (...args) => {
    const browser = await launch(...args);
    const pages = [];
    const newPage = browser.newPage.bind(browser);
    browser.newPage = async (...options) => {
      const page = await newPage(...options);
      await page.coverage.startJSCoverage({
        reportAnonymousScripts: true,
        resetOnNavigation: false,
      });
      pages.push(page);
      return page;
    };
    const close = browser.close.bind(browser);
    browser.close = async (...options) => {
      try {
        for (const page of pages.splice(0)) {
          if (page.isClosed()) continue;
          const entries = await page.coverage.stopJSCoverage();
          const result = entries.map(mapCallback).filter(Boolean);
          if (result.length) {
            const name = `coverage-${process.pid}-${Date.now()}-${++sequence}.json`;
            writeFileSync(join(directory, name), JSON.stringify({ result }));
          }
        }
      } finally {
        await close(...options);
      }
    };
    return browser;
  };
}
