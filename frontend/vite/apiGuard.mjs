import fs from "node:fs";
import path from "node:path";

const SCANNABLE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".css",
  ".html",
]);

const DISALLOWED_HOST_PATTERNS = [
  { name: "onrender.com", regex: /\bonrender\.com\b/i },
  { name: "railway.app", regex: /\brailway\.app\b/i },
  { name: "fly.dev", regex: /\bfly\.dev\b/i },
  { name: "herokuapp.com", regex: /\bherokuapp\.com\b/i },
  { name: "azurewebsites.net", regex: /\bazurewebsites\.net\b/i },
  {
    name: "hardcoded localhost/127.0.0.1 API URL",
    regex: /https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/api\b|\/hubs\b|:5000\b)/i,
  },
  {
    name: "hardcoded localhost/127.0.0.1 port 5000",
    regex: /https?:\/\/(?:localhost|127\.0\.0\.1):5000\b/i,
  },
];

/**
 * Validates `VITE_API_URL` for both Vite dev server startup and production builds.
 * Returns { ok, normalizedUrl, warnings, errors }.
 */
export function validateViteApiUrl(rawValue, options = {}) {
  const { isProdBuild = false, devPort = 5173 } = options;
  const warnings = [];
  const errors = [];

  if (typeof rawValue !== "string" || rawValue.trim() === "") {
    errors.push(
      isProdBuild
        ? "VITE_API_URL is required for production builds."
        : "VITE_API_URL is required (e.g. http://localhost:5000/api)."
    );
    return { ok: false, normalizedUrl: "", warnings, errors };
  }

  const trimmed = rawValue.trim();
  if (trimmed !== rawValue) {
    warnings.push("VITE_API_URL had leading/trailing whitespace and was trimmed.");
  }

  if (/\s/.test(trimmed)) {
    errors.push("VITE_API_URL must not contain spaces inside the URL.");
    return { ok: false, normalizedUrl: "", warnings, errors };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    errors.push("VITE_API_URL must be a valid URL (e.g. http://localhost:5000/api).");
    return { ok: false, normalizedUrl: "", warnings, errors };
  }

  if (isProdBuild && parsed.protocol !== "https:") {
    errors.push("VITE_API_URL must use https:// in production builds.");
  } else if (!isProdBuild && parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    errors.push("VITE_API_URL must use http:// or https://.");
  }

  if (parsed.search || parsed.hash) {
    errors.push("VITE_API_URL must not contain query parameters or hash fragments.");
  }

  if (!isProdBuild && devPort) {
    const isLocalHost = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
    const effectivePort = Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
    if (isLocalHost && effectivePort === Number(devPort)) {
      errors.push(
        `VITE_API_URL must not point to the Vite dev server port (${devPort}); point it to the backend API (e.g. http://localhost:5000/api).`
      );
    }
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  if (!cleanPath.endsWith("/api")) {
    errors.push("VITE_API_URL must end with /api.");
  }

  if (errors.length > 0) {
    return { ok: false, normalizedUrl: "", warnings, errors };
  }

  return {
    ok: true,
    normalizedUrl: `${parsed.origin}${cleanPath}`,
    warnings,
    errors,
  };
}

/**
 * Recursively scans a source directory for disallowed backend host literals.
 * Allows third-party non-backend hosts (e.g. Turnstile, Google Fonts, image CDNs).
 */
export function scanDirForDisallowedBackendHosts(srcDir) {
  const findings = [];
  if (!fs.existsSync(srcDir)) return findings;

  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === "dist") continue;
        walk(fullPath);
        continue;
      }
      if (!SCANNABLE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        continue;
      }
      const content = fs.readFileSync(fullPath, "utf8");
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        for (const rule of DISALLOWED_HOST_PATTERNS) {
          if (rule.regex.test(line)) {
            findings.push({
              file: path.relative(srcDir, fullPath).replace(/\\/g, "/"),
              line: i + 1,
              rule: rule.name,
              snippet: line.trim(),
            });
            break;
          }
        }
      }
    }
  };

  walk(srcDir);
  return findings;
}
