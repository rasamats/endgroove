import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_HTML = path.resolve(__dirname, "..", "index.html");

export function normalizeRepoUrl(rawUrl) {
  const input = String(rawUrl || "").trim();
  if (!input) return "";

  // Handle "github:owner/repo" shorthand
  const ghShort = input.match(/^github:([a-z0-9_.-]+\/[a-z0-9_.-]+?)(?:\.git)?\/?$/i);
  if (ghShort) {
    return `https://github.com/${ghShort[1]}`;
  }

  // Handle bare "owner/repo" shorthand (defaults to GitHub)
  const bareOwnerRepo = input.match(/^([a-z0-9_.-]+\/[a-z0-9_.-]+?)(?:\.git)?\/?$/i);
  if (bareOwnerRepo && !input.includes("://") && !input.includes("@")) {
    return `https://github.com/${bareOwnerRepo[1]}`;
  }

  // Handle SCP-style SSH URLs: git@github.com:owner/repo.git
  const scpMatch = input.match(/^git@([^:]+):(.+?)(?:\.git)?\/?$/i);
  if (scpMatch) {
    return `https://${scpMatch[1]}/${scpMatch[2].replace(/^\/+/, "")}`;
  }

  // Handle git+https://, ssh://git@github.com/owner/repo.git, https://user:token@github.com/owner/repo.git
  const cleaned = input.replace(/^git\+/i, "");
  try {
    const parsed = new URL(cleaned);
    const host = parsed.hostname;
    const cleanPath = parsed.pathname.replace(/\.git$/i, "").replace(/\/+$/, "");
    if (!host || !cleanPath || cleanPath === "/") return "";
    return `https://${host}${cleanPath}`;
  } catch {
    return "";
  }
}

export function buildCommitUrl(repoUrl, sha) {
  const cleanRepo = normalizeRepoUrl(repoUrl);
  if (!cleanRepo || !/^[0-9a-f]{40}$/i.test(sha || "")) return "";
  const lowerSha = sha.toLowerCase();
  if (/gitlab\./i.test(cleanRepo)) return `${cleanRepo}/-/commit/${lowerSha}`;
  if (/bitbucket\./i.test(cleanRepo)) return `${cleanRepo}/commits/${lowerSha}`;
  return `${cleanRepo}/commit/${lowerSha}`;
}

function readPackageJsonVersion(targetHtmlPath) {
  try {
    const pkgPath = path.join(path.dirname(targetHtmlPath), "package.json");
    if (!fs.existsSync(pkgPath)) return "";
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    return pkg && typeof pkg.version === "string" ? pkg.version.trim() : "";
  } catch {
    return "";
  }
}

function readPackageJsonRepo(targetHtmlPath) {
  try {
    const pkgPath = path.join(path.dirname(targetHtmlPath), "package.json");
    if (!fs.existsSync(pkgPath)) return "";
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    if (!pkg || !pkg.repository) return "";
    const raw = typeof pkg.repository === "string" ? pkg.repository : pkg.repository.url;
    return normalizeRepoUrl(raw);
  } catch {
    return "";
  }
}

export function resolveRepoUrl(targetHtmlPath = DEFAULT_HTML) {
  const explicitRepo = normalizeRepoUrl(
    process.env.ENDGROOVE_GITHUB_REPO || process.env.GITHUB_REPO_URL || process.env.REPOSITORY_URL
  );
  if (explicitRepo) return explicitRepo;

  const ghServer = (process.env.GITHUB_SERVER_URL || "https://github.com").replace(/\/+$/, "");
  const ghRepo = (process.env.GITHUB_REPOSITORY || "").trim().replace(/^\/+|\/+$/g, "");
  if (ghRepo) return normalizeRepoUrl(`${ghServer}/${ghRepo}`);

  const vercelOwner = (process.env.VERCEL_GIT_REPO_OWNER || "").trim();
  const vercelSlug = (process.env.VERCEL_GIT_REPO_SLUG || "").trim();
  if (vercelOwner && vercelSlug) {
    return normalizeRepoUrl(`https://github.com/${vercelOwner}/${vercelSlug}`);
  }

  try {
    const origin = execSync("git config --get remote.origin.url", {
      cwd: path.dirname(targetHtmlPath),
      stdio: ["ignore", "pipe", "ignore"]
    })
      .toString("utf8")
      .trim();
    const normalized = normalizeRepoUrl(origin);
    if (normalized) return normalized;
  } catch {
    // No git remote configured
  }

  const pkgRepo = readPackageJsonRepo(targetHtmlPath);
  if (pkgRepo) return pkgRepo;

  return "";
}

export function resolveBranchName(targetHtmlPath = DEFAULT_HTML) {
  const envBranch = (
    process.env.BRANCH ||
    process.env.HEAD ||
    process.env.GITHUB_REF_NAME ||
    process.env.VERCEL_GIT_COMMIT_REF ||
    process.env.CF_PAGES_BRANCH ||
    ""
  ).trim();
  if (envBranch && envBranch !== "HEAD") return envBranch.replace(/[^a-zA-Z0-9._/-]/g, "");

  try {
    const gitBranch = execSync("git rev-parse --abbrev-ref HEAD", {
      cwd: path.dirname(targetHtmlPath),
      stdio: ["ignore", "pipe", "ignore"]
    })
      .toString("utf8")
      .trim();
    if (gitBranch && gitBranch !== "HEAD") return gitBranch.replace(/[^a-zA-Z0-9._/-]/g, "");
  } catch {
    // Not inside a git checkout
  }
  return "";
}

