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
