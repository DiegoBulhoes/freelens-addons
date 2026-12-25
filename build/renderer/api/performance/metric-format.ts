const SIZES = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
const SIZE = /^(?:B|[KMGTP]iB)(?:\/s)?$/;

export const axisValue = (value: number) =>
  value.toLocaleString(
    undefined,
    Math.abs(value) >= 1 ? { maximumFractionDigits: 2 } : { maximumSignificantDigits: 3 },
  );

/** Units whose values say their own: a size picks its scale, a flag becomes a word. */
export const isScaled = (unit: string) =>
  SIZE.test(unit) || /^(?:mCPU|s|min|h|d|%|1=.*)$/.test(unit);

/** A state, such as "1=ok, 0=error": a word to read, with no trend to draw. */
export const isState = (unit: string) => unit.startsWith("1=");

/** The unit a value reads best in, and what to multiply it by. A chart scales by its top. */
export function scaleOf(value: number, unit: string): { factor: number; unit: string } {
  if (SIZE.test(unit) && value !== 0) {
    const [size = "B", per] = unit.split("/");
    const from = SIZES.indexOf(size);
    const power = Math.floor(Math.log(Math.abs(value) * 1024 ** from) / Math.log(1024));
    const to = Math.min(Math.max(power, 0), SIZES.length - 1);
    return { factor: 1024 ** (from - to), unit: `${SIZES[to]}${per ? `/${per}` : ""}` };
  }
  if (unit === "s" && value >= 172_800) return { factor: 1 / 86_400, unit: "d" };
  if (unit === "s" && value >= 7200) return { factor: 1 / 3600, unit: "h" };
  if (unit === "s" && value >= 120) return { factor: 1 / 60, unit: "min" };
  return { factor: 1, unit };
}

export function formatValue(value: number, unit: string): string {
  if (unit === "%") return `${axisValue(value)}%`;
  if (unit === "mCPU" && value >= 1000) return `${axisValue(value / 1000)} CPU`;

  const flag = /^1=(\w+), 0=(\w+)$/.exec(unit);
  const word = value === 1 ? flag?.[1] : value === 0 ? flag?.[2] : undefined;
  if (word) return word === "ok" ? "OK" : word.charAt(0).toUpperCase() + word.slice(1);

  const scale = scaleOf(value, unit);
  return flag ? "" : `${axisValue(value * scale.factor)} ${scale.unit}`;
}

export const axisLabel = (value: number, unit: string) =>
  isScaled(unit) ? formatValue(value, unit) : axisValue(value);