export function resolveCommitInfo(targetHtmlPath = DEFAULT_HTML) {
  const repoUrl = resolveRepoUrl(targetHtmlPath);

  const envCommit = (
    process.env.COMMIT_REF ||
    process.env.GITHUB_SHA ||
    process.env.VERCEL_GIT_COMMIT_SHA ||
    process.env.CF_PAGES_COMMIT_SHA ||
    ""
  ).trim();
  if (/^[0-9a-f]{40}$/i.test(envCommit)) {
    const sha = envCommit.toLowerCase();
    const source = process.env.COMMIT_REF
      ? "netlify"
      : process.env.GITHUB_SHA
      ? "github"
      : "ci";
    return { sha, source, repoUrl, commitUrl: buildCommitUrl(repoUrl, sha) };
  }

  try {
    const gitSha = execSync("git rev-parse HEAD", {
      cwd: path.dirname(targetHtmlPath),
      stdio: ["ignore", "pipe", "ignore"]
    })
      .toString("utf8")
      .trim();
    if (/^[0-9a-f]{40}$/i.test(gitSha)) {
      const sha = gitSha.toLowerCase();
      return { sha, source: "git", repoUrl, commitUrl: buildCommitUrl(repoUrl, sha) };
    }
  } catch {
    // Not inside a git checkout (e.g., standalone starter zip preview)
  }

  // Deterministic SHA-1 of the HTML source (ignoring the stamped lines themselves)
  const raw = fs.readFileSync(targetHtmlPath, "utf8");
  const normalized = raw
    .replace(/const BUILD_COMMIT_SHA = "[^"]*";/, 'const BUILD_COMMIT_SHA = "";')
    .replace(/const BUILD_COMMIT_SOURCE = "[^"]*";/, 'const BUILD_COMMIT_SOURCE = "";')
    .replace(/const BUILD_COMMIT_URL = "[^"]*";/, 'const BUILD_COMMIT_URL = "";')
    .replace(/const BUILD_REPO_URL = "[^"]*";/, 'const BUILD_REPO_URL = "";')
    .replace(/const APP_VERSION = "[^"]*";/, 'const APP_VERSION = "";')
    .replace(/const BUILD_BRANCH = "[^"]*";/, 'const BUILD_BRANCH = "";');
  const fallbackSha = crypto.createHash("sha1").update(normalized).digest("hex");
  return { sha: fallbackSha, source: "build", repoUrl, commitUrl: "" };
}

export function stampBuildSha(targetHtmlPath = DEFAULT_HTML) {
  const html = fs.readFileSync(targetHtmlPath, "utf8");
  if (!/const BUILD_COMMIT_SHA = "[^"]*";/.test(html)) {
    throw new Error(`BUILD_COMMIT_SHA marker not found in ${targetHtmlPath}`);
  }
  const { sha, source, repoUrl, commitUrl } = resolveCommitInfo(targetHtmlPath);
  let updated = html
    .replace(/const BUILD_COMMIT_SHA = "[^"]*";/, `const BUILD_COMMIT_SHA = "${sha}";`)
    .replace(/const BUILD_COMMIT_SOURCE = "[^"]*";/, `const BUILD_COMMIT_SOURCE = "${source}";`);

  if (/const BUILD_COMMIT_URL = "[^"]*";/.test(updated)) {
    updated = updated.replace(
      /const BUILD_COMMIT_URL = "[^"]*";/,
      `const BUILD_COMMIT_URL = "${commitUrl}";`
    );
  }
  if (/const BUILD_REPO_URL = "[^"]*";/.test(updated)) {
    updated = updated.replace(
      /const BUILD_REPO_URL = "[^"]*";/,
      `const BUILD_REPO_URL = "${repoUrl}";`
    );
  }
  const version = readPackageJsonVersion(targetHtmlPath);
  if (version && /const APP_VERSION = "[^"]*";/.test(updated)) {
    updated = updated.replace(
      /const APP_VERSION = "[^"]*";/,
      `const APP_VERSION = "${version}";`
    );
  }

  const branch = resolveBranchName(targetHtmlPath);
  if (branch && /const BUILD_BRANCH = "[^"]*";/.test(updated)) {
    updated = updated.replace(
      /const BUILD_BRANCH = "[^"]*";/,
      `const BUILD_BRANCH = "${branch}";`
    );
  }

  if (updated !== html) {
    fs.writeFileSync(targetHtmlPath, updated, "utf8");
  }
  return { sha, source, repoUrl, commitUrl, version, branch };
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  const customTarget = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_HTML;
  const result = stampBuildSha(customTarget);
  console.log(
    `[endgroove] Stamped BUILD_COMMIT_SHA=${result.sha} (${result.source}${result.commitUrl ? `, ${result.commitUrl}` : ""}) into ${path.basename(customTarget)}`
  );
}
