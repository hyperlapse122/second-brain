import { describe, expect, it } from "vitest";
import { bodyWithoutTitle, formatDue, formatRelative, formatSize, plainPreview } from "./format";

const at = (day: number, hour = 12, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();

describe("dates", () => {
  it("names near days and dates far ones", () => {
    expect(formatDue(at(22, 15, 5), at(22))).toBe("오늘 오후 3:05");
    expect(formatDue(at(23, 0), at(22, 23))).toBe("내일");
    expect(formatDue(at(19), at(22))).toBe("3일 전");
    expect(formatDue(at(31), at(22))).toBe("12월 31일 (목)");
  });

  it("counts past time", () => {
    expect(formatRelative(at(22, 11, 59), at(22))).toBe("1분 전");
    expect(formatRelative(at(22, 9), at(22))).toBe("3시간 전");
    expect(formatRelative(at(21, 23), at(22, 1))).toBe("어제");
  });
});

describe("text", () => {
  it("strips Markdown marks and citations from a preview", () => {
    expect(plainPreview("## 제목\n- **굵게** [링크](https://a.example) [n_0123456789abcdefghijkl]")).toBe("제목 굵게 링크");
  });

  it("drops a first line that repeats the title", () => {
    expect(bodyWithoutTitle("# 제목\n\n본문", "제목")).toBe("본문");
    expect(bodyWithoutTitle("다른 첫 줄\n본문", "제목")).toBe("다른 첫 줄\n본문");
  });

  it("writes file sizes", () => {
    expect([999, 12_300, 10_000_000].map(formatSize)).toEqual(["999B", "12KB", "10.0MB"]);
  });
});
