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

export function readColours(value: unknown): Colours {
  return Object.fromEntries(
    Object.entries(value ?? {}).filter((entry): entry is [string, Colour] => isColour(entry[1])),
  );
}

/** A group nobody chose a colour for always gets the same one, from its name. */
export function colourOf(colours: Colours, name: string): Colour {
  const key = name.toLowerCase();
  const sum = [...key].reduce((total, letter) => (total * 31 + letter.charCodeAt(0)) % 9973, 7);
  return colours[key] ?? (colourNames[sum % colourNames.length] as Colour);
}

/** The first colour no group has. */
export function freeColour(colours: Colours, names: string[]): Colour {
  const used = names.map((name) => colourOf(colours, name));
  return colourNames.find((each) => !used.includes(each)) ?? "blue";
}
