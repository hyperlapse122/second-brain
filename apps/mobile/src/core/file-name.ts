// The server picks how to read a PDF, an Office document, or an image by the name's extension, and answers 415 without
// one (`routeAttachment` in apps/web). A shared file may come with no extension, so one is added from its MIME type.

const BY_MIME: Record<string, string> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "image/gif": "gif",
  "image/bmp": "bmp",
  "text/html": "html",
  "application/xml": "xml",
  "text/xml": "xml",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.ms-excel.sheet.macroenabled.12": "xlsm",
  "application/vnd.ms-excel.sheet.binary.macroenabled.12": "xlsb",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.oasis.opendocument.spreadsheet": "ods",
  "application/vnd.oasis.opendocument.text": "odt",
  "text/csv": "csv",
  "application/vnd.apple.numbers": "numbers",
  "application/json": "json",
  "text/markdown": "md",
  "text/calendar": "ics",
  "text/plain": "txt",
};

const KNOWN = new Set([...Object.values(BY_MIME), "jpeg", "htm", "et", "text", "markdown", "log", "yaml", "yml", "tsv"]);

/** A name the server can route and a file system can hold. */
export function fileName(name: string, mimeType: string): string {
  // Apple's file providers hand out Korean names decomposed, which a search for the typed word would miss.
  const clean = name.normalize("NFC").replace(/[/\\\u0000-\u001f\u007f]/g, "_").replace(/^\.+/, "").trim() || "file";
  // Long names fail to write: keep the end, which holds the extension.
  const short = [...clean].slice(-80).join("");
  const dot = short.lastIndexOf(".");
  if (dot > 0 && KNOWN.has(short.slice(dot + 1).toLowerCase())) return short;
  const extension = BY_MIME[mimeType.toLowerCase()] ?? (mimeType.startsWith("text/") ? "txt" : undefined);
  return extension ? `${short}.${extension}` : short;
}
