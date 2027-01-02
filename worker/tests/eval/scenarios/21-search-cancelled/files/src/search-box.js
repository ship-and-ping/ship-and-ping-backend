export function createSearchBox({ onResult, fetcher = fetch }) {
  let current = null;

  async function search(text) {
    current?.abort();
    current = new AbortController();
    try {
      const response = await fetcher("/api/plants?q=" + encodeURIComponent(text), { signal: current.signal });
      onResult(await response.json());
    } catch (error) {
      if (error.name !== "AbortError") throw error;
    }
  }

  return {
    input(text) {
      if (text.trim()) search(text.trim());
    },
  };
}
