export const labelPrefix = "needs-release/";

const relativeRank = new Map([
  ["patch", 1],
  ["minor", 2],
  ["major", 3],
]);

const semverPattern =
  /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-((?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*))?$/;

export function isValidVersion(version: string): boolean {
  return relativeRank.has(version) || semverPattern.test(version);
}

function comparePrerelease(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) {
    return b.length - a.length;
  }
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const left = a[i] ?? "";
    const right = b[i] ?? "";
    if (left === right) {
      continue;
    }
    const leftNum = /^[0-9]+$/.test(left);
    const rightNum = /^[0-9]+$/.test(right);
    if (leftNum && rightNum) {
      return Number(left) - Number(right);
    }
    if (leftNum !== rightNum) {
      return leftNum ? -1 : 1;
    }
    return left < right ? -1 : 1;
  }
  return a.length - b.length;
}

function compareVersions(a: string, b: string): number {
  const rankA = relativeRank.get(a);
  const rankB = relativeRank.get(b);
  if (rankA !== undefined || rankB !== undefined) {
    return (rankA ?? Infinity) - (rankB ?? Infinity);
  }
  const matchA = semverPattern.exec(a)!;
  const matchB = semverPattern.exec(b)!;
  for (let i = 1; i <= 3; i++) {
    const diff = Number(matchA[i]) - Number(matchB[i]);
    if (diff !== 0) {
      return diff;
    }
  }
  return comparePrerelease(matchA[4] ? matchA[4].split(".") : [], matchB[4] ? matchB[4].split(".") : []);
}

export function selectReleaseVersion(labels: readonly string[]): string | undefined {
  let chosen: string | undefined;
  for (const label of labels) {
    if (!label.startsWith(labelPrefix)) {
      continue;
    }
    const candidate = label.slice(labelPrefix.length);
    if (!isValidVersion(candidate)) {
      continue;
    }
    if (chosen === undefined || compareVersions(candidate, chosen) > 0) {
      chosen = candidate;
    }
  }
  return chosen;
}
