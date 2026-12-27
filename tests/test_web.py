"""The browser port (web/ysmatrix.js) must produce the same bytes as the Python package."""
import io
import json
import shutil
import subprocess
from pathlib import Path

import pytest
from PIL import Image

from ysmatrix import commands as cmd
from ysmatrix import framing, ystp

import vectors as v

MODULE = Path(__file__).parent.parent / "web" / "ysmatrix.js"
pytestmark = pytest.mark.skipif(shutil.which("node") is None, reason="needs node")


def js(expr: str, **data):
    """Evaluate a JS expression with the module as ``ys``; byte arrays come back as lists."""
    code = f"""
        import * as ys from {json.dumps(MODULE.as_uri())};
        const d = {json.dumps(data)};
        console.log(JSON.stringify({expr}, (k, x) => x instanceof Uint8Array ? Array.from(x) : x));
    """
    out = subprocess.run(["node", "--input-type=module"], input=code, capture_output=True, text=True, check=True)
    return json.loads(out.stdout)


def test_frames_match_the_app():
    for raw, call in [(v.FRAME_POWER_ON, "ys.power(true)"), (v.FRAME_POWER_OFF, "ys.power(false)"),
                      (v.FRAME_BRIGHTNESS_11, "ys.brightness(11)"), (v.FRAME_PLAY_SINGLE_3, "ys.play(3)"),
                      (v.FRAME_PLAY_LOOP_ALL, "ys.playLoop([...Array(60).keys()])")]:
        assert bytes(js(f"ys.buildFrame({call}, d.sno)", sno=framing.parse_frame(raw).sno)) == raw
    ack = js("ys.parseFrame(Uint8Array.from(d.b))", b=list(v.NOTIFY_ACK_OK))
    assert (ack["sno"], ack["cls"], ack["payload"]) == (0x57, 0x82, [0])


def test_still_upload_matches():
    frames = [framing.parse_frame(raw) for raw in v.UPLOAD_SLOT9_FRAMES]
    blob = b"".join(dict(framing.parse_tlvs(f.payload)).get(cmd.TAG_CHUNK_DATA, b"") for f in frames)
    page = list(ystp.decode(blob).pages[0])
    assert bytes(js("ys.encodeStill(Uint8Array.from(d.p), 64, 64)", p=page)) == blob
    ours = js("ys.graphicUpload(9, Uint8Array.from(d.b), 64, 64, {timestamp: 7})", b=list(blob))
    assert [bytes(p) for p in ours] == cmd.graphic_upload(9, blob, 64, 64, timestamp=7)
    assert [bytes(p) for p in ours[:-1]] == [f.payload for f in frames[:-1]]  # all but the app's own key


