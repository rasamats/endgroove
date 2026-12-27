import crypto from "node:crypto";
import { openScopedBlobStore } from "./lib/blob-store.mjs";

export const DEFAULT_FEEDBACK_EMAIL = "emil.rasamat@gmail.com";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
    },
  });
}

export function sanitizeSingleLine(value, maxLen = 140) {
  return String(value || "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function isValidOptionalEmail(value) {
  const s = sanitizeSingleLine(value, 160);
  if (!s) return true;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s);
}

export function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeDiagnostics(raw) {
  if (!raw || typeof raw !== "object") return null;
  // Whitelist strictly non-sensitive diagnostic fields — never persist tokens or credentials
  const safe = {};
  const allowed = [
    ["commitSha", 64],
    ["theme", 24],
    ["language", 24],
    ["scanMode", 24],
    ["shelfCount", 12],
    ["userAgent", 240],
    ["appUrl", 200],
    ["uxStyle", 32],
    ["activeTab", 32],
  ];
  for (const [key, maxLen] of allowed) {
    if (raw[key] !== undefined && raw[key] !== null && raw[key] !== "") {
      safe[key] = sanitizeSingleLine(String(raw[key]), maxLen);
    }
  }
  return Object.keys(safe).length > 0 ? safe : null;
}

export function buildFeedbackEmailPayload(input = {}, { toEmail = DEFAULT_FEEDBACK_EMAIL } = {}) {
  const rawType = String(input.type || "suggestion").toLowerCase();
  const ftype = rawType === "bug" ? "bug" : (rawType === "other" ? "other" : "suggestion");
  const isBug = ftype === "bug";
  const isOther = ftype === "other";
  const categoryLabel = isBug ? "Bug" : (isOther ? "Other" : "Suggestion");
  const affectedArea = sanitizeSingleLine(input.affectedArea, 80);
  const rawTitle = sanitizeSingleLine(input.title, 120) || (affectedArea ? `${categoryLabel} — ${affectedArea}` : (isBug ? "Bug report" : (isOther ? "General feedback" : "Feature suggestion")));
  const cleanTitle = rawTitle.replace(/^\[(endgroove\s+)?(bug|suggestion|other)\]\s*/i, "").trim() || (isBug ? "Bug report" : (isOther ? "General feedback" : "Feature suggestion"));
  const subject = `[Endgroove ${categoryLabel}] ${cleanTitle}`;
  const rawShot = typeof input.screenshotDataUrl === "string" && /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(input.screenshotDataUrl) && input.screenshotDataUrl.length <= 750000
    ? input.screenshotDataUrl
    : "";
  const screenshotName = rawShot ? (sanitizeSingleLine(input.screenshotName, 80) || "screenshot.jpg") : "";

  const details = String(input.details || "")
    .replace(/\r\n/g, "\n")
    .trim()
    .slice(0, 2000);

  const senderName = sanitizeSingleLine(input.senderName, 80);
  const senderEmail = sanitizeSingleLine(input.senderEmail, 160);
  const validReplyTo = senderEmail && isValidOptionalEmail(senderEmail) ? senderEmail : "";

  const includeDiagnostics = Boolean(input.includeDiagnostics);
  const diagnostics = includeDiagnostics ? sanitizeDiagnostics(input.diagnostics) : null;

  const to = sanitizeSingleLine(toEmail, 160) || DEFAULT_FEEDBACK_EMAIL;

  const textLines = [
    `Endgroove ${isBug ? "Bug Report" : (isOther ? "Feedback" : "User Suggestion")}`,
    "========================================",
    `Category: ${isBug ? "Bug Report" : (isOther ? "Other" : "Suggestion")}`,
    `Title: ${cleanTitle}`,
  ];
  if (affectedArea) textLines.push(`Affected area: ${affectedArea}`);
  if (screenshotName) textLines.push(`Screenshot attached: ${screenshotName}`);
  if (senderName) textLines.push(`From: ${senderName}`);
  if (validReplyTo) textLines.push(`Reply-To: ${validReplyTo}`);
  textLines.push("", details);

  if (diagnostics) {
    textLines.push("", "---", "Diagnostics (non-sensitive):");
    if (diagnostics.commitSha) textLines.push(`- Commit SHA-1: ${diagnostics.commitSha}`);
    if (diagnostics.theme || diagnostics.language) {
      textLines.push(`- Theme: ${diagnostics.theme || "unknown"} | Language: ${diagnostics.language || "unknown"}`);
    }
    if (diagnostics.scanMode || diagnostics.shelfCount) {
      textLines.push(`- Active Scan Mode: ${diagnostics.scanMode || "unknown"} | Shelf records: ${diagnostics.shelfCount || "0"}`);
    }
    if (diagnostics.appUrl) textLines.push(`- Page: ${diagnostics.appUrl}`);
    if (diagnostics.userAgent) textLines.push(`- User Agent: ${diagnostics.userAgent}`);
  }

  const text = textLines.join("\n");

  const diagHtml = diagnostics
    ? `
      <div style="margin-top:20px;padding:12px 14px;background:#18181b;border-radius:10px;border:1px solid #27272a;font-size:12px;color:#a1a1aa;">
        <div style="font-weight:700;color:#f59e0b;margin-bottom:6px;">Diagnostics (non-sensitive)</div>
        ${Object.entries(diagnostics)
          .map(([k, v]) => `<div><strong style="color:#d4d4d8;">${escapeHtml(k)}:</strong> ${escapeHtml(v)}</div>`)
          .join("")}
      </div>`
    : "";

  const html = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:600px;margin:0 auto;background:#0c0c0f;color:#f4f4f5;padding:24px;border-radius:16px;border:1px solid #27272a;">
      <div style="font-size:11px;letter-spacing:1.4px;text-transform:uppercase;color:#f59e0b;font-weight:700;margin-bottom:6px;">
        Endgroove · ${isBug ? "Bug Report" : "User Suggestion"}
      </div>
      <h2 style="margin:0 0 12px 0;font-size:20px;color:#ffffff;">${escapeHtml(cleanTitle)}</h2>
      ${senderName || validReplyTo ? `
        <div style="font-size:13px;color:#a1a1aa;margin-bottom:14px;">
          ${senderName ? `<div><strong style="color:#e4e4e7;">From:</strong> ${escapeHtml(senderName)}</div>` : ""}
          ${validReplyTo ? `<div><strong style="color:#e4e4e7;">Reply-To:</strong> ${escapeHtml(validReplyTo)}</div>` : ""}
        </div>` : ""}
      ${affectedArea ? `<div style="font-size:12px;color:#a1a1aa;margin-bottom:10px;"><strong style="color:#e4e4e7;">Affected area:</strong> ${escapeHtml(affectedArea)}</div>` : ""}
      <div style="white-space:pre-wrap;line-height:1.6;font-size:14px;color:#f4f4f5;background:#18181b;padding:16px;border-radius:12px;border:1px solid #27272a;">${escapeHtml(details)}</div>
      ${rawShot ? `<div style="margin-top:14px;"><div style="font-size:11px;color:#a1a1aa;margin-bottom:6px;">Attached screenshot (${escapeHtml(screenshotName)}):</div><img src="${rawShot}" alt="Feedback screenshot" style="max-width:100%;border-radius:10px;border:1px solid #27272a;" /></div>` : ""}
      ${diagHtml}
    </div>`.trim();

  const mailtoUrl = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;

  return {
    type: ftype,
    to,
    title: cleanTitle,
    affectedArea,
    hasScreenshot: Boolean(rawShot),
    screenshotName,
    subject,
    details,
    senderName,
    senderEmail: validReplyTo,
    diagnostics,
    text,
    html,
    mailtoUrl,
  };
}

export function createFeedbackHandler({ fetchImpl = fetch, env = process.env, store = null, storeFactory = null } = {}) {
  return async function feedbackHandler(req) {
    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (req.method !== "POST") {
      return jsonResponse({ ok: false, error: "Method not allowed. Use POST." }, 405);
    }

    let body;
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ ok: false, error: "Invalid JSON request body." }, 400);
    }

    const rawDetails = String((body && body.details) || "").trim();
    if (rawDetails.length < 3) {
      return jsonResponse({ ok: false, error: "Please enter your suggestion or feedback details (at least 3 characters)." }, 400);
    }

    if (body && body.senderEmail && !isValidOptionalEmail(body.senderEmail)) {
      return jsonResponse({ ok: false, error: "Please enter a valid reply email address or leave it blank." }, 400);
    }

    const toEmail = sanitizeSingleLine(env && env.FEEDBACK_TO_EMAIL, 160) || DEFAULT_FEEDBACK_EMAIL;
    const payload = buildFeedbackEmailPayload(body, { toEmail });
    const id = `fb_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
    const createdAt = new Date().toISOString();

    let delivered = false;
    let deliveryMethod = "mailto_fallback";
    let providerError = "";

    const resendKey = String((env && env.RESEND_API_KEY) || "").trim();
    const sendgridKey = String((env && env.SENDGRID_API_KEY) || "").trim();
    const webhookUrl = String((env && env.FEEDBACK_WEBHOOK_URL) || "").trim();
    const fromEmail = sanitizeSingleLine(env && env.FEEDBACK_FROM_EMAIL, 160) || "Endgroove <onboarding@resend.dev>";

    // 1. Resend API (recommended — free tier, zero extra dependencies)
    if (resendKey) {
      try {
        const resendBody = {
          from: fromEmail,
          to: [payload.to],
          subject: payload.subject,
          text: payload.text,
          html: payload.html,
        };
        if (payload.senderEmail) {
          resendBody.reply_to = payload.senderEmail;
        }
        const res = await fetchImpl("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${resendKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(resendBody),
        });
        if (res.ok) {
          delivered = true;
          deliveryMethod = "resend";
        } else {
          providerError = `Resend HTTP ${res.status}`;
        }
      } catch (err) {
        providerError = `Resend error: ${err && err.message ? err.message : "network error"}`;
      }
    }

    // 2. SendGrid v3 API fallback if configured
    if (!delivered && sendgridKey) {
      try {
        const sgFrom = sanitizeSingleLine(env && env.FEEDBACK_FROM_EMAIL, 160) || payload.to;
        const sgBody = {
          personalizations: [{ to: [{ email: payload.to }], subject: payload.subject }],
          from: { email: sgFrom, name: "Endgroove App" },
          content: [
            { type: "text/plain", value: payload.text },
            { type: "text/html", value: payload.html },
          ],
        };
        if (payload.senderEmail) {
          sgBody.reply_to = { email: payload.senderEmail, name: payload.senderName || undefined };
        }
        const res = await fetchImpl("https://api.sendgrid.com/v3/mail/send", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${sendgridKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(sgBody),
        });
        if (res.ok) {
          delivered = true;
          deliveryMethod = "sendgrid";
        } else {
          providerError = `SendGrid HTTP ${res.status}`;
        }
      } catch (err) {
        providerError = `SendGrid error: ${err && err.message ? err.message : "network error"}`;
      }
    }

    // 3. Optional custom email webhook (e.g. Make/Zapier/Formspree/Apps Script)
    if (!delivered && webhookUrl) {
      try {
        const res = await fetchImpl(webhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            id,
            createdAt,
            to: payload.to,
            subject: payload.subject,
            text: payload.text,
            html: payload.html,
            type: payload.type,
            title: payload.title,
            details: payload.details,
            senderName: payload.senderName,
            senderEmail: payload.senderEmail,
            diagnostics: payload.diagnostics,
          }),
        });
        if (res.ok) {
          delivered = true;
          deliveryMethod = "webhook";
        } else {
          providerError = `Webhook HTTP ${res.status}`;
        }
      } catch (err) {
        providerError = `Webhook error: ${err && err.message ? err.message : "network error"}`;
      }
    }

    // Always archive a copy in branch-scoped Netlify Blobs so no suggestion is ever lost
    let stored = false;
    try {
      const blobStore = await openScopedBlobStore("endgroove-feedback", {
        reqUrl: req.url || "",
        env,
        injectedStore: store,
        storeFactory,
      });
      await blobStore.setJSON(id, {
        id,
        createdAt,
        to: payload.to,
        type: payload.type,
        title: payload.title,
        subject: payload.subject,
        details: payload.details,
        senderName: payload.senderName,
        senderEmail: payload.senderEmail,
        diagnostics: payload.diagnostics,
        delivered,
        deliveryMethod,
      });
      stored = true;
    } catch {
      // Blobs unavailable in local preview; non-fatal
    }

    return jsonResponse({
      ok: true,
      id,
      to: payload.to,
      subject: payload.subject,
      delivered,
      deliveryMethod,
      stored,
      mailtoUrl: payload.mailtoUrl,
      providerError: delivered ? "" : providerError,
      message: delivered
        ? `Sent by email to ${payload.to}.`
        : `Saved and ready to email ${payload.to}. Tap Open Email App to send right away.`,
    });
  };
}

export default createFeedbackHandler();
