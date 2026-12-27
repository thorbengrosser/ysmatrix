// Countdown to a talk. "preload" keeps going with the phone locked; "live" also shows seconds.
export default {
  name: "Talk countdown",
  mode: ["preload", "live"],
  inputs: { title: "My next talk", room: "Saal 1", start: "2026-12-28T11:00" },

  every: 60,                               // preload: one picture per minute near the end ...
  end: ({ inputs }) => inputs.start,       // ... until the talk starts
  hold: 3600,                              // the last picture stays for an hour
  fps: 2,                                  // live

  draw({ g, until, inputs, mode, t }) {
    const left = until(inputs.start);
    const c = left.past ? "pink" : left.minutes < 5 ? "pink" : left.minutes < 15 ? "orange" : "green";

    g.box(0, 0, 64, 14, c);
    g.scroll(inputs.room, 2, "black", t);

    if (left.past) g.fit("NOW", 16, c, { max: 2 });
    else if (left.hours >= 2) g.fit(`${left.hours} h`, 16, c, { max: 2 });
    else if (mode === "live") g.fit(left.clock, 16, c, { max: 2 });
    else g.fit(`${left.minutes}m`, 16, c, { max: 2 });

    g.box(0, 38, 64, 1, c);
    g.wrap(inputs.title, 1, 40, 62, "light", { lines: 2 });
  },
};
