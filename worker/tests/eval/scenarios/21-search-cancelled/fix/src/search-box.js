// 글자를 멈춘 뒤 이만큼 기다렸다 한 번만 찾는다.
const WAIT_MS = 250;

export function createSearchBox({ onResult, fetcher = fetch }) {
  let current = null;
  let timer = null;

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
      clearTimeout(timer);
      if (text.trim()) timer = setTimeout(() => search(text.trim()), WAIT_MS);
    },
  };
}
