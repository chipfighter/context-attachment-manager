// Purpose: unit tests for the in-process Hermes Agent plugin (plugin/src/adapters/hermes):
// chat_completions, codex_responses, anthropic_messages (including thinking-signature guard),
// per-session isolation for concurrent sessions, tool guards, damaged index fail-open,
// image dimension parsing, and plugin register(ctx) wiring.
// Input: synthetic requests run through Python 3.10+ in an isolated temp cache directory. Output: test results.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { png } from "./testkit.ts";

const HERMES_ADAPTER_DIR = resolve(import.meta.dirname, "../../plugin/src/adapters/hermes");

function findPython(): { cmd: string; prefix: string[] } | null {
  const candidates: Array<{ cmd: string; prefix: string[] }> = [
    { cmd: "python3", prefix: [] },
    { cmd: "python", prefix: [] },
    { cmd: "py", prefix: ["-3"] },
  ];
  for (const candidate of candidates) {
    const probe = spawnSync(
      candidate.cmd,
      [...candidate.prefix, "-c", "import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)"],
      { encoding: "utf8", windowsHide: true, timeout: 5000 },
    );
    if (!probe.error && probe.status === 0) return candidate;
  }
  return null;
}

const PY_TEST_SCRIPT = String.raw`
import base64
import importlib.util
import json
import os
import struct
import sys
from pathlib import Path

adapter_dir = Path(sys.argv[1])
cache_root = Path(sys.argv[2])
red_b64 = sys.argv[3]
blue_b64 = sys.argv[4]
green_b64 = sys.argv[5]

# Load plugin/src/adapters/hermes as a real package so relative imports work.
pkg_name = "cam_hermes_plugin"
spec = importlib.util.spec_from_file_location(
    pkg_name,
    adapter_dir / "__init__.py",
    submodule_search_locations=[str(adapter_dir)],
)
assert spec and spec.loader
pkg = importlib.util.module_from_spec(spec)
sys.modules[pkg_name] = pkg
spec.loader.exec_module(pkg)

offload = sys.modules[f"{pkg_name}.offload"]
rewrite_llm_request = offload.rewrite_llm_request
fetch_images = offload.fetch_images
image_dimensions = offload.image_dimensions

CHAT_TOOL = [{"type": "function", "function": {"name": "cam_view_image", "description": "Fetch omitted images."}}]
DATA_URL = lambda b64: {"type": "image_url", "image_url": {"url": f"data:image/png;base64,{b64}"}}

# 1. Chat Completions 3-turn lifecycle + fetched copy omission on Turn 3
t1 = {
    "model": "m",
    "tools": CHAT_TOOL,
    "messages": [
        {"role": "user", "content": [{"type": "text", "text": "first"}, DATA_URL(red_b64)]},
    ],
}
assert rewrite_llm_request(t1, session_id="s-chat", api_mode="chat_completions", cache_root=cache_root) is None

t2 = {
    "model": "m",
    "tools": CHAT_TOOL,
    "messages": [
        {"role": "user", "content": [{"type": "text", "text": "first"}, DATA_URL(red_b64)]},
        {"role": "assistant", "content": "red"},
        {"role": "user", "content": [{"type": "text", "text": "second"}, DATA_URL(blue_b64)]},
    ],
}
out_t2 = rewrite_llm_request(t2, session_id="s-chat", api_mode="chat_completions", cache_root=cache_root)
assert out_t2 is not None
assert all(p["type"] == "text" for p in out_t2["messages"][0]["content"])
assert any("IMG-001" in p["text"] and "omitted" in p["text"] for p in out_t2["messages"][0]["content"])
assert any("Context Attachment Manager" in p["text"] for p in out_t2["messages"][0]["content"])
assert out_t2["messages"][2]["content"][1]["type"] == "image_url"

fetched = fetch_images("s-chat", ["IMG-001", "IMG-999"], cache_root)
assert isinstance(fetched, dict) and fetched.get("_multimodal") is True
assert fetched["content"][0]["text"].startswith("[Image IMG-001 fetched original")
assert fetched["content"][1]["image_url"]["url"] == f"data:image/png;base64,{red_b64}"
assert any("IMG-999" in p.get("text", "") for p in fetched["content"])

t2_step2 = {
    "model": "m",
    "tools": CHAT_TOOL,
    "messages": [
        *t2["messages"],
        {"role": "assistant", "content": None, "tool_calls": [{"id": "c1", "type": "function", "function": {"name": "cam_view_image", "arguments": '{"ids":["IMG-001"]}'}}]},
        {"role": "tool", "tool_call_id": "c1", "content": fetched["content"][:2]},
    ],
}
out_t2s2 = rewrite_llm_request(t2_step2, session_id="s-chat", api_mode="chat_completions", cache_root=cache_root)
assert out_t2s2 is not None
assert out_t2s2["messages"][-1]["content"][1]["type"] == "image_url", "fetched copy stays in current turn"

t3 = {
    "model": "m",
    "tools": CHAT_TOOL,
    "messages": [
        *t2_step2["messages"],
        {"role": "assistant", "content": "confirmed red"},
        {"role": "user", "content": [{"type": "text", "text": "done"}]},
    ],
}
out_t3 = rewrite_llm_request(t3, session_id="s-chat", api_mode="chat_completions", cache_root=cache_root)
assert out_t3 is not None
all_types = [p["type"] for m in out_t3["messages"] if isinstance(m.get("content"), list) for p in m["content"]]
assert "image_url" not in all_types, "turn 3 omits originals and earlier fetched copy"
assert any("fetched copy from turn 2 omitted" in p["text"] for p in out_t3["messages"][4]["content"])

# 2. Concurrent Session A vs Session B isolation (both hold IMG-001)
for sid, img in [("sess-a", red_b64), ("sess-b", green_b64)]:
    req = {
        "model": "m",
        "tools": CHAT_TOOL,
        "messages": [
            {"role": "user", "content": [{"type": "text", "text": "show"}, DATA_URL(img)]},
            {"role": "assistant", "content": "ok"},
            {"role": "user", "content": [{"type": "text", "text": "next"}]},
        ],
    }
    res = rewrite_llm_request(req, session_id=sid, api_mode="chat_completions", cache_root=cache_root)
    assert res is not None and any("IMG-001" in p["text"] for p in res["messages"][0]["content"])

fa = fetch_images("sess-a", ["IMG-001"], cache_root)
fb = fetch_images("sess-b", ["IMG-001"], cache_root)
assert fa["content"][1]["image_url"]["url"] == f"data:image/png;base64,{red_b64}"
assert fb["content"][1]["image_url"]["url"] == f"data:image/png;base64,{green_b64}"
assert "error" in json.loads(fetch_images("", ["IMG-001"], cache_root))
assert "error" in json.loads(fetch_images("sess-a", ["IMG-002"], cache_root))

# 3. Codex Responses API mode
resp_tools = [{"type": "function", "name": "cam_view_image", "description": "Fetch"}]
resp_t2 = {
    "model": "gpt",
    "tools": resp_tools,
    "input": [
        {"type": "message", "role": "user", "content": [{"type": "input_text", "text": "look"}, {"type": "input_image", "image_url": f"data:image/png;base64,{red_b64}"}]},
        {"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": "red"}]},
        {"type": "message", "role": "user", "content": [{"type": "input_text", "text": "recheck"}]},
        {"type": "function_call_output", "call_id": "f1", "output": [
            {"type": "input_text", "text": "[Image IMG-001 fetched original | turn 1 | 4x6]"},
            {"type": "input_image", "image_url": f"data:image/png;base64,{red_b64}"},
        ]},
    ],
}
out_resp2 = rewrite_llm_request(resp_t2, session_id="s-resp", api_mode="codex_responses", cache_root=cache_root)
assert out_resp2 is not None
assert out_resp2["input"][0]["content"][-1]["type"] == "input_text"
assert out_resp2["input"][3]["output"][1]["type"] == "input_image", "fetched copy stays in current turn"

resp_t3 = {
    **resp_t2,
    "input": [
        *resp_t2["input"],
        {"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": "done"}]},
        {"type": "message", "role": "user", "content": [{"type": "input_text", "text": "next"}]},
    ],
}
out_resp3 = rewrite_llm_request(resp_t3, session_id="s-resp", api_mode="codex_responses", cache_root=cache_root)
assert out_resp3 is not None
assert out_resp3["input"][3]["output"][1]["type"] == "input_text"
assert "fetched copy" in out_resp3["input"][3]["output"][1]["text"]

# 4. Anthropic Messages API mode + thinking-signature guard
ant_img = lambda b64: {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": b64}}
ant_tools = [{"name": "cam_view_image", "description": "Fetch"}]
ant_t2 = {
    "model": "claude",
    "tools": ant_tools,
    "messages": [
        {"role": "user", "content": [{"type": "text", "text": "look"}, ant_img(red_b64)]},
        {"role": "assistant", "content": [{"type": "text", "text": "red"}]},
        {"role": "user", "content": [{"type": "text", "text": "next"}]},
        {"role": "assistant", "content": [{"type": "tool_use", "id": "tu1", "name": "cam_view_image", "input": {"ids": ["IMG-001"]}}]},
        {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "tu1", "content": [
            {"type": "text", "text": "[Image IMG-001 fetched original | turn 1 | 4x6]"},
            ant_img(red_b64),
        ]}]},
    ],
}
out_ant2 = rewrite_llm_request(ant_t2, session_id="s-ant", api_mode="anthropic_messages", cache_root=cache_root)
assert out_ant2 is not None
assert all(b["type"] == "text" for b in out_ant2["messages"][0]["content"])
assert out_ant2["messages"][4]["content"][0]["content"][1]["type"] == "image", "current turn tool_result image kept"

ant_t3 = {
    "model": "claude",
    "tools": ant_tools,
    "messages": [
        *ant_t2["messages"],
        {"role": "assistant", "content": [{"type": "text", "text": "yes red"}]},
        {"role": "user", "content": [{"type": "text", "text": "move on"}]},
    ],
}
out_ant3 = rewrite_llm_request(ant_t3, session_id="s-ant", api_mode="anthropic_messages", cache_root=cache_root)
assert out_ant3 is not None
assert out_ant3["messages"][4]["content"][0]["content"][1]["type"] == "text"

# With a signed thinking block after an earlier message, Anthropic request MUST NOT be altered.
ant_thinking = {
    "model": "claude",
    "tools": ant_tools,
    "messages": [
        {"role": "user", "content": [{"type": "text", "text": "look"}, ant_img(red_b64)]},
        {"role": "assistant", "content": [{"type": "thinking", "thinking": "...", "signature": "sig"}, {"type": "text", "text": "red"}]},
        {"role": "user", "content": [{"type": "text", "text": "next"}]},
    ],
}
assert rewrite_llm_request(ant_thinking, session_id="s-ant-think", api_mode="anthropic_messages", cache_root=cache_root) is None

# 5. Tool guards (no tool / tool_choice none / forced other tool -> skip & cache nothing)
guard_root = cache_root / "guard-check"
for bad_req in [
    {**t2, "tools": []},
    {**t2, "tools": [{"type": "function", "function": {"name": "other"}}]},
    {**t2, "tool_choice": "none"},
    {**t2, "tool_choice": {"type": "function", "function": {"name": "other"}}},
]:
    assert rewrite_llm_request(bad_req, session_id="s-guard", api_mode="chat_completions", cache_root=guard_root) is None

# Chat nests the list and each function name. Responses uses flat fields.
for api, req in [("chat_completions", t2), ("codex_responses", resp_t2)]:
    def function(name):
        return {"type": "function", **({"function": {"name": name}} if api == "chat_completions" else {"name": name})}

    def restricted(tools, mode="auto"):
        allowed = {"mode": mode, "tools": tools}
        choice = {"type": "allowed_tools", **({"allowed_tools": allowed} if api == "chat_completions" else allowed)}
        return {**req, "tools": [*req["tools"], other], "tool_choice": choice}

    cam, other = function("cam_view_image"), function("other")
    wrong_shape = resp_tools if api == "chat_completions" else CHAT_TOOL
    for blocked in [restricted([other]), restricted([]), restricted([cam], "none"), restricted(None),
                    restricted(wrong_shape), restricted([{"type": "custom", "name": "cam_view_image"}])]:
        assert rewrite_llm_request(blocked, session_id="s-guard", api_mode=api, cache_root=guard_root) is None, api
    for mode in ["auto", "required"]:
        allowed_req = restricted([other, cam], mode)
        assert rewrite_llm_request(allowed_req, session_id=api, api_mode=api, cache_root=cache_root) is not None, api
assert not guard_root.exists()

# 6. Damaged index.json fails open
bad_store = offload.SessionImageStore(cache_root, "s-damaged")
bad_store.root.mkdir(parents=True, exist_ok=True)
bad_store.index_file.write_text("{not valid json", encoding="utf-8")
assert rewrite_llm_request(t2, session_id="s-damaged", api_mode="chat_completions", cache_root=cache_root) is None
assert "error" in json.loads(fetch_images("s-damaged", ["IMG-001"], cache_root))

# A new, empty image directory is valid. Losing its index after a write
# must never cause an old placeholder to return an unrelated image.
lost = offload.SessionImageStore(cache_root, "lost-index")
lost.images_dir.mkdir(parents=True)
wrapped = red_b64[:8] + "\r\n" + red_b64[8:]
assert lost.remember(wrapped, "image/png", 1)["id"] == "IMG-001"
assert lost.lookup("IMG-001")[1] == wrapped
lost.index_file.unlink()
assert rewrite_llm_request(t2, session_id="lost-index", api_mode="chat_completions", cache_root=cache_root) is None
assert not lost.index_file.exists()
assert "error" in json.loads(fetch_images("lost-index", ["IMG-001"], cache_root))

# 7. Image header dimensions (PNG, GIF, JPEG, WEBP VP8X)
assert image_dimensions(red_b64) == (4, 6)
gif_bytes = b"GIF89a" + struct.pack("<HH", 12, 8) + b"\x00\x00\x00"
assert image_dimensions(base64.b64encode(gif_bytes).decode()) == (12, 8)
jpeg_bytes = b"\xff\xd8\xff\xc0" + struct.pack(">HBHHB", 11, 8, 9, 16, 3) + b"\x00" * 6 + b"\xff\xd9"
assert image_dimensions(base64.b64encode(jpeg_bytes).decode()) == (16, 9)
webp_vp8x = b"RIFF" + struct.pack("<I", 22) + b"WEBPVP8X" + struct.pack("<I", 10) + b"\x00\x00\x00\x00" + (19).to_bytes(3, "little") + (9).to_bytes(3, "little")
assert image_dimensions(base64.b64encode(webp_vp8x).decode()) == (20, 10)

# 8. register(ctx) wires tool and llm_request middleware end-to-end
os.environ["HERMES_HOME"] = str(cache_root / "hermes-home")
registered_tools = {}
registered_mw = {}

class FakeCtx:
    def register_tool(self, **kw):
        registered_tools[kw["name"]] = kw
    def register_middleware(self, kind, fn):
        registered_mw[kind] = fn

pkg.register(FakeCtx())
assert "cam_view_image" in registered_tools
assert "llm_request" in registered_mw
mw_out = registered_mw["llm_request"](request=t2, session_id="s-ctx", api_mode="chat_completions")
assert mw_out is not None and "request" in mw_out
tool_out = registered_tools["cam_view_image"]["handler"]({"ids": ["IMG-001"]}, session_id="s-ctx")
assert isinstance(tool_out, dict) and tool_out.get("_multimodal") is True
assert tool_out["content"][1]["image_url"]["url"] == f"data:image/png;base64,{red_b64}"

# A Windows application profile can leave fewer than 100 characters for
# the session and the digest. The configured directory must still work.
deep_root = cache_root / ("nested-" * 18) / ("depth-" * 11)
assert rewrite_llm_request(t2, session_id="deep", api_mode="chat_completions", cache_root=deep_root)
assert fetch_images("deep", ["IMG-001"], deep_root)["content"][1] == DATA_URL(red_b64)

# 9. Replay identical histories in each wire format. Messages tool results
# must stay ahead of every other user block, including CAM's own note.
mark = {"type": "ephemeral", "ttl": "1h"}
for api, tools in [("chat_completions", CHAT_TOOL), ("codex_responses", resp_tools), ("anthropic_messages", ant_tools)]:
    responses = api == "codex_responses"
    messages = api == "anthropic_messages"
    field = "input" if responses else "messages"
    sid = "long-" + api

    def run(items, **extra):
        req = {field: items, "tools": tools, **extra}
        untouched = json.dumps(req)
        out = rewrite_llm_request(req, session_id=sid, api_mode=api, cache_root=cache_root)
        assert json.dumps(req) == untouched
        return (out or req)[field]

    def text(s):
        return {"type": "input_text" if responses else "text", "text": s}

    def img(raw=red_b64):
        if messages:
            part = ant_img(raw)
        elif responses:
            part = {"type": "input_image", "image_url": "data:image/png;base64," + raw}
        else:
            part = DATA_URL(raw)
        return {**part, "cache_control": mark}

    def user(*blocks):
        return {"role": "user", "content": list(blocks)}

    def step(num, size=1, name="screenshot", parts=None):
        ids = [f"call-{num}-{i}" for i in range(size)]
        parts = parts if parts is not None else [text("frame"), img()]
        if messages:
            return [{"role": "assistant", "content": [
                {"type": "tool_use", "id": key, "name": name, "input": {}} for key in ids]},
                user(*[{"type": "tool_result", "tool_use_id": key, "content": parts} for key in ids])]
        if responses:
            return [*[{"type": "function_call", "name": name, "call_id": key, "arguments": "{}"} for key in ids],
                    *[{"type": "function_call_output", "call_id": key, "output": parts} for key in ids]]
        return [{"role": "assistant", "tool_calls": [{"type": "function", "id": key,
                  "function": {"name": name, "arguments": "{}"}} for key in ids]},
                *[{"role": "tool", "tool_call_id": key, "content": parts} for key in ids]]

    def frames(n, start=0):
        return [item for i in range(start, start+n) for item in step(i)]

    def count(items):
        return json.dumps(items).count(red_b64)

    def result(item):
        return item["content"][0]["content"] if messages else item["output" if responses else "content"]

    long_text = text("x" * 16384)
    first = user(long_text, img())
    prompt = user(text("inspect"))
    split = [first, {"role": "assistant", "content": "ok"}, user(img(blue_b64)), user(img(green_b64)), prompt]
    out = run(split)
    assert out[0]["content"][0] == long_text and out[1:] == split[1:], api
    assert out[0]["content"][1] == text(offload.AUTO_NOTE)
    assert out[0]["content"][2]["cache_control"] == mark
    assert count(out) == 0
    for tail in [split[2:4], [prompt, *split[2:4]]]:
        assert run([*split[:2], *tail]) == [*out[:2], *tail]
        later = run([*split[:2], *tail, split[1], prompt])
        assert blue_b64 not in json.dumps(later) and green_b64 not in json.dumps(later)

    seq = [prompt, *frames(25)]
    for n, left in [(14, 14), (15, 5), (24, 14), (25, 5)]:
        assert count(run(seq[:1+2*n])) == left, (api, n)
    out = run(seq)
    assert out == run(seq) == run([*seq, *step(28, name="status", parts=[text("ok")])])[:len(seq)]
    assert run([*seq, prompt])[:41] == out[:41]
    assert count(run([*seq, prompt])) == 0
    assert result(out[2])[:2] == [text("frame"), text(offload.AUTO_NOTE)]
    assert result(out[2])[2]["cache_control"] == mark
    assert fetch_images(sid, ["IMG-001"], cache_root)["content"][1] == DATA_URL(red_b64)
    assert run(seq, tool_choice="none") == seq
    assert run(seq, tool_choice={"type": "unknown"}) == seq
    assert run(seq, tools=[]) == seq
    assert run(seq, tools=tools * 2) == seq
    assert run(seq[1:]) == seq[1:]

    def declared(schema):
        tool = json.loads(json.dumps(tools[0]))
        fn = tool.get("function", tool)
        fn["input_schema" if messages else "parameters"] = schema
        return [tool]

    valid = pkg.CAM_VIEW_IMAGE_SCHEMA["parameters"]
    assert run([first, prompt], tools=declared(valid)) != [first, prompt]
    for conflict in [{"properties": {"path": {"type": "string"}}, "additionalProperties": False},
                     {**valid, "required": ["ids", "path"]},
                     {**valid, "not": {"required": ["ids"]}},
                     {"properties": {"ids": {"type": "array", "items": {"type": "string", "enum": ["IMG-998"]}}}},
                     {"properties": {"ids": {"type": "string"}}},
                     {"properties": {"ids": {"type": "array", "items": {"type": "integer"}}}}]:
        assert run([first, prompt], tools=declared(conflict)) == [first, prompt]
    if responses:
        assert run(seq, previous_response_id="resp") == seq
        assert run(seq, conversation="conv") == seq
        edit = {"type": "custom_tool_call", "call_id": "edit", "name": "edit", "input": "x"}
        done = {"type": "custom_tool_call_output", "call_id": "edit", "output": "ok"}
        for middle in [[], [{"type": "reasoning", "summary": []}]]:
            grouped = [prompt, edit, *middle, *step(16), done, *frames(14)]
            assert run(grouped) == grouped

    # Image ten is one of three simultaneous results: retire twelve only
    # when there are at least five further screenshots.
    parallel = [prompt, *frames(9), *step(9, size=3), *frames(4, start=10)]
    assert run(parallel) == parallel
    assert count(run([*parallel, *step(14)])) == 5
    multi = [prompt, *frames(9), *step(9, parts=[img(), img()]), *frames(5, start=10)]
    assert count(run(multi)) == 5

    # A missing result, duplicate ID, failed result, retrieval, unsupported
    # content, or a different tool cannot push a fourteen-image turn over the edge.
    baseline = [prompt, *frames(14)]
    for flag in ["partial", "isError", "willContinue", "will_continue", "partial_args"]:
        partial = step(15, size=2)
        (partial[-1]["content"][0] if messages else partial[-1])[flag] = True
        assert run([*baseline, *partial]) == [*baseline, *partial]
    for tag in [{"timestamp_seconds": 3}, {"timestamp_seconds": 0}, {"timestampSeconds": 0}]:
        timed = step(15, parts=[{**img(), **tag}])
        assert run([*baseline, *timed]) == [*baseline, *timed]
        assert run([prompt, *timed, prompt]) == [prompt, *timed, prompt]
    audio = {"type": "input_audio", "input_audio": {"data": "AA==", "format": "wav"}}
    mixed_history = [prompt, *step(22, parts=[img(), audio]), prompt]
    assert run(mixed_history) == mixed_history
    bad_data = [user(text("broken"), img("not base64!!")), prompt]
    index = offload.SessionImageStore(cache_root, sid).index_file
    before = index.read_bytes()
    assert run(bad_data) == bad_data and index.read_bytes() == before
    failed = step(15)
    (failed[-1]["content"][0] if messages else failed[-1])["is_error"] = True
    incomplete = step(15, size=2)
    if messages:
        incomplete[-1]["content"].pop()
    else:
        incomplete.pop()
    fetched = [text("[Image IMG-001 fetched original | turn 1 | 4x6]"), img()]
    for extra in [step(0), failed, incomplete, step(15)[-1:], step(15, name="view_image"),
                  step(15, name="cam_view_image"), step(15, name="generate_image"),
                  step(15, parts=fetched), step(15, parts=[img(), {"type": "unsupported"}]),
                  step(15, parts=[img(red_b64 + "!")])]:
        trial = [*baseline, *extra]
        assert run(trial) == trial, api
    active = [prompt, *step(99, name="cam_view_image", parts=fetched), *frames(15)]
    assert run(active)[:3] == active[:3]
    assert result(run([*active, prompt])[2])[1]["cache_control"] == mark

    if messages:
        # A later independent turn is still eligible after the frozen prefix.
        for protected in [{"type": "thinking", "thinking": "...", "signature": "sig"},
                          {"type": "redacted_thinking", "data": "hidden"}]:
            frozen = [first, {"role": "assistant", "content": [protected, text("done")]}]
            assert run([*frozen, first, prompt]) == [*frozen, *run([first, prompt])]
            assert run([*frozen, *seq]) == [*frozen, *run(seq)]
        mixed = [prompt, *step(0)]
        mixed[-1]["content"].append(img(blue_b64))
        mixed[-1]["content"][0]["cache_control"] = mark
        mixed_out = run([*mixed, prompt])
        assert mixed_out[2]["content"][0]["cache_control"] == mark
        assert result(mixed_out[2])[1] == text(offload.AUTO_NOTE)
        assert blue_b64 not in json.dumps(mixed_out)

    # Do not advertise a damaged original or use it to reach the batch size.
    store = offload.SessionImageStore(cache_root, sid)
    blob = store.images_dir / offload.hashlib.sha256(red_b64.encode()).hexdigest()
    blob.write_text(blue_b64, encoding="ascii")
    assert run(seq) == seq and run([first, prompt]) == [first, prompt]
    assert "error" in json.loads(fetch_images(sid, ["IMG-001"], cache_root))

print("HERMES_PY_OK")
`;

test("hermes plugin: rewrites chat/responses/anthropic requests, isolates sessions, guards tools and thinking blocks", (t) => {
  const py = findPython();
  if (!py) {
    t.skip("Python 3.10+ not available in this environment");
    return;
  }
  const cache = mkdtempSync(join(tmpdir(), "cam-hermes-test-"));
  t.after(() => rmSync(cache, { recursive: true, force: true }));

  const red = png(4, 6, () => [255, 0, 0]).toString("base64");
  const blue = png(4, 6, () => [0, 0, 255]).toString("base64");
  const green = png(4, 6, () => [0, 255, 0]).toString("base64");

  const run = spawnSync(
    py.cmd,
    [...py.prefix, "-", HERMES_ADAPTER_DIR, cache, red, blue, green],
    { input: PY_TEST_SCRIPT, encoding: "utf8", windowsHide: true, timeout: 30_000, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } },
  );
  assert.ifError(run.error);
  assert.equal(run.status, 0, `Python test failed:\nSTDOUT:\n${run.stdout}\nSTDERR:\n${run.stderr}`);
  assert.match(run.stdout, /HERMES_PY_OK/);
});
