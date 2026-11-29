---
name: figure-kit
description: Make a labelled, interactive 3D figure of a real object (machine, device, building, board) from a small JSON file. Use when asked to draw, diagram, visualise or explain how something is built or works.
---

# figure-kit

You do NOT write HTML, SVG, WebGL or JavaScript. You write ONE file, `figure.json`, that lists the real parts
of the thing and where each one is. The kit turns it into the finished page: 3D view with rotate, tilt, pan
and zoom, a name on every part, click-to-highlight, a step-by-step walkthrough, flow lines, and a control
API for agents.

Kit folder: `<KIT>`

## The loop (do every step, in order)

1. `node <KIT>/bin/figure.mjs new my-figure --from blank` (or copy the closest file in `<KIT>/examples/`).
2. Edit `my-figure/figure.json`.
3. `node <KIT>/bin/figure.mjs check my-figure/figure.json`
4. Fix every line that starts with `ERROR`. Read every `WARN` and fix it unless it is intended.
   Read the two text maps: each character is a part number. If a part is in the wrong place on the map,
   its numbers are wrong. Run check again. Repeat until it says `OK`.
5. `node <KIT>/bin/figure.mjs build my-figure/figure.json` writes `my-figure/index.html`.
6. Tell the user the path of `index.html`, how many parts it has, and what is real versus guessed.

Never skip step 3. Never hand over a figure whose check has an ERROR.

## Coordinates (get this right first)

- `x` goes left to right.
- `y` goes from the BACK (0) to the FRONT (large). The viewer stands at the front.
- `z` is height. The ground is `z: 0`.
- A box is placed by its back-left-bottom corner `x, y, z` and its size `w` (along x), `d` (along y), `h` (along z).
- Use one real unit everywhere and name it in `"units"` (mm, cm, m, ft).

## Minimal figure.json

```json
{
  "title": "Desk lamp",
  "subtitle": "A lamp with a weighted base, an arm and a shade.",
  "units": "cm",
  "source": "Sizes are typical, not measured.",
  "parts": [
    { "id": "base", "name": "Base", "size": "auto", "role": "Heavy disc that keeps the lamp upright.",
      "solids": [{ "shape": "cylinder", "x": 10, "y": 10, "z": 0, "r": 9, "h": 2, "look": "dark" }] },
    { "id": "arm", "name": "Arm", "size": "auto", "role": "Holds the shade above the desk.",
      "solids": [{ "shape": "cylinder", "x": 10, "y": 10, "z": 2, "r": 1, "h": 38, "look": "metal" }] },
    { "id": "shade", "name": "Shade", "size": "auto", "role": "Directs the light down.",
      "solids": [{ "shape": "cylinder", "x": 10, "y": 10, "z": 40, "r": 9, "r2": 3, "h": 10, "look": "yellow" }] }
  ]
}
```

## Parts

One part = one real thing a person would point at and name. List them all; 8 to 40 parts is a good figure.
Each part needs: `id` (lowercase, dashes), `name`, `role` (one sentence: what it does), `solids` (one or more).
Optional: `size` (text, or `"auto"`), `aliases` (other names people say), `ghost: true` (see-through, for a casing).

## Shapes for `solids`

| shape | needs | notes |
|---|---|---|
| `box` | x y z w d h | add `"round": 2` for rounded corners |
| `cylinder` | x y z r h | x,y is the centre; stands up from z. `"axis": "x"` or `"y"` lays it down. `"r2"` = radius at the far end (cone) |
| `sphere` | x y z r | x,y,z is the centre |
| `prism` | points z h | `points` is the outline seen from above: `[[x,y],[x,y],...]` |
| `pipe` | points r | `points` are `[x,y,z]` the pipe passes through; use for hoses, cables, tubes |
| `room` | x y w d | a floor with low walls; `"doors": [{"side":"south","at":2,"w":3}]`; north = back, south = front, west = left, east = right |
| `stairs` | x y z w d h | `"steps": 5`, `"up": "north"` (the side it climbs towards) |

`look` (colour): body, white, light, grey, dark, metal, blue, green, yellow, red, floor, wall, base. Or `"color": "#aabbcc"`.

## Rules that make the figure right

1. Things rest on things. A part's `z` is the top of what it sits on. Top of a box = its `z + h`.
2. Two solid parts never share the same space. They may touch.
3. Nothing floats. If the check says a solid floats, give it something to stand on or hang from.
4. Real sizes. Look the sizes up or estimate from a known one, and say which in `"source"`.
5. Put the casing or shell in as a part with `"ghost": true` so the inside shows.
6. Do not invent parts to fill space. Do not leave real parts out.

## Showing how it works (optional but wanted for any process)

```json
"flows": [{ "id": "water", "name": "Water", "path": ["tank", "pump", "boiler"] }],
"steps": [
  { "title": "Pump", "text": "The pump pushes water into the boiler.", "parts": ["pump"], "flows": ["water"] },
  { "title": "Heat", "text": "The boiler heats it.", "parts": ["boiler"], "view": "front" }
]
```

`path` items are part ids or `[x,y,z]` points. `view` is `"3d"`, `"top"`, `"front"`, `"side"` or `{"rotate":30,"tilt":25,"zoom":1.5}`.

## More

- Full reference: `<KIT>/docs/spec.md`
- Worked examples: `<KIT>/examples/espresso-machine` (machine, steps, flows, ghost casing), `<KIT>/examples/rooms` (floor plan with `room`), `<KIT>/examples/vet-hospital` (large building from a drawing)
- Letting an agent or voice assistant drive the finished figure: `<KIT>/docs/drive.md`
