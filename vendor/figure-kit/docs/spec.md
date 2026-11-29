# figure.json reference

A figure is one JSON object. `figure check` tells you everything that is wrong with it, in plain words.

## Coordinates

| axis | direction | zero |
|---|---|---|
| `x` | left to right | left edge |
| `y` | back to front | the back; the viewer stands at the front (large `y`) |
| `z` | up | the ground |

Compass words used by `room` and `stairs`: **north** = back (small `y`), **south** = front (large `y`),
**west** = left (small `x`), **east** = right (large `x`). In Top view north is at the top of the screen.

One unit is whatever `"units"` says. Use the same unit for every number.

## Top level

| key | required | meaning |
|---|---|---|
| `title` | yes | Shown above the figure. |
| `subtitle` | no | One sentence under the title. |
| `units` | recommended | `"mm"`, `"cm"`, `"m"`, `"ft"` ... shown with sizes. |
| `source` | recommended | Where the sizes come from and what is approximate. Shown under the figure. |
| `parts` | yes | List of parts, in the order they should be numbered. |
| `flows` | no | Lines drawn over the figure to show something moving. |
| `steps` | no | A walkthrough. Each step highlights parts, shows flows and moves the camera. |
| `view` | no | Starting camera: `{"rotate": -38, "tilt": 34}` (degrees). |
| `defaults` | no | For `room`: `{"wall": 0.3, "wallHeight": 2.6, "floor": 0.2}`. |

## A part

| key | required | meaning |
|---|---|---|
| `id` | recommended | Lowercase letters, digits, dashes. Made from the name if missing. Must be unique. |
| `name` | yes | What people call it. Shown on the figure. |
| `role` | recommended | One sentence: what it does. Shown when the part is picked, and read out by voice. |
| `solids` | yes | One or more shapes (below). |
| `size` | no | Any text (`"9'-10\" × 12'-0\""`), or `"auto"` to print the part's width × depth × height. |
| `aliases` | no | Other names people use: `["operation theatre", "surgery"]`. Used by typed and spoken commands. |
| `ghost` | no | `true` draws the part see-through. Use it for a casing, a lid or a roof. |
| `labelAt` | no | `{"x":..,"y":..,"z":..}` moves the name tag. Default: top centre of the part. |

## Shapes

Every solid has `"shape"` and may have `"look"` or `"color"`. `z` defaults to 0 when left out.

### box
`x, y, z` = back-left-bottom corner. `w` along x, `d` along y, `h` up. Optional `round` = corner radius seen from above.
```json
{ "shape": "box", "x": 0, "y": 0, "z": 0, "w": 40, "d": 30, "h": 4, "round": 2, "look": "base" }
```

### cylinder
`x, y` = centre, `z` = bottom, `r` = radius, `h` = height. Stands upright unless `axis` is `"x"` or `"y"`,
in which case `x, y, z` is the centre of one end and it runs `h` along that axis. `r2` = radius at the far end
(a cone or funnel); `r2: 0` makes a point.
```json
{ "shape": "cylinder", "x": 160, "y": 150, "z": 20, "r": 45, "h": 195, "look": "metal" }
{ "shape": "cylinder", "axis": "y", "x": 160, "y": 30, "z": 60, "r": 22, "h": 70 }
```

### sphere
`x, y, z` = centre, `r` = radius.

### prism
An outline seen from above, pushed up. `points` go round the outline in order; it may be L-shaped.
```json
{ "shape": "prism", "points": [[0,0],[40,0],[40,20],[20,20],[20,40],[0,40]], "z": 0, "h": 3 }
```

### pipe
A round tube through a list of `[x, y, z]` points. Use it for hoses, cables, ducts and wires.
```json
{ "shape": "pipe", "r": 5, "points": [[118,150,190],[60,200,190],[40,250,190],[40,255,95]] }
```

### room
A floor with low walls just inside the rectangle `x, y, w, d`. Walls are cut low so the inside shows.
- `doors`: `{"side": "south", "at": 2, "w": 3}`. `at` is measured along the wall from its west end
  (north and south walls) or its north end (east and west walls).
- `open`: sides with no wall at all, e.g. `["south"]`.
- `wall` = wall thickness (0 for none), `h` = wall height, `floor` = floor thickness.
Rooms next to each other should touch, not overlap.
```json
{ "shape": "room", "x": 0, "y": 10, "w": 8, "d": 10, "doors": [{ "side": "east", "at": 3, "w": 3 }] }
```

### stairs
`x, y, z, w, d, h` is the block the stairs fill. `steps` = how many (default 5). `up` = the side they climb towards.

## Looks

`body` (default, off-white) · `white` · `light` · `grey` · `dark` · `metal` · `blue` · `green` · `yellow` · `red` ·
`floor` · `wall` · `base`. Or `"color": "#c8d6e5"`. Keep most parts neutral and use colour to mean something.

## Flows

```json
"flows": [
  { "id": "water", "name": "Water", "path": ["tank", "pump", "boiler", "group", "cup"] },
  { "id": "steam", "name": "Steam", "color": "#c2410c", "path": ["boiler", [60, 200, 196], [40, 255, 95]], "always": false }
]
```
`path` has two or more stops, each a part id (the line passes through the middle of that part) or an `[x, y, z]`
point. The arrow points at the last stop. A flow shows while a step that names it is active, or always with
`"always": true`.

## Steps

```json
"steps": [
  { "title": "Pump", "time": "0 s", "text": "The pump pushes water into the boiler.",
    "parts": ["pump", "hoses"], "flows": ["water"], "view": { "rotate": -20, "tilt": 14, "zoom": 1.2 } }
]
```
| key | meaning |
|---|---|
| `title` | required, a word or two |
| `text` | one or two sentences, shown on the figure |
| `time` | optional label under the step's mark on the timeline (`"0 s"`, `"t = 3 ms"`, `"boot"`) |
| `parts` | ids to highlight; everything else dims |
| `flows` | flow ids to show |
| `view` | `"3d"`, `"top"`, `"front"`, `"side"`, or `{"rotate", "tilt", "zoom"}`. Left out: the camera flies to the step's parts. |

## What the check tells you

- **ERROR** lines must be fixed; the build refuses until they are.
- **WARN** lines do not stop the build. The common ones:
  - *"a" and "b" overlap*: two solid boxes share space. Move or shrink one.
  - *A solid of "a" floats*: nothing touches it and it is off the ground.
  - *look "x" is not known*: a typo in a look; the message suggests the nearest one.
- **Text maps**: a top view and a front view made of characters. Each character is a part's mark
  (1-9, then a-z, then A-Z), listed in the table above the maps. `.` is empty. Use them to confirm that
  left/right, back/front and up/down came out the way you meant.
- `figure check file.json --json` prints the same as JSON.
