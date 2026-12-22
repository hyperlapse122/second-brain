export interface UploadFile {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}

// As browsers write a part's file name: raw UTF-8, with only the characters that would break the header escaped.
const headerValue = (value: string) => value.replace(/"/g, "%22").replace(/\r/g, "%0D").replace(/\n/g, "%0A");

/**
 * The body of `POST /capture/file`. Written here because `expo/fetch` percent-encodes a part's file name, and the
 * server puts that name in the note.
 */
export function captureFileBody(meta: string, file: UploadFile, boundary: string): { body: Uint8Array<ArrayBuffer>; contentType: string } {
  const text = new TextEncoder();
  const head = text.encode(
    `--${boundary}\r\nContent-Disposition: form-data; name="meta"\r\n\r\n${meta}\r\n` +
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${headerValue(file.name)}"\r\n` +
      `Content-Type: ${/^[\w.+-]+\/[\w.+-]+$/.test(file.mimeType) ? file.mimeType : "application/octet-stream"}\r\n\r\n`,
  );
  const tail = text.encode(`\r\n--${boundary}--\r\n`);
  const body = new Uint8Array(head.length + file.bytes.length + tail.length);
  body.set(head, 0);
  body.set(file.bytes, head.length);
  body.set(tail, head.length + file.bytes.length);
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}
