#!/usr/bin/env node
// Start the local Open Note voice server (speech-to-text + note formatting) on 127.0.0.1:8765.
//
//   node scripts/voice-server.mjs                 # Qwen3-ASR-1.7B + Qwen3-4B formatter
//   node scripts/voice-server.mjs --fast          # Qwen3-ASR-0.6B (faster, smaller)
//   node scripts/voice-server.mjs --heuristic-only
//   node scripts/voice-server.mjs --with-demo     # also serve .demo on 127.0.0.1:8094
//   node scripts/voice-server.mjs --check         # verify uv, Python 3.12 and the server imports
//
// Python and its packages live in server/.venv, managed by uv. Models download from
// Hugging Face on first start into ~/.cache/huggingface and run locally on Apple Silicon.

import { spawn, spawnSync } from "node:child_process";
import { createReadStream, existsSync, statSync, utimesSync } from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import { homedir } from "node:os";
import { delimiter, dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const serverDir = join(root, "server");
const demoDir = join(root, ".demo");
const PYTHON = "3.12";

const HELP = `Usage: node scripts/voice-server.mjs [options]

Options:
  --host <ip>          Bind address (default 127.0.0.1, env VOICE_SERVER_HOST)
  --port <n>           Port (default 8765, env VOICE_SERVER_PORT)
  --asr-model <id>     Speech model (default mlx-community/Qwen3-ASR-1.7B-8bit)
  --llm-model <id>     Formatter model (default mlx-community/Qwen3-4B-Instruct-2507-4bit)
  --fast               Use mlx-community/Qwen3-ASR-0.6B-8bit
  --heuristic-only     Format with the built-in bilingual rules; skip the LLM
  --no-preload         Load models on the first request instead of at start
  --with-demo          Also serve .demo (run npm run build:demo first)
  --demo-port <n>      Demo port (default 8094)
  --check              Check uv, Python ${PYTHON} and server imports, then exit 0 or 1
  -h, --help           Show this help`;

function parseArgs(argv) {
  const opts = {
    host: process.env.VOICE_SERVER_HOST || "127.0.0.1",
    port: Number(process.env.VOICE_SERVER_PORT || 8765),
    demoPort: 8094,
    env: {},
    withDemo: false,
    check: false,
  };
  const value = (i, flag) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) fail(`${flag} needs a value.`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const [flag, inline] = arg.includes("=") ? arg.split(/=(.*)/s, 2) : [arg, undefined];
    const take = () => (inline !== undefined ? inline : value(i++, flag));
    switch (flag) {
      case "--host": opts.host = take(); break;
      case "--port": opts.port = Number(take()); break;
      case "--demo-port": opts.demoPort = Number(take()); break;
      case "--asr-model": opts.env.VOICE_ASR_MODEL = take(); break;
      case "--llm-model": opts.env.VOICE_LLM_MODEL = take(); break;
      case "--fast": opts.env.VOICE_ASR_MODEL = "mlx-community/Qwen3-ASR-0.6B-8bit"; break;
      case "--heuristic-only": opts.env.VOICE_FORMATTER_MODE = "heuristic"; break;
      case "--no-preload": opts.env.VOICE_PRELOAD = "0"; break;
      case "--with-demo": opts.withDemo = true; break;
      case "--check": opts.check = true; break;
      case "-h": case "--help": console.log(HELP); process.exit(0); break;
      default: fail(`Unknown option ${arg}.\n\n${HELP}`);
    }
  }
  for (const [name, port] of [["--port", opts.port], ["--demo-port", opts.demoPort]]) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) fail(`${name} must be a port number from 1 to 65535.`);
  }
  return opts;
}

function fail(message) {
  console.error(`[voice-server] ${message}`);
  process.exit(1);
}

function log(message) {
  console.log(`[voice-server] ${message}`);
}

