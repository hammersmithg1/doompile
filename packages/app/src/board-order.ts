import type { Task } from "./library";

// Stable defaults preserve date ordering. Only the moved card needs to be
// written. Filtering a board must never renumber its invisible neighbours.
const digits = "0123456789abcdefghijklmnopqrstuvwxyz";
export const validRank = (rank: unknown): rank is string =>
  typeof rank === "string" && /^[0-9a-z]{0,255}[1-9a-z]$/.test(rank);

export function cardRank(task: Task) {
  return task.boardRank ?? (task.date ? "d" + task.date.replaceAll("-", "") : "n") +
    task.key.replace(/[^a-z0-9]/g, "") + "h";
}

export function compareCards(a: Task, b: Task) {
  const x = cardRank(a), y = cardRank(b);
  return Number(b.pinned) - Number(a.pinned) || (x === y ? a.key.localeCompare(b.key) : x < y ? -1 : 1);
}

// Midpoint in the alphabet. When two digits are adjacent, keep the low
// one and extend its suffix. No key ends in zero, so a prefix has room too.
export function betweenCards(left?: Task, right?: Task): string | undefined {
  const a = left ? cardRank(left) : "";
  let b = right ? cardRank(right) : "";
  if (b && b <= a) return;
  let prefix = "";
  for (let i = 0; i < 256; i++) {
    const low = a[i] ? digits.indexOf(a[i]) : 0;
    const high = b[i] ? digits.indexOf(b[i]) : digits.length;
    if (high - low > 1) return prefix + digits[Math.floor((low + high) / 2)];
    prefix += digits[low];
    if (high > low) b = "";
  }
}
