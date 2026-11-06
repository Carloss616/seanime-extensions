import { K_INSTANCE_ID } from "./constants";

export function deriveInstanceId(
  existing: unknown,
  now: number,
  rand: number,
): string {
  if (typeof existing === "string" && existing.length > 0) return existing;
  const suffix = rand.toString(36).slice(2) || "0";
  return `${now}-${suffix}`;
}

// Never synced: it identifies which machine authored a manual match.
export function getInstanceId(): string {
  const id = deriveInstanceId(
    $storage.get(K_INSTANCE_ID),
    Date.now(),
    Math.random(),
  );
  $storage.set(K_INSTANCE_ID, id);
  return id;
}
