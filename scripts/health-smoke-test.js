#!/usr/bin/env node
"use strict";

const baseUrl = String(process.env.GALAXY_BASE_URL || "http://localhost:3000").replace(/\/+$/, "");
const timeoutMs = Math.max(1000, Number(process.env.SMOKE_TIMEOUT_MS || 10000));

async function check(path, validate) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();
  try {
    const response = await fetch(baseUrl + path, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal
    });
    const elapsedMs = Date.now() - started;
    const body = await response.json().catch(() => null);
    const passed = response.ok && validate(body);
    return {
      name: path,
      passed,
      status: response.status,
      elapsedMs,
      requestId: response.headers.get("x-request-id") || undefined,
      detail: passed ? "OK" : (body?.status || body?.error || "Unexpected response")
    };
  } catch (error) {
    return {
      name: path,
      passed: false,
      elapsedMs: Date.now() - started,
      detail: error.name === "AbortError" ? `Timed out after ${timeoutMs}ms` : error.message
    };
  } finally {
    clearTimeout(timer);
  }
}

(async () => {
  console.log(`Galaxy health smoke test: ${baseUrl}`);
  const results = await Promise.all([
    check("/api/health", (body) => body?.ok === true && body?.status === "alive"),
    check("/api/health/ready", (body) => body?.ok === true && body?.status === "ready" && body?.database === "connected")
  ]);
  for (const result of results) {
    const label = result.passed ? "PASS" : "FAIL";
    console.log(`[${label}] ${result.name} — ${result.status ?? "no response"} — ${result.elapsedMs}ms — ${result.detail}`);
    if (result.requestId) console.log(`       request ID: ${result.requestId}`);
  }
  const failures = results.filter((result) => !result.passed).length;
  console.log(failures ? `\\nGalaxy health check failed (${failures}/${results.length}).` : "\\nGalaxy health checks passed.");
  process.exitCode = failures ? 1 : 0;
})();