function findUv() {
  const names = process.platform === "win32" ? ["uv.exe", "uv"] : ["uv"];
  for (const dir of (process.env.PATH || "").split(delimiter)) {
    for (const name of names) {
      const candidate = join(dir, name);
      if (dir && existsSync(candidate)) return candidate;
    }
  }
  for (const candidate of [join(homedir(), ".local", "bin", "uv"), join(homedir(), ".cargo", "bin", "uv"), "/opt/homebrew/bin/uv", "/usr/local/bin/uv"]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function needsSync() {
  const venv = join(serverDir, ".venv", "pyvenv.cfg");
  if (!existsSync(venv)) return true;
  const venvTime = statSync(venv).mtimeMs;
  return ["pyproject.toml", "uv.lock"].some((file) => {
    const p = join(serverDir, file);
    return existsSync(p) && statSync(p).mtimeMs > venvTime;
  });
}

function syncEnv(uv) {
  log(`Installing the Python ${PYTHON} environment in server/.venv (first run takes about 2 minutes)...`);
  const result = spawnSync(uv, ["sync", "--project", serverDir, "--python", PYTHON], { cwd: serverDir, stdio: "inherit" });
  if (result.status !== 0) fail("uv sync failed. Fix the error above, then run this command again.");
  // Mark the environment as fresh so the next start skips the sync step.
  const stamp = new Date();
  utimesSync(join(serverDir, ".venv", "pyvenv.cfg"), stamp, stamp);
}

function portInUse(host, port) {
  return new Promise((resolvePort) => {
    const socket = connect({ host, port });
    socket.once("connect", () => { socket.destroy(); resolvePort(true); });
    socket.once("error", () => resolvePort(false));
    socket.setTimeout(800, () => { socket.destroy(); resolvePort(false); });
  });
}

async function getHealth(host, port) {
  try {
    const res = await fetch(`http://${host}:${port}/health`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return null;
    const body = await res.json();
    return body && body.asr && body.formatter ? body : null;
  } catch {
    return null;
  }
}

function describe(health) {
  const asr = health.asr.ready ? `ASR ${health.asr.model} ready` : health.asr.loading ? `ASR ${health.asr.model} loading` : `ASR unavailable (${health.asr.error || "not loaded"})`;
  const formatter = `formatter ${health.formatter.mode} (${health.formatter.model})${health.formatter.loading ? ", LLM loading" : ""}`;
  return `${asr}; ${formatter}`;
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
  ".ico": "image/x-icon",
};

function serveDemo(host, port) {
  if (!existsSync(join(demoDir, "index.html"))) fail("No .demo build found. Run `npm run build:demo` first, or start without --with-demo.");
  const server = createServer((req, res) => {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url || "/", "http://localhost").pathname);
    } catch {
      res.writeHead(400).end("Bad request");
      return;
    }
    let file = normalize(join(demoDir, pathname));
    if (file !== demoDir && !file.startsWith(demoDir + sep)) {
      res.writeHead(403).end("Forbidden");
      return;
    }
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
    if (!existsSync(file)) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found");
      return;
    }
    res.writeHead(200, { "content-type": MIME[extname(file)] || "application/octet-stream", "cache-control": "no-store" });
    createReadStream(file).pipe(res);
  });
  return new Promise((resolveServer) => {
    server.once("error", (err) => fail(`Demo server could not start on ${host}:${port}: ${err.message}`));
    server.listen(port, host, () => {
      log(`Demo: http://${host}:${port}/`);
      resolveServer(server);
    });
  });
}

