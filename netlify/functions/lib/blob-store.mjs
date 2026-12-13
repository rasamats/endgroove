/**
 * Resolves a Netlify Blobs store name that stays untouched in production
 * while automatically isolating Branch Deploys and Deploy Previews into
 * dedicated non-production stores.
 *
 * Detection order (works both when Netlify injects CONTEXT/BRANCH into
 * function env AND when only the live request hostname is available):
 *   1. Optional explicit env override: ENDGROOVE_BLOB_NAMESPACE
 *   2. Request hostname prefix on *.netlify.app:
 *        - deploy-preview-<N>--<site>.netlify.app  -> "<base>--pr-<N>"
 *        - <branch>--<site>.netlify.app            -> "<base>--branch-<branch>"
 *   3. Netlify env vars CONTEXT / BRANCH / REVIEW_ID:
 *        - CONTEXT=deploy-preview                  -> "<base>--pr-<REVIEW_ID>"
 *        - CONTEXT=branch-deploy | dev             -> "<base>--branch-<BRANCH>"
 *   4. Production (no prefix / CONTEXT=production) -> "<base>"
 */

function sanitizeSegment(raw, maxLen = 32) {
  return String(raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLen);
}

export function resolveBlobStoreName(baseName, { reqUrl = "", env = process.env } = {}) {
  const cleanBase = sanitizeSegment(baseName, 40) || "endgroove-store";

  // 1. Explicit namespace override
  const explicitNs = sanitizeSegment(env && env.ENDGROOVE_BLOB_NAMESPACE, 24);
  if (explicitNs && explicitNs !== "prod" && explicitNs !== "production") {
    return `${cleanBase}--${explicitNs}`;
  }

  // 2. Live Netlify subdomain detection from request URL
  if (reqUrl) {
    try {
      const host = new URL(String(reqUrl)).hostname.toLowerCase();
      if (host.endsWith(".netlify.app")) {
        const dpMatch = host.match(/^deploy-preview-(\d+)--/);
        if (dpMatch) {
          return `${cleanBase}--pr-${dpMatch[1]}`;
        }
        const branchMatch = host.match(/^([a-z0-9-]+)--[^.]+\.netlify\.app$/);
        if (branchMatch) {
          const slug = sanitizeSegment(branchMatch[1], 28);
          if (slug) return `${cleanBase}--branch-${slug}`;
        }
      }
    } catch {
      // Ignore malformed URLs and fall through to env detection
    }
  }

  // 3. Environment variable context detection
  const context = String((env && env.CONTEXT) || "").trim().toLowerCase();
  if (context === "deploy-preview") {
    const rev = sanitizeSegment((env && env.REVIEW_ID) || "preview", 16) || "preview";
    return `${cleanBase}--pr-${rev}`;
  }
  if (context === "branch-deploy" || context === "dev") {
    const branch = sanitizeSegment((env && (env.BRANCH || env.HEAD)) || "dev", 28) || "dev";
    return `${cleanBase}--branch-${branch}`;
  }

  // 4. Production default (exact original store name)
  return cleanBase;
}

export async function openScopedBlobStore(baseName, { reqUrl = "", env = process.env, injectedStore = null, storeFactory = null } = {}) {
  if (injectedStore) return injectedStore;
  const scopedName = resolveBlobStoreName(baseName, { reqUrl, env });
  if (typeof storeFactory === "function") {
    return storeFactory(scopedName);
  }
  const { getStore } = await import("@netlify/blobs");
  return getStore(scopedName);
}
