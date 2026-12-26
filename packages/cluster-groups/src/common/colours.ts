/** The user's own marks, not the theme's: each is readable on the light and the dark one. */
export const COLOURS = {
  blue: "#4c8dd6",
  teal: "#2aa5a0",
  green: "#4caf50",
  yellow: "#d4a017",
  orange: "#e67e22",
  red: "#e05252",
  pink: "#d65ca3",
  purple: "#9b6dd6",
} as const;

export type Colour = keyof typeof COLOURS;

/** By the group's name in lower case, so a change of case keeps the colour. */
export type Colours = Record<string, Colour>;

export const colourNames = Object.keys(COLOURS) as Colour[];

const isColour = (value: unknown): value is Colour => colourNames.includes(value as Colour);

export function readColour(value: unknown): Colour | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isColour(value)) throw new Error("The group's colour is not one of the list.");
  return value;
}

/** The colour the fewest groups have, the first of the list among equals. */
export function freeColour(colours: Colours): Colour {
  const used = Object.values(colours);
  const uses = (colour: Colour) => used.filter((each) => each === colour).length;
  return colourNames.reduce((best, each) => (uses(each) < uses(best) ? each : best));
}

/** The colours of these groups only, with a free one for each that has none. */
export function completeColours(value: object, names: string[]): Colours {
  const keys = names.map((name) => name.toLowerCase());
  const colours: Colours = Object.fromEntries(
    Object.entries(value).filter(([key, colour]) => keys.includes(key) && isColour(colour)),
  );
  for (const key of keys) {
    if (!Object.hasOwn(colours, key)) colours[key] = freeColour(colours);
  }
  return colours;
}

export const colourOf = (colours: Colours, name: string): Colour => {
  const key = name.toLowerCase();
  return Object.hasOwn(colours, key) ? (colours[key] as Colour) : "blue";
};
