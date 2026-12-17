/**
 * Upload validation. The file's own bytes decide its type; the browser's
 * claimed MIME type and the file name are not trusted.
 */

export type AcceptedType = "pdf" | "csv" | "xlsx" | "jpeg" | "png";

export const MIME: Record<AcceptedType, string> = {
  pdf: "application/pdf",
  csv: "text/csv",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  jpeg: "image/jpeg",
  png: "image/png",
};

export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

export type FileCheck = { ok: true; type: AcceptedType; mime: string } | { ok: false; reason: string };

function startsWith(bytes: Uint8Array, sig: number[]) {
  return sig.every((b, i) => bytes[i] === b);
}

function containsAscii(bytes: Uint8Array, needle: string, limit = bytes.length) {
  const n = Array.from(needle, (c) => c.charCodeAt(0));
  const end = Math.min(limit, bytes.length) - n.length;
  outer: for (let i = 0; i <= end; i++) {
    for (let j = 0; j < n.length; j++) if (bytes[i + j] !== n[j]) continue outer;
    return true;
  }
  return false;
}

export function checkUpload(bytes: Uint8Array, fileName: string, allowed: AcceptedType[]): FileCheck {
  if (bytes.length === 0) return { ok: false, reason: "The file is empty." };
  if (bytes.length > MAX_UPLOAD_BYTES) return { ok: false, reason: "The file is larger than 15 MB." };

  let type: AcceptedType | null = null;
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) type = "pdf";
  else if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) type = "png";
  else if (startsWith(bytes, [0xff, 0xd8, 0xff])) type = "jpeg";
  else if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) {
    // ZIP container: accept only real XLSX workbooks without macros.
    if (!containsAscii(bytes, "xl/workbook.xml")) return { ok: false, reason: "This ZIP file is not an Excel .xlsx workbook." };
    if (containsAscii(bytes, "vbaProject.bin")) return { ok: false, reason: "Workbooks with macros are not accepted. Save as .xlsx without macros." };
    type = "xlsx";
  } else if (/\.(csv|txt)$/i.test(fileName) && looksLikeText(bytes)) type = "csv";

  if (!type) return { ok: false, reason: "Unsupported file. Upload a PDF, CSV, XLSX, JPEG or PNG." };
  if (!allowed.includes(type)) return { ok: false, reason: `${type.toUpperCase()} files are not accepted here.` };

  if (type === "pdf") {
    // Active content has no place in an invoice. Reject instead of storing it.
    for (const marker of ["/JavaScript", "/JS ", "/JS(", "/Launch", "/EmbeddedFile", "/OpenAction /JavaScript"]) {
      if (containsAscii(bytes, marker)) return { ok: false, reason: "This PDF contains active content (scripts or embedded files) and was blocked." };
    }
  }
  return { ok: true, type, mime: MIME[type] };
}

function looksLikeText(bytes: Uint8Array) {
  const sample = bytes.subarray(0, Math.min(bytes.length, 64 * 1024));
  if (sample.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(sample.length === bytes.length ? sample : bytes.subarray(0, trimToUtf8Boundary(sample)));
    return true;
  } catch {
    return false;
  }
}

function trimToUtf8Boundary(sample: Uint8Array) {
  let end = sample.length;
  while (end > 0 && (sample[end - 1] & 0xc0) === 0x80) end--;
  if (end > 0 && sample[end - 1] >= 0xc0) end--;
  return end;
}

export function safeFileName(name: string) {
  return name.replace(/[^\w.\- ]+/g, "_").slice(0, 120) || "upload";
}
