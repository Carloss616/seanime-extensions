// A slow item holds one worker while the rest move on, where a batch would
// wait for its slowest member.
export async function runPool<T>(
  items: T[],
  size: number,
  work: (item: T) => Promise<void>,
  stop: () => boolean,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length && !stop()) await work(items[next++]);
  };
  const n = Math.max(1, Math.min(size, items.length));
  await Promise.all(Array.from({ length: n }, worker));
}
