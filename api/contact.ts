import type { VercelRequest, VercelResponse } from "@vercel/node";
import { Resend } from "resend";

type JsonPrimitive = string | number | boolean | null;
type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

type ContactPayload = {
  formType?: string;
  lang?: string;
  interest?: string;
  name?: string;
  email?: string;
  message?: string;
  pageUrl?: string;
  details?: Record<string, JsonValue>;
  [key: string]: JsonValue | undefined;
};

const DEFAULT_ALLOWED_ORIGINS = [
  "https://meta-v-services.com",
  "https://www.meta-v-services.com",
  "http://localhost:8080",
  "http://localhost:5173",
];

const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || DEFAULT_ALLOWED_ORIGINS.join(","))
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const LABELS_FR: Record<string, string> = {
  formType: "Type de formulaire",
  lang: "Langue",
  name: "Nom complet",
  email: "Email",
  message: "Message",
  kind: "Mode de demande",
  interest: "Interet",
  cta: "CTA clique",
  pack: "Pack",
  pageUrl: "Page source",
  "details.company": "Entreprise / Cabinet",
  "details.phone": "Telephone",
  "details.country": "Pays",
  "details.budget": "Budget estime",
  "details.requestType": "Type de demande",
  "details.timezone": "Fuseau horaire",
  "details.durationMinutes": "Duree (minutes)",
  "details.preferredSlots": "Creneaux preferes",
  "details.position": "Poste",
  "details.website": "Site web",
  "details.companyInfo": "Informations societe",
  "details.businessObject": "Objet",
  "details.cvFileName": "Nom du CV",
  "details.cvStatus": "Statut CV",
};

const ORDERED_KEYS = [
  "formType",
  "interest",
  "kind",
  "name",
  "email",
  "details.phone",
  "details.company",
  "details.country",
  "details.budget",
  "details.requestType",
  "details.timezone",
  "details.durationMinutes",
  "details.preferredSlots",
  "cta",
  "pack",
  "pageUrl",
  "lang",
  "details.position",
  "details.cvFileName",
  "details.cvStatus",
  "details.companyInfo",
  "details.businessObject",
  "details.website",
];

