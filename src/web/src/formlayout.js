// field widths on the 12-part grid of a form
export const FIELD_WIDTHS = [
    ["full", "Full width (1 column)"],
    ["threequarters", "Three quarters"],
    ["twothirds", "Two thirds"],
    ["half", "Half (2 columns)"],
    ["third", "One third (3 columns)"],
    ["quarter", "One quarter (4 columns)"],
];

export const spanOf = (w) =>
    ({ full: 12, threequarters: 9, twothirds: 8, half: 6, third: 4, quarter: 3 })[w] ?? 12;