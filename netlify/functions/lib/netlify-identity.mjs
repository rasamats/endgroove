/**
 * Netlify Identity (GoTrue) integration layer for Endgroove.
 *
 * - Automatically detects whether Netlify Identity is enabled on the site
 *   via `GET /.netlify/identity/settings`.
 * - Handles Email & Password signup/login/logout, email confirmation,
 *   password recovery, invite acceptance, JWT verification/refresh, and
 *   `user_metadata` updates (nickname, avatar_url, handle).
 * - Routes Google OAuth through Netlify Identity when Google is enabled
 *   under Site configuration -> Identity -> External providers.
 * - Mirrors Apple & Facebook OAuth users into Netlify Identity via
 *   `@netlify/identity`'s `admin` API so ALL Endgroove users appear and
 *   can be managed in Netlify Dashboard -> Identity.
 */

const settingsCache = new Map(); // origin -> { ts, data }
const SETTINGS_TTL_MS = 30 * 1000;

function sanitizeNickname(raw) {
  return String(raw || "").trim().replace(/\s+/g, " ").slice(0, 40);
}

function sanitizeHandle(raw) {
  const clean = String(raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, "")
    .slice(0, 28);
  return clean || "collector";
}

function sanitizeAvatarUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (s.startsWith("data:image/") && s.length <= 260000) return s;
  if (/^https?:\/\//i.test(s) && s.length <= 1024) return s;
  return "";
}

export function clearIdentitySettingsCache() {
  settingsCache.clear();
}

export function normalizeIdentityUser(raw) {
  if (!raw || typeof raw !== "object") return null;
  const umeta = (raw.user_metadata && typeof raw.user_metadata === "object") ? raw.user_metadata : {};
  const ameta = (raw.app_metadata && typeof raw.app_metadata === "object") ? raw.app_metadata : {};
  const email = String(raw.email || "").trim().toLowerCase();
  const baseName = umeta.nickname || umeta.full_name || umeta.name || (email ? email.split("@")[0] : "Collector");
  const nickname = sanitizeNickname(baseName) || "Collector";
  const handle = sanitizeHandle(umeta.handle || nickname || (email ? email.split("@")[0] : "collector"));
  const ametaProviders = Array.isArray(ameta.providers) ? ameta.providers.map(p => String(p || "").toLowerCase()) : [];
  const providerCandidate = String(
    umeta.oauth_provider ||
    ameta.provider ||
    ametaProviders.find(p => ["google", "apple", "facebook"].includes(p)) ||
    "email"
  ).toLowerCase();
  const provider = ["apple", "google", "facebook", "email"].includes(providerCandidate) ? providerCandidate : "email";
  const roles = Array.isArray(ameta.roles)
    ? ameta.roles.map(r => String(r || "").trim()).filter(Boolean)
    : [];

  return {
    id: String(raw.id || `nid_${handle}`),
    identityId: String(raw.id || ""),
    provider,
    email,
    name: sanitizeNickname(umeta.full_name || umeta.name || nickname) || nickname,
    nickname,
    handle,
    avatarUrl: sanitizeAvatarUrl(umeta.avatar_url || umeta.avatarUrl || umeta.picture || ""),
    roles,
    managedBy: "netlify-identity",
    confirmed: Boolean(raw.confirmed_at || raw.email_confirmed_at || provider !== "email")
  };
}

export async function fetchIdentitySettings(origin, { fetchImpl = fetch, force = false } = {}) {
  if (!origin || !/^https?:\/\//i.test(origin)) {
    return { enabled: false, autoconfirm: false, disableSignup: false, external: {} };
  }
  const now = Date.now();
  const cached = settingsCache.get(origin);
  if (!force && cached && (now - cached.ts) < SETTINGS_TTL_MS) {
    return cached.data;
  }

  try {
    const res = await fetchImpl(`${origin}/.netlify/identity/settings`, {
      method: "GET",
      headers: { Accept: "application/json" }
    });
    if (!res.ok) {
      return { enabled: false, autoconfirm: false, disableSignup: false, external: {} };
    }
    const data = await res.json().catch(() => null);
    if (!data || typeof data !== "object" || typeof data.external !== "object") {
      return { enabled: false, autoconfirm: false, disableSignup: false, external: {} };
    }
    const result = {
      enabled: true,
      autoconfirm: Boolean(data.autoconfirm),
      disableSignup: Boolean(data.disable_signup),
      external: {
        email: data.external.email !== false,
        google: Boolean(data.external.google),
        github: Boolean(data.external.github),
        gitlab: Boolean(data.external.gitlab),
        bitbucket: Boolean(data.external.bitbucket)
      }
    };
    settingsCache.set(origin, { ts: now, data: result });
    return result;
  } catch {
    return { enabled: false, autoconfirm: false, disableSignup: false, external: {} };
  }
}