@pytest.mark.parametrize("colors", [1, 2, 3, 5, 17, 256, 257])
def test_every_colour_depth_matches(colors):
    page = bytes(b for i in range(64) for b in (i * 7 % colors % 256, i * 7 % colors // 256, 9)) * 64
    page = bytes(b for i in range(4096) for b in (i % colors % 256, i % colors // 256, 9)) if colors > 64 else page
    assert bytes(js("ys.encodeStill(Uint8Array.from(d.p), 64, 64)", p=list(page))) == ystp.encode([page], 64, 64)


@pytest.mark.parametrize("slot", [0, 8, 9, 58, 59])
def test_gif_and_text_uploads_match(slot):
    data = bytes(i * 31 % 256 for i in range(2500))
    ours = js("ys.graphicUpload(d.s, Uint8Array.from(d.b), 64, 64, {playSeconds: 53, timestamp: 1798400000})",
              s=slot, b=list(data))
    assert [bytes(p) for p in ours] == cmd.graphic_upload(slot, data, 64, 64, play_seconds=53, timestamp=1798400000)
    body = cmd.text_body("Hello 40C3!", color=(117, 181, 75))
    text = js("ys.textUpload(d.s, ys.textBody('Hello 40C3!', {color: [117, 181, 75]}), 64, 64)", s=slot)
    assert [bytes(p) for p in text[:-1]] == cmd.text_upload(slot, body, 64, 64)[:-1]


@pytest.mark.parametrize("text", ["thor", "Hi", "Wo gibt es Tschunk?", "ÄÖÜ äöü ß Größe 40C3 – (Jj) @ Saal Zuse, 23:42 Uhr?!"])
@pytest.mark.parametrize("style", ["loud", "quiet"])
def test_40c3_text_gif_decodes_to_the_drawn_frames(text, style):
    module = (MODULE.parent / "c3text.js").as_uri()
    code = f"""
        import * as c3 from {json.dumps(module)};
        const art = c3.renderText({json.dumps(text)}, {json.dumps(style)});
        console.log(JSON.stringify({{ frames: art.frames.map((f) => Array.from(f)), delay: art.delay,
            missing: c3.missing({json.dumps(text)}), gif: Array.from(c3.encodeGif(art, c3.COLORS.pink)) }}));
    """
    out = json.loads(subprocess.run(["node", "--input-type=module"], input=code, capture_output=True, text=True,
                                    check=True).stdout)
    palette = [(0, 0, 0), (0xEB, 0x5D, 0x9D), (0xDF, 0xEE, 0xD5)]
    gif = Image.open(io.BytesIO(bytes(out["gif"])))
    assert out["missing"] == [] and gif.size == (64, 64) and gif.n_frames == len(out["frames"])
    for i, frame in enumerate(out["frames"]):
        gif.seek(i)
        assert gif.info["duration"] == out["delay"] * 10
        assert gif.convert("RGB").tobytes() == bytes(b for v in frame for b in palette[v])


# --- scenes -------------------------------------------------------------------------------

SCENE = """
export default { name: "Test", mode: ["gif", "live", "preload"], seconds: 2, fps: 10, every: 60, end: "11:00",
  inputs: { who: "Größe" },
  draw({ g, t, now, until, inputs, mode }) {
    g.squares(1, "green", t); g.box(0, 8, 64, 20, "orange"); g.scroll(inputs.who + " long enough to scroll", 12, "black", t);
    g.text(String(until("11:00").minutes), 32, 40, "pink", { size: 2, align: "center" });
    g.icon("star", 40 - t * 4, 34, "teal"); g.pixel(0, 63, mode === "live" ? "white" : "#123456");
  } };
"""


def scene_js(body: str, **data):
    code = f"""
        import * as sc from {json.dumps((MODULE.parent / "scene.js").as_uri())};
        import * as ys from {json.dumps(MODULE.as_uri())};
        const d = {json.dumps(data)}, scene = sc.compileScene(d.scene), now = new Date(2026, 11, 28, 10, 40, 20);
        console.log(JSON.stringify(await (async () => {{ {body} }})(), (k, x) => ArrayBuffer.isView(x) ? Array.from(x) : x));
    """
    out = subprocess.run(["node", "--input-type=module"], input=code, capture_output=True, text=True)
    assert out.returncode == 0, out.stderr
    return json.loads(out.stdout)


def rgb_bytes(px):
    return bytes(b for v in px for b in (v >> 16, v >> 8 & 255, v & 255))


def test_scene_gif_decodes_to_the_drawn_frames():
    out = scene_js("""const o = { now, inputs: scene.inputs }, gif = sc.sceneGif(scene, o);
        return { gif: gif.data, seconds: gif.seconds, frames: [...Array(gif.count).keys()].map((i) =>
            sc.drawAt(scene, { ...o, t: i / 10, now: new Date(+now + i * 100) })) };""", scene=SCENE)
    gif = Image.open(io.BytesIO(bytes(out["gif"])))
    assert (gif.size, gif.n_frames, out["seconds"]) == ((64, 64), 20, 2)
    for i, px in enumerate(out["frames"]):
        gif.seek(i)
        assert gif.convert("RGB").tobytes() == rgb_bytes(px)


def test_live_rectangles_reproduce_every_frame():
    out = scene_js("""const seq = []; let prev = null;
        for (let i = 0; i < 12; i++) {
          const px = sc.drawAt(scene, { t: i / 3, now, inputs: scene.inputs, mode: "live" });
          seq.push({ px, sent: sc.diffRects(prev, px).map((r) => ys.drawRect(...r)) }); prev = px;
        }
        return { seq, same: sc.diffRects(prev, prev).length };""", scene=SCENE)
    assert out["same"] == 0
    screen = [0xFF00FF] * 4096  # unknown content at the start
    for step in out["seq"]:
        for raw in step["sent"]:
            value = framing.parse_tlvs(bytes(raw))[0][1]
            color, corners = tuple(value[1:4]), [int.from_bytes(value[i:i + 2], "little") for i in (5, 7, 9, 11)]
            assert bytes(raw) == cmd.draw_rect(*corners, color)
            for y in range(corners[1], corners[3] + 1):
                for x in range(corners[0], corners[2] + 1):
                    screen[y * 64 + x] = color[0] << 16 | color[1] << 8 | color[2]
        assert screen == step["px"]


def test_preload_steps_follow_the_clock():
    out = scene_js("""const p = sc.preloadSteps(scene, { now, inputs: scene.inputs, setup: 60 });
        const clock = (i) => p.at(i).toTimeString().slice(0, 8);
        return { count: p.count, times: [0, 1, p.count - 1].map(clock), seconds: [p.seconds(1), p.seconds(p.count - 1)],
            left: sc.until("11:00", p.at(1)).minutes };""", scene=SCENE)
    assert out == {"count": 20, "times": ["10:41:00", "10:42:00", "11:00:00"], "seconds": [60, 3600], "left": 18}


def test_long_preloads_get_coarser_far_from_the_end():
    out = scene_js("""const p = sc.preloadSteps(scene, { now: new Date(2026, 11, 27, 20, 36, 5), inputs: {}, setup: 90 });
        return { count: p.count, sum: [...Array(p.count - 1).keys()].slice(1).reduce((a, i) => a + p.seconds(i), 0),
            span: (p.at(p.count - 1) - p.at(1)) / 1000, last: p.seconds(p.count - 2), far: p.seconds(1) };""",
        scene=SCENE.replace('"11:00",\n', '"2026-12-28T11:00",\n'))
    assert out["count"] < 45 and out["sum"] == out["span"] and (out["last"], out["far"]) == (60, 3600)


def test_plan_picks_the_latest_entry_and_wraps_over_midnight():
    plan = 'export default { mode: "plan", plan: [{ at: "09:00", slot: 1, brightness: 9 }, { at: "18:00", slot: 3 }, { at: "23:30", brightness: 2 }] };'
    out = scene_js("return [[8, 0], [9, 0], [18, 5], [23, 45]].map(([h, m]) => sc.planAt(scene.plan, new Date(2026, 0, 1, h, m)));", scene=plan)
    assert out == [{"slot": 3, "brightness": 2}, {"slot": 1, "brightness": 9}, {"slot": 3, "brightness": 9}, {"slot": 3, "brightness": 2}]


def test_panel_clock_and_time_match_python():
    import datetime
    assert bytes(js("ys.clockBody('{hh}:{mm}', {color: [1, 2, 3]})")) == cmd.text_body("{hh}:{mm}", color=(1, 2, 3), clock_fields=True)
    assert bytes(js("ys.setTime(new Date(2026, 11, 28, 9, 5, 7, 123))")) == cmd.set_time(datetime.datetime(2026, 12, 28, 9, 5, 7, 123000))


def test_example_scenes_draw():
    for path in (MODULE.parent / "examples").glob("*.js"):
        assert any(scene_js("return sc.drawAt(scene, { now, inputs: scene.inputs });", scene=path.read_text()))
