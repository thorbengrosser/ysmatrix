# Scene format

A scene is one JavaScript file that draws on a 64×64 RGB LED panel. The [web page](index.html) runs it
**on the phone** and sends the result to the panel; the panel itself cannot run code. This page is
written so that it can be pasted into a chat with an AI assistant: "Write a backpack scene that …".

```js
export default {
  name: "Hello",                 // also its identity: adding the same name again replaces it
  mode: "gif",                   // or a list, e.g. ["preload", "live"]; the first is the default
  seconds: 4, fps: 10,
  inputs: { who: "World" },      // become form fields: text, number, true/false, "2026-12-28T11:00"
  draw({ g, t, inputs }) {
    g.squares(1, "green", t);
    g.box(0, 8, 64, 48, "green");
    g.fit(inputs.who, 20, "black");
    g.squares(58, "green", -t);
  },
};
```

Rules: one file, no imports, one line starting with `export default`, helpers above it. `draw` paints
the whole picture every time (it starts black) and must depend only on its arguments, not on
earlier calls or `Math.random()`. Do not start timers or touch the page.

## Modes

| Mode | Fields (default) | Phone needed afterwards |
|---|---|---|
| `gif` | `seconds` (4), `fps` (10, max 20); at most 400 frames. Make the end lead into the start | no |
| `live` | `fps` (4, max 15), `refresh` (60, seconds between `load` calls) | yes, page open on screen |
| `preload` | `every` (60, seconds per picture), `end` (time, or function returning one) or `count`, `hold` (3600, seconds for the last picture) | no |
| `plan` | `plan: [{ at: "18:00", slot: 3, brightness: 5 }, …]`, no `draw` | yes, page open on screen |

`preload` stores still pictures in free slots, one per step, so at most 60 minus the slots in use.
With `end`, waits of more than 30 steps use the full rate only for the last 15 steps, then every 5th, 30th
and 60th step further out.
`t` is always 0 there and `now` is the time each picture appears. `live` sends only changed areas:
calm scenes with small changes look best, full-screen motion belongs in a GIF.

## `draw({ g, t, now, until, data, inputs, mode })`

* `t`: seconds since the start. `now`: a `Date`, in the phone's time zone.
* `until("2026-12-28T11:00")` or `until("11:00")` (today) returns
  `{ past, seconds, minutes, hours, days, clock }`: whole totals, `clock` like `04:59` or `1:05:09`.
* `data`: whatever `load` returned, else `null`.

Coordinates start at 0,0 in the top left. Colours: `green teal lavender purple pink coral orange
yellow light black white` or `"#rrggbb"`. Black means LEDs off. A GIF can use 256 colours.

| Call | |
|---|---|
| `g.clear(c)`, `g.pixel(x, y, c)`, `g.box(x, y, w, h, c)`, `g.frame(x, y, w, h, c, thick)` | |
| `g.circle(cx, cy, r, c)`, `g.line(x0, y0, x1, y1, c)` | |
| `g.text(text, x, y, c, { size, align })` | 40C3 font. `y` = top of capitals, which are 10 × size tall; letters are about 8 × size wide. Returns the width |
| `g.fit(text, y, c, { max, width })` | Centred in the largest size up to `max` (3) that fits |
| `g.scroll(text, y, c, t, { size, speed })` | Centred if it fits, else scrolls |
| `g.wrap(text, x, y, width, c, { lines })` | Word-wrapped, 12 px per line |
| `g.textWidth(text, size)` | |
| `g.icon(name, x, y, c, scale)` | logo 48×62, phone 35×21, bottle 12×37, rocket 22×38, smiley 25×25, cat 37×27, heart 38×36, usb 20×22, tv 30×31, star 21×21, arrow 27×15, trojan 32×24, swirl 27×26 |
| `g.sprite(rows, x, y, { "#": "pink" }, scale)` | Own pixel art: strings, one character per pixel |
| `g.squares(y, c, t)` | The guide's marching squares, 5 px tall |

Text covers Latin letters with accents. For reading from a distance use size 2 or 3, high contrast and
few words.

## `async load({ inputs, now, fetchJson, fetchText })`

Optional. Gets data before a scene starts, and every `refresh` seconds in live mode. The server must
allow requests from web pages (CORS) and use HTTPS. Keep the last good value in mind: `data` stays as it was
when an update fails. Do not put passwords or tokens in a scene you share.

## Status

`gif` uses the upload already proven on hardware. Not yet confirmed on a real panel: play times of a minute
and longer, whether a loop always starts with its first slot (both matter for `preload`), and the speed
of `live`.