export async function identitySignup(origin, { email, password, nickname, avatarUrl, handle }, { fetchImpl = fetch } = {}) {
  const cleanNick = sanitizeNickname(nickname) || email.split("@")[0];
  const cleanHandle = sanitizeHandle(handle || cleanNick || email.split("@")[0]);
  const cleanAvatar = sanitizeAvatarUrl(avatarUrl);
  const res = await fetchImpl(`${origin}/.netlify/identity/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email,
      password,
      data: {
        full_name: cleanNick,
        nickname: cleanNick,
        handle: cleanHandle,
        avatar_url: cleanAvatar
      }
    })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.msg || data.error_description || data.error || "Could not create Netlify Identity account.";
    const status = /already|exists|registered/i.test(msg) ? 409 : (res.status || 400);
    return { ok: false, status, error: msg };
  }
  const user = normalizeIdentityUser(data);
  const confirmed = Boolean(data.confirmed_at || data.email_confirmed_at);
  return { ok: true, user, confirmed, raw: data };
}

export async function identityLogin(origin, { email, password }, { fetchImpl = fetch } = {}) {
  const body = new URLSearchParams({
    grant_type: "password",
    username: email,
    password
  });
  const tokRes = await fetchImpl(`${origin}/.netlify/identity/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString()
  });
  const tokData = await tokRes.json().catch(() => ({}));
  if (!tokRes.ok || !tokData.access_token) {
    const rawMsg = tokData.error_description || tokData.msg || tokData.error || "Incorrect email or password.";
    const status = /confirm/i.test(rawMsg) ? 403 : 401;
    return { ok: false, status, error: rawMsg };
  }

  const userRes = await identityGetUser(origin, tokData.access_token, { fetchImpl });
  if (!userRes.ok) {
    return { ok: false, status: 401, error: userRes.error || "Could not load Netlify Identity user." };
  }
  return {
    ok: true,
    user: userRes.user,
    token: tokData.access_token,
    refreshToken: tokData.refresh_token || "",
    expiresIn: tokData.expires_in || 3600
  };
}

export async function identityRefresh(origin, refreshToken, { fetchImpl = fetch } = {}) {
  if (!refreshToken) return { ok: false, status: 401, error: "Missing refresh token." };
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken
  });
  const res = await fetchImpl(`${origin}/.netlify/identity/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString()
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    return { ok: false, status: 401, error: data.error_description || "Session expired. Please sign in again." };
  }
  const userRes = await identityGetUser(origin, data.access_token, { fetchImpl });
  if (!userRes.ok) return userRes;
  return {
    ok: true,
    user: userRes.user,
    token: data.access_token,
    refreshToken: data.refresh_token || refreshToken
  };
}

export async function identityGetUser(origin, accessToken, { fetchImpl = fetch } = {}) {
  if (!accessToken) return { ok: false, status: 401, error: "Missing access token." };
  const res = await fetchImpl(`${origin}/.netlify/identity/user`, {
    method: "GET",
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.id) {
    return { ok: false, status: 401, error: data.msg || data.error_description || "Session expired or invalid." };
  }
  return { ok: true, user: normalizeIdentityUser(data), raw: data };
}

export async function identityUpdateUser(origin, accessToken, { nickname, avatarUrl, handle, password }, { fetchImpl = fetch } = {}) {
  if (!accessToken) return { ok: false, status: 401, error: "Sign in to update your profile." };
  const payload = {};
  const meta = {};
  if (nickname !== undefined) {
    const cleanNick = sanitizeNickname(nickname);
    if (cleanNick) {
      meta.full_name = cleanNick;
      meta.nickname = cleanNick;
    }
  }
  if (avatarUrl !== undefined) {
    meta.avatar_url = sanitizeAvatarUrl(avatarUrl);
  }
  if (handle !== undefined) {
    meta.handle = sanitizeHandle(handle);
  }
  if (Object.keys(meta).length) payload.data = meta;
  if (password) payload.password = String(password);

  const res = await fetchImpl(`${origin}/.netlify/identity/user`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`
    },
    body: JSON.stringify(payload)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.id) {
    return { ok: false, status: res.status || 400, error: data.msg || data.error_description || "Failed to update Netlify Identity profile." };
  }
  return { ok: true, user: normalizeIdentityUser(data), raw: data };
}

export async function identityRecover(origin, email, { fetchImpl = fetch } = {}) {
  const res = await fetchImpl(`${origin}/.netlify/identity/recover`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email })
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    return { ok: false, status: res.status || 400, error: data.msg || data.error_description || "Could not send password recovery email." };
  }
  return { ok: true };
}

