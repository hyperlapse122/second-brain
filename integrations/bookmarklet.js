(() => {
  const BRAIN_URL = "https://brain.example.com";
  const TOKEN = "sb_replace_me";
  const selection = String(getSelection()).trim();
  fetch(`${BRAIN_URL}/api/v1/capture`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      title: document.title,
      content: selection || document.title,
      url: location.href,
      kind: "reference",
      tags: ["web"],
      source: "bookmarklet",
    }),
  })
    .then((r) => r.json())
    .then((r) => alert(r.ok ? "Saved to Second Brain" : `Not saved: ${r.error?.message ?? "unknown error"}`))
    .catch((e) => alert(`Not saved: ${e.message}`));
})();
