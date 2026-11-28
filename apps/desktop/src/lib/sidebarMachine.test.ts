import { expect, it } from "vitest";
import { reduceSidebars, type Side, type SidebarState } from "./sidebarMachine";

const docked = (open: "none" | Side | "both"): SidebarState => ({
	mode: "docked",
	open,
});
const overlay = (open: Side): SidebarState => ({ mode: "overlay", open });
const bounds = (width: number) => ({ width, leftWidth: 220, rightWidth: 360 });

// Docked-state edges in sidebar-states.tldr: each button toggles only its own side when both fit.
it.each([
	["none", "left", "left"],
	["none", "right", "right"],
	["left", "left", "none"],
	["left", "right", "both"],
	["right", "right", "none"],
	["right", "left", "both"],
	["both", "left", "right"],
	["both", "right", "left"],
] as const)("wide: %s + toggle %s → %s", (from, side, to) => {
	expect(
		reduceSidebars(docked(from), {
			type: "TOGGLE",
			side,
			bounds: bounds(1200),
		}),
	).toEqual(docked(to));
});

// The narrow lane replaces the other panel instead of entering the forbidden both-overlays state.
it.each([
	"left",
	"right",
] as const)("narrow: %s wins, docks alone when possible, and closes on a second press", (side) => {
	const other = side === "left" ? "right" : "left";
	const opened = reduceSidebars(docked(other), {
		type: "TOGGLE",
		side,
		bounds: bounds(700),
	});
	expect(opened).toEqual(docked(side));
	const floated = reduceSidebars(docked("none"), {
		type: "TOGGLE",
		side,
		bounds: bounds(500),
	});
	expect(floated).toEqual(overlay(side));
	expect(
		reduceSidebars(overlay(other), {
			type: "TOGGLE",
			side,
			bounds: bounds(500),
		}),
	).toEqual(overlay(side));
	expect(
		reduceSidebars(floated, { type: "TOGGLE", side, bounds: bounds(500) }),
	).toEqual(docked("none"));
});

it.each([
	879, 880,
])("the 300px editor boundary at workspace width %i", (width) => {
	expect(
		reduceSidebars(docked("left"), {
			type: "OPEN",
			side: "right",
			bounds: bounds(width),
		}),
	).toEqual(docked(width === 880 ? "both" : "right"));
});

it.each([
	{ from: docked("both"), previous: 1200, width: 879, to: docked("none") },
	{ from: docked("both"), previous: 1200, width: 880, to: docked("both") },
	{ from: overlay("right"), previous: 600, width: 550, to: overlay("right") },
	{ from: overlay("left"), previous: 500, width: 450, to: overlay("left") },
	{ from: overlay("right"), previous: 500, width: 660, to: docked("right") },
	{ from: overlay("right"), previous: 500, width: 550, to: overlay("right") },
	{ from: docked("none"), previous: 500, width: 1600, to: docked("none") },
])("resize $from.open from $previous to $width → $to.mode/$to.open", ({
	from,
	previous,
	width,
	to,
}) => {
	expect(
		reduceSidebars(from, {
			type: "RESIZE",
			previousWidth: previous,
			bounds: bounds(width),
		}),
	).toEqual(to);
});

it("panel resizing cannot squeeze the editor between two panels", () => {
	expect(
		reduceSidebars(docked("both"), {
			type: "RESIZE",
			previousWidth: 900,
			bounds: { ...bounds(900), leftWidth: 300 },
		}),
	).toEqual(docked("none"));
	expect(
		reduceSidebars(docked("left"), {
			type: "RESIZE",
			previousWidth: 600,
			bounds: { ...bounds(600), leftWidth: 360 },
		}),
	).toEqual(overlay("left"));
});

it.each([
	{ open: "both", width: 879, to: docked("none") },
	{ open: "both", width: 880, to: docked("both") },
	{ open: "left", width: 500, to: docked("none") },
	{ open: "right", width: 700, to: docked("right") },
] as const)("restore $open at $width validates the saved preference", ({
	open,
	width,
	to,
}) => {
	expect(
		reduceSidebars(docked("none"), {
			type: "RESTORE",
			open,
			bounds: bounds(width),
		}),
	).toEqual(to);
});

it("closing another side leaves an overlay alone; opening an open side does not toggle it shut", () => {
	expect(
		reduceSidebars(overlay("left"), { type: "CLOSE", side: "right" }),
	).toEqual(overlay("left"));
	expect(
		reduceSidebars(overlay("left"), {
			type: "OPEN",
			side: "left",
			bounds: bounds(500),
		}),
	).toEqual(overlay("left"));
});