async function runCheck(uv) {
  if (needsSync()) syncEnv(uv);
  const code = [
    "import sys, importlib",
    "assert sys.version_info[:2] == (3, 12), f'Python {sys.version.split()[0]} is not 3.12'",
    "mods = ['fastapi', 'uvicorn', 'multipart', 'pydantic', 'numpy', 'soundfile', 'mlx.core', 'mlx_audio', 'mlx_lm']",
    "[importlib.import_module(m) for m in mods]",
    "import app, asr, formatter, schemas",
    "r = formatter.format_heuristic('嗯，我们下周要 ship 这个 voice mode。Todo: update the docs.')",
    "assert r['formattedBlocks'] and r['detectedLanguages'] == ['zh', 'en'], r",
    "import mlx.core as mx",
    "print(f'Python {sys.version.split()[0]}, mlx {mx.__version__}, Metal {mx.metal.is_available()}, ffmpeg {asr.find_ffmpeg() or \"missing\"}')",
  ].join("\n");
  const result = spawnSync(uv, ["run", "--project", serverDir, "--python", PYTHON, "python", "-c", code], {
    cwd: serverDir,
    env: { ...process.env, VOICE_PRELOAD: "0", PYTHONUNBUFFERED: "1" },
    encoding: "utf8",
  });
  if (result.status !== 0) {
    process.stderr.write(result.stderr || "");
    fail("Check failed.");
  }
  log(`uv ${uv}`);
  log(result.stdout.trim());
  log("Check passed.");
  process.exit(0);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const uv = findUv();
  if (!uv) fail("uv is not installed. Install it with:\n  curl -LsSf https://astral.sh/uv/install.sh | sh");
  if (!existsSync(join(serverDir, "pyproject.toml"))) fail(`Missing ${join(serverDir, "pyproject.toml")}.`);
  if (opts.check) return runCheck(uv);

  let demo = null;
  let child = null;
  let stopping = false;

  const shutdown = (signal) => {
    if (stopping) return;
    stopping = true;
    log(`Stopping (${signal})...`);
    if (demo) demo.close();
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      setTimeout(() => {
        if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }, 5000).unref();
    } else {
      process.exit(0);
    }
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  if (await portInUse(opts.host, opts.port)) {
    const health = await getHealth(opts.host, opts.port);
    if (!health) fail(`Port ${opts.port} on ${opts.host} is in use by another program. Pick another with --port.`);
    log(`A voice server already runs on http://${opts.host}:${opts.port} (${describe(health)}).`);
    if (!opts.withDemo) process.exit(0);
    demo = await serveDemo(opts.host === "0.0.0.0" ? "127.0.0.1" : opts.host, opts.demoPort);
    return;
  }

  if (needsSync()) syncEnv(uv);

  const env = {
    ...process.env,
    ...opts.env,
    VOICE_SERVER_HOST: opts.host,
    VOICE_SERVER_PORT: String(opts.port),
    PYTHONUNBUFFERED: "1",
    TOKENIZERS_PARALLELISM: "false",
  };
  const args = ["run", "--project", serverDir, "--python", PYTHON, "uvicorn", "app:app", "--host", opts.host, "--port", String(opts.port), "--log-level", "warning"];
  log(`Starting http://${opts.host}:${opts.port} (uv ${args.join(" ")})`);
  child = spawn(uv, args, { cwd: serverDir, env, stdio: "inherit" });
  child.on("error", (err) => fail(`Could not start uv: ${err.message}`));
  child.on("exit", (code, signal) => {
    if (demo) demo.close();
    if (!stopping) console.error(`[voice-server] Server exited (${signal || `code ${code}`}).`);
    process.exit(stopping ? 0 : code ?? 1);
  });

  if (opts.withDemo) demo = await serveDemo(opts.host === "0.0.0.0" ? "127.0.0.1" : opts.host, opts.demoPort);

  // Report readiness once the HTTP server answers, then again when the models are warm.
  const started = Date.now();
  let announced = false;
  while (!stopping && child.exitCode === null) {
    const health = await getHealth(opts.host === "0.0.0.0" ? "127.0.0.1" : opts.host, opts.port);
    if (health && !announced) {
      log(`Listening on http://${opts.host}:${opts.port} after ${Date.now() - started} ms. ${describe(health)}`);
      announced = true;
    }
    if (health && !health.asr.loading && !health.formatter.loading) {
      log(`Ready after ${((Date.now() - started) / 1000).toFixed(1)} s. ${describe(health)}`);
      break;
    }
    await new Promise((r) => setTimeout(r, announced ? 1000 : 250));
  }
}

main().catch((err) => fail(err?.stack || String(err)));
