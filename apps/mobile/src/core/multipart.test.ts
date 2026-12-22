import { describe, expect, it } from "vitest";
import { captureFileBody } from "./multipart";

// Node's parser stands in for the server's. React Native's FormData type has no `get`.
const parse = async ({ body, contentType }: ReturnType<typeof captureFileBody>) =>
  (await new Response(body, { headers: { "Content-Type": contentType } }).formData()) as unknown as { get(name: string): unknown };

describe("captureFileBody", () => {
  it("arrives as the two parts the server reads, with a Korean name intact", async () => {
    const bytes = new Uint8Array([0, 13, 10, 45, 45, 255]);
    const form = await parse(captureFileBody(`{"title":"제목"}`, { name: '회의 "자료".pdf', mimeType: "application/pdf", bytes }, "b0undary"));
    expect(JSON.parse(form.get("meta") as string)).toEqual({ title: "제목" });
    const file = form.get("file") as File;
    expect(file.name).toBe('회의 "자료".pdf');
    expect(file.type).toBe("application/pdf");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes);
  });

  it("cannot be broken by a type with a line break", async () => {
    const form = await parse(captureFileBody("{}", { name: "a", mimeType: "text/plain\r\nX: y", bytes: new Uint8Array() }, "b"));
    expect((form.get("file") as File).type).toBe("application/octet-stream");
  });
});
