export function createApplyForm({ onDone, onFail, fetcher = fetch }) {
  let sending = false;

  async function apply(classId, name) {
    if (sending) return;
    sending = true;
    try {
      const response = await fetcher("/api/applications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ classId, name }),
      });
      if (response.ok) onDone(await response.json());
      else if (response.status !== 409) onFail(response.status);
    } finally {
      sending = false;
    }
  }

  return {
    press(classId, name) {
      if (name.trim()) return apply(classId, name.trim());
    },
  };
}