function setCorsHeaders(req: VercelRequest, res: VercelResponse): void {
  const originHeader = req.headers.origin;
  const origin = Array.isArray(originHeader) ? originHeader[0] || "" : originHeader || "";
  const allowedOrigin = ALLOWED_ORIGINS.includes(origin)
    ? origin
    : ALLOWED_ORIGINS[0] || "*";

  res.setHeader("Access-Control-Allow-Origin", allowedOrigin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

function sanitizeInput(value: unknown, maxLength = 5000): string {
  if (typeof value !== "string") {
    return "";
  }

  return value
    .replace(/<[^>]*>?/gm, "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .trim()
    .slice(0, maxLength);
}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function stringifyValue(value: unknown): string {
  if (Array.isArray(value)) {
    return value.map((item) => stringifyValue(item)).join(" | ");
  }

  if (value && typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch {
      return "[object]";
    }
  }

  if (value === undefined || value === null) {
    return "";
  }

  return String(value);
}

function flattenEntries(
  source: Record<string, unknown>,
  prefix = "",
): Array<{ key: string; value: string }> {
  const output: Array<{ key: string; value: string }> = [];

  Object.entries(source).forEach(([rawKey, rawValue]) => {
    if (rawValue === undefined || rawValue === null || rawValue === "") {
      return;
    }

    const key = prefix ? `${prefix}.${rawKey}` : rawKey;

    if (Array.isArray(rawValue)) {
      output.push({ key, value: stringifyValue(rawValue) });
      return;
    }

    if (rawValue && typeof rawValue === "object") {
      const nested = flattenEntries(rawValue as Record<string, unknown>, key);
      if (nested.length > 0) {
        output.push(...nested);
      } else {
        output.push({ key, value: stringifyValue(rawValue) });
      }
      return;
    }

    const clean = sanitizeInput(rawValue, 5000);
    if (clean) {
      output.push({ key, value: clean });
    }
  });

  return output;
}

function mapDisplayValue(key: string, value: string): string {
  if (key === "formType") {
    if (value === "contact") return "Contact";
    if (value === "career") return "Carriere";
    if (value === "partnership") return "Partenariat";
  }

  if (key === "kind") {
    if (value === "CONSULTATION") return "Consultation";
    if (value === "RENDEZ_VOUS") return "Rendez-vous";
  }

  if (key === "lang") {
    if (value === "fr") return "Francais";
    if (value === "en") return "Anglais";
  }

  return value;
}

function toRows(
  entries: Array<{ key: string; value: string }>,
): Array<{ label: string; value: string; key: string }> {
  const excludedKeys = new Set(["message"]);
  const byKey = new Map(entries.map((entry) => [entry.key, entry.value]));
  const used = new Set<string>();
  const rows: Array<{ label: string; value: string; key: string }> = [];

  ORDERED_KEYS.forEach((key) => {
    const value = byKey.get(key);
    if (!value || excludedKeys.has(key)) {
      return;
    }

    rows.push({
      key,
      label: LABELS_FR[key] || key,
      value: mapDisplayValue(key, value),
    });
    used.add(key);
  });

  entries.forEach((entry) => {
    if (used.has(entry.key) || excludedKeys.has(entry.key)) {
      return;
    }

    rows.push({
      key: entry.key,
      label: LABELS_FR[entry.key] || entry.key,
      value: mapDisplayValue(entry.key, entry.value),
    });
  });

  return rows;
}

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  setCorsHeaders(req, res);

  const originHeader = req.headers.origin;
  const origin = Array.isArray(originHeader) ? originHeader[0] || "" : originHeader || "";
  if (origin && !ALLOWED_ORIGINS.includes(origin)) {
    res.status(403).json({ error: "Origin not allowed" });
    return;
  }

  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }

  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  if (!process.env.RESEND_API_KEY) {
    res.status(500).json({ error: "Missing RESEND_API_KEY" });
    return;
  }

  let body: ContactPayload = {};
  try {
    body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
  } catch {
    res.status(400).json({ error: "Invalid JSON body" });
    return;
  }

  const entries = flattenEntries(body as Record<string, unknown>);
  const valueByKey = new Map(entries.map((entry) => [entry.key, entry.value]));

  const formTypeRaw = valueByKey.get("formType") || "contact";
  const formType = mapDisplayValue("formType", formTypeRaw);
  const interest = valueByKey.get("interest") || valueByKey.get("details.requestType") || "-";
  const name = valueByKey.get("name") || "Expediteur inconnu";
  const email = (valueByKey.get("email") || "").toLowerCase();
  const message = valueByKey.get("message") || "";

  if (email && !EMAIL_REGEX.test(email)) {
    res.status(400).json({ error: "Invalid email format" });
    return;
  }

  const resend = new Resend(process.env.RESEND_API_KEY);
  const rows = toRows(entries);

  const rowsHtml = rows
    .map((row) => {
      const safeLabel = escapeHtml(row.label);
      const safeValue = escapeHtml(row.value || "-").replace(/\n/g, "<br />");
      return `
        <tr>
          <td style="padding:8px 10px;border:1px solid #e5e7eb;font-weight:600;vertical-align:top;width:240px;">${safeLabel}</td>
          <td style="padding:8px 10px;border:1px solid #e5e7eb;">${safeValue}</td>
        </tr>
      `;
    })
    .join("");

  const textBody = rows.map((row) => `${row.label}: ${row.value || "-"}`).join("\n");

  try {
    const { data, error } = await resend.emails.send({
      from: process.env.RESEND_FROM || "Meta-V Services <noreply@meta-v-services.com>",
      to: "sales.metav@meta-v-services.com",
      replyTo: email || undefined,
      subject: `Nouvelle soumission ${formType} de ${name}`,
      html: `
        <div style="font-family:Arial,sans-serif;max-width:800px;margin:0 auto;color:#1f2937;">
          <h2 style="margin-bottom:8px;">Nouvelle soumission site web</h2>
          <p style="margin:0 0 12px 0;color:#6b7280;">Type de formulaire: <strong>${escapeHtml(formType)}</strong></p>
          <p style="margin:0 0 16px 0;color:#6b7280;">Interet: <strong>${escapeHtml(interest)}</strong></p>
          <table style="width:100%;border-collapse:collapse;">${rowsHtml}</table>
          ${message ? `<div style="margin-top:16px;padding:14px;border:1px solid #e5e7eb;border-radius:10px;background:#f9fafb;"><p style="margin:0 0 8px 0;font-weight:600;">Message</p><p style="margin:0;line-height:1.6;">${escapeHtml(message).replace(/\n/g, "<br />")}</p></div>` : ""}
        </div>
      `,
      text: message ? `${textBody}\n\nMessage:\n${message}` : textBody,
    });

    if (error) {
      res.status(502).json({ error: error.message || "Failed to send email" });
      return;
    }

    res.status(200).json({ ok: true, success: true, id: data?.id || null });
  } catch (error) {
    const messageText = error instanceof Error ? error.message : "Unknown server error";
    res.status(500).json({ error: messageText });
  }
}
