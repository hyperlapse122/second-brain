/** `mail` is a protected message (rpmsg); `file` is a protected attachment. Null is anything else. */
export type MipKind = "mail" | "file" | null;

export interface MipCandidate {
  name: string;
  contentType?: string;
  bytes: Uint8Array;
}

const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const OFFICE_EXTENSIONS = new Set([".docx", ".xlsx", ".pptx", ".doc", ".xls", ".ppt"]);
const PDF_SCAN_BYTES = 64 * 1024;

/**
 * Extensions a file keeps behind the `p` of its protected wrapper, such as `.ppdf` for a protected `.pdf`. Listing
 * them keeps `.pdf`, `.png`, `.ppt`, and `.pptx` from reading as wrappers.
 */
const WRAPPED_BASES = new Set(["txt", "xml", "csv", "rtf", "log", "json", "jpg", "jpeg", "png", "gif", "bmp", "tif", "tiff", "pdf", "html", "htm", "mp3", "mp4", "wav", "zip"]);

const utf16le = (text: string) => Uint8Array.from([...text].flatMap((c) => [c.charCodeAt(0), 0]));
const ENCRYPTED_PACKAGE = utf16le("EncryptedPackage");
const DRM_DATA_SPACE = utf16le("DRMEncryptedDataSpace");
const IRM_SERVICES = new TextEncoder().encode("/MicrosoftIRMServices");

const extensionOf = (name: string) => {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot).toLowerCase();
};

function startsWith(bytes: Uint8Array, prefix: readonly number[]): boolean {
  return prefix.length <= bytes.length && prefix.every((b, i) => bytes[i] === b);
}

function contains(bytes: Uint8Array, needle: Uint8Array, limit = bytes.length): boolean {
  const end = Math.min(bytes.length, limit) - needle.length;
  const first = needle[0]!;
  for (let i = bytes.indexOf(first); i >= 0 && i <= end; i = bytes.indexOf(first, i + 1)) {
    if (needle.every((b, j) => bytes[i + j] === b)) return true;
  }
  return false;
}

function isWrapperExtension(ext: string): boolean {
  return ext === ".pfile" || (ext.startsWith(".p") && WRAPPED_BASES.has(ext.slice(2)));
}

/** Tells whether a mail or an attachment is protected by Microsoft Information Protection (formerly Azure RMS). */
export function detectMip({ name, contentType, bytes }: MipCandidate): MipKind {
  const ext = extensionOf(name);
  if (ext === ".rpmsg" || contentType?.toLowerCase().startsWith("application/x-microsoft-rpmsg-message")) return "mail";
  if (isWrapperExtension(ext)) return "file";
  if (OFFICE_EXTENSIONS.has(ext) && startsWith(bytes, OLE_MAGIC) && (contains(bytes, ENCRYPTED_PACKAGE) || contains(bytes, DRM_DATA_SPACE))) {
    return "file";
  }
  if ((ext === ".pdf" || contentType?.toLowerCase() === "application/pdf") && contains(bytes, IRM_SERVICES, PDF_SCAN_BYTES)) return "file";
  return null;
}