export async function identityVerify(origin, { type, token, password, nickname }, { fetchImpl = fetch } = {}) {
  const cleanType = ["signup", "recovery", "invite"].includes(String(type || "").toLowerCase())
    ? String(type).toLowerCase()
    : "signup";
  if (!token) return { ok: false, status: 400, error: "Missing verification token." };

  const body = { type: cleanType, token: String(token).trim() };
  if (password) body.password = String(password);

  const res = await fetchImpl(`${origin}/.netlify/identity/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    return { ok: false, status: res.status || 400, error: data.msg || data.error_description || "Verification link is invalid or expired." };
  }

  // On recovery/invite with a new password or nickname, persist them via /user
  let userRes;
  if (password || nickname) {
    userRes = await identityUpdateUser(
      origin,
      data.access_token,
      { password: password || undefined, nickname: nickname || undefined },
      { fetchImpl }
    );
  } else {
    userRes = await identityGetUser(origin, data.access_token, { fetchImpl });
  }
  if (!userRes.ok) return userRes;

  return {
    ok: true,
    user: userRes.user,
    token: data.access_token,
    refreshToken: data.refresh_token || ""
  };
}

export async function identityLogout(origin, accessToken, { fetchImpl = fetch } = {}) {
  if (!accessToken) return { ok: true };
  try {
    await fetchImpl(`${origin}/.netlify/identity/logout`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}` }
    });
  } catch {}
  return { ok: true };
}

/**
 * Mirrors external OAuth users (Apple / Facebook / custom Google) into
 * Netlify Identity using `@netlify/identity`'s server-side `admin` API so
 * every Endgroove user is visible and manageable in Netlify Dashboard -> Identity.
 * Silently no-ops if Identity isn't enabled or `@netlify/identity` is unavailable.
 */
export async function syncOAuthUserToNetlifyIdentity(user, { adminClient = null } = {}) {
  if (!user || !user.email) return { synced: false, reason: "no-email" };
  try {
    let admin = adminClient;
    if (!admin) {
      const mod = await import("@netlify/identity");
      admin = mod && mod.admin ? mod.admin : null;
    }
    if (!admin || typeof admin.listUsers !== "function") {
      return { synced: false, reason: "admin-unavailable" };
    }

    const emailLower = String(user.email).trim().toLowerCase();
    const list = await admin.listUsers();
    const usersArr = Array.isArray(list) ? list : (Array.isArray(list?.users) ? list.users : []);
    const existing = usersArr.find(u => String(u?.email || "").toLowerCase() === emailLower);

    const userMetadata = {
      full_name: sanitizeNickname(user.nickname || user.name) || "Collector",
      nickname: sanitizeNickname(user.nickname || user.name) || "Collector",
      handle: sanitizeHandle(user.handle || user.nickname || emailLower.split("@")[0]),
      avatar_url: sanitizeAvatarUrl(user.avatarUrl || ""),
      oauth_provider: user.provider || "email"
    };

    if (existing && existing.id && typeof admin.updateUser === "function") {
      const existingProviders = Array.isArray(existing.app_metadata?.external_providers)
        ? existing.app_metadata.external_providers
        : [];
      const nextProviders = Array.from(new Set([...existingProviders, user.provider].filter(Boolean)));
      const updated = await admin.updateUser(existing.id, {
        user_metadata: { ...(existing.user_metadata || {}), ...userMetadata },
        app_metadata: { ...(existing.app_metadata || {}), external_providers: nextProviders }
      });
      return {
        synced: true,
        action: "updated",
        identityId: String((updated && updated.id) || existing.id),
        roles: Array.isArray(existing.app_metadata?.roles) ? existing.app_metadata.roles : []
      };
    }

    if (typeof admin.createUser === "function") {
      // Create an auto-confirmed Identity user with a high-entropy random password
      // (user signs in via their OAuth provider, and can be managed/disabled/assigned roles in Netlify Dashboard)
      const randomPassword = `EgOAuth!${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}_${Math.random().toString(36).slice(2)}`;
      const created = await admin.createUser({
        email: emailLower,
        password: randomPassword,
        data: {
          user_metadata: userMetadata,
          app_metadata: {
            roles: ["collector"],
            external_providers: [user.provider || "oauth"]
          }
        }
      });
      return {
        synced: true,
        action: "created",
        identityId: String((created && created.id) || ""),
        roles: ["collector"]
      };
    }
    return { synced: false, reason: "unsupported-admin-api" };
  } catch (err) {
    return { synced: false, reason: err?.message || "sync-skipped" };
  }
}
