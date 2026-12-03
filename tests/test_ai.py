"""The AI layer, with the network replaced: every kind of service is asked correctly and its answer is read
correctly. Nothing leaves this machine and no key is needed."""
import json
import os
import sys
import tempfile

os.environ["PEAKCUT_DATA"] = tempfile.mkdtemp(prefix="pc-ai-")
os.environ["DATABASE_URL"] = ""
os.environ.update(PEAKCUT_AI_PROVIDER="gemini", PEAKCUT_AI_MODELS="model-a, model-b", PEAKCUT_AI_KEY="test-key-123456", PEAKCUT_AI_BASE_URL="")
sys.path.insert(0, ".")
from studio import ai, auth, brain, config, ctx, db, usage  # noqa: E402

db.init()
fails = []


def check(name, ok, extra=""):
    print(("PASS " if ok else "FAIL ") + name + (f"  {extra}" if extra and not ok else ""))
    ok or fails.append(name)


class Reply:
    def __init__(self, status, data):
        self.status_code, self._data, self.text = status, data, json.dumps(data)

    def json(self):
        return self._data


CLIP = {"start": 1, "end": 20, "score": 80, "hook": "WOW", "title": "t", "description": "d", "hashtags": ["a"], "reason": "r"}
seen = []


def fake_post(url, json=None, headers=None, timeout=None, **_k):  # noqa: A002
    seen.append((url, json, headers or {}))
    if url.endswith(":generateContent"):
        return Reply(200, {"candidates": [{"content": {"parts": [{"text": globals()["json_text"]([CLIP])}]}}],
                           "usageMetadata": {"promptTokenCount": 100, "totalTokenCount": 130}})
    if url.endswith("/chat/completions"):
        if "temperature" in json:                      # a model that refuses an extra setting: asked again without it
            return Reply(400, {"error": {"message": "temperature is not supported"}})
        return Reply(200, {"choices": [{"message": {"content": "```json\n" + globals()["json_text"]({"items": [CLIP]}) + "\n```"}}],
                           "usage": {"prompt_tokens": 90, "completion_tokens": 20}})
    if url.endswith("/messages"):
        return Reply(200, {"content": [{"type": "text", "text": "Here you go: " + globals()["json_text"]({"items": [CLIP]})}],
                           "usage": {"input_tokens": 70, "output_tokens": 10}})
    return Reply(404, {})


def json_text(x):
    return json.dumps(x)


ai.httpx.post = fake_post


def use(provider, base=""):
    config.AI_PROVIDER, config.AI_BASE_URL = provider, base
    seen.clear()


use("gemini")
out, sent, wrote = ai.call("model-a", "hello", brain.SCHEMA)
check("gemini: answer and tokens", out == [CLIP] and (sent, wrote) == (100, 30), str((out, sent, wrote)))
check("gemini: key in the header, schema passed as is", seen[0][2].get("x-goog-api-key") == "test-key-123456"
      and seen[0][1]["generationConfig"]["responseSchema"] is brain.SCHEMA and seen[0][0].endswith("/model-a:generateContent"))

for name, host in (("openai", "api.openai.com"), ("xai", "api.x.ai"), ("grok", "api.x.ai"), ("groq", "api.groq.com"), ("openrouter", "openrouter.ai")):
    use(name)
    out, sent, wrote = ai.call("model-a", "hello", brain.SCHEMA)
    check(f"{name}: answer unwrapped from a code fence, tokens read", out == [CLIP] and (sent, wrote) == (90, 20), str((out, sent, wrote)))
    check(f"{name}: right address, key as a bearer token", host in seen[0][0] and seen[0][2].get("Authorization") == "Bearer test-key-123456")
check("a refused extra setting is dropped and asked again", len(seen) == 2 and "temperature" not in seen[1][1])
check("the schema is told in the prompt for chat models", '"type": "array"' in seen[1][1]["messages"][0]["content"])

use("anthropic")
out, sent, wrote = ai.call("model-a", "hello", brain.SCHEMA)
check("anthropic: answer found inside a sentence, tokens read", out == [CLIP] and (sent, wrote) == (70, 10), str((out, sent, wrote)))
check("anthropic: key and version headers", seen[0][2].get("x-api-key") == "test-key-123456" and "anthropic-version" in seen[0][2])

use("custom", "http://127.0.0.1:1234/v1")
out, _s, _w = ai.call("model-a", "hello", brain.SCHEMA)
check("custom: uses the address from settings", seen[0][0] == "http://127.0.0.1:1234/v1/chat/completions" and out == [CLIP])

use("custom")
check("custom without an address is not ready", not ai.ready())
use("nonsense")
check("an unknown provider is not ready", not ai.ready())
use("ollama")
os.environ["PEAKCUT_AI_KEY"] = ""
config._kept.clear()
check("ollama needs no key", ai.ready() and ai.label().startswith("Ollama"))
out, _s, _w = ai.call("model-a", "hello", brain.SCHEMA)
check("ollama: no key header is sent", "Authorization" not in seen[0][2] and out == [CLIP])

# ---- a service that holds the line open without answering is given up on (that is what parked a video at 92%)
import time as _time
def parked(url, json=None, headers=None, timeout=None, **_k):  # noqa: A002
    _time.sleep(30)
ai.httpx.post = parked
os.environ["PEAKCUT_AI_SECONDS"] = "1"
t0 = _time.time()
try:
    ai.call("model-a", "hello", brain.SCHEMA)
    gave_up = ""
except ai.AIError as e:
    gave_up = str(e)
check("a parked AI call is given up on, not waited on for ever",
      "in time" in gave_up and _time.time() - t0 < 10, gave_up)
check("that message does not look like a busy server, so it is not retried three times",
      not any(x in gave_up for x in ("HTTP 429", "HTTP 5")), gave_up)
os.environ.pop("PEAKCUT_AI_SECONDS", None)
ai.httpx.post = fake_post
use("gemini")
check("gemini without a key is not ready", not ai.ready())
os.environ["PEAKCUT_AI_KEY"] = "test-key-123456"
config._kept.clear()

# ---- the whole path: a call is made for a user and shows up in their usage, and only theirs
u1, _ = auth._create("ai-one@example.com", "One", password_hash="x")
u2, _ = auth._create("ai-two@example.com", "Two", password_hash="x")
words = [{"w": f"word{i}", "s": i * 0.5, "e": i * 0.5 + 0.4} for i in range(120)]
with ctx.as_user(u1.id):
    usage.set_context(None, "A test video")
    import numpy as np
    clips, info = brain.find_clips(words, np.zeros(60), 60.0, title="T", uploader="U")
    check("clips come back through the whole path", len(clips) == 1 and clips[0]["hook"] == "WOW" and info["model"] == "model-a", str((clips, info)))
    s = usage.summary({})
    check("the call is in this user's usage", s["calls_total"] == 1 and s["tokens_total"] == 130 and s["recent"][0]["where"] == "A test video", str(s))
    check("usage says which AI is set", s["ready"] and s["provider"] == "Gemini" and s["model"] == "model-a")
with ctx.as_user(u2.id):
    check("another user sees none of it", usage.summary({})["calls_total"] == 0)

# ---- candidate test override tests new provider/model without modifying saved settings, and caps Ollama test budget
ai.save("openrouter", "google/gemini-2.5-flash", "", "or-saved-key-1234")
test_reqs = []
def test_probe_post(url, json=None, headers=None, timeout=None, **_k):  # noqa: A002
    test_reqs.append((url, json, headers or {}, timeout))
    if "reasoning_effort" in json:
        return Reply(400, {"error": {"message": "reasoning_effort is not supported"}})
    return Reply(200, {"choices": [{"message": {"content": '{"items": ["ok"]}'}}],
                       "usage": {"prompt_tokens": 12, "completion_tokens": 4}})
ai.httpx.post = test_probe_post
cand = ai.resolve({"provider": "ollama", "models": "qwen3.5:4b", "base_url": "http://127.0.0.1:11434/v1", "key": ""})
tres = ai.test(cand)
ai.httpx.post = fake_post
check("candidate ai.test tests the unsaved Ollama model cleanly", tres["ok"] and tres["model"] == "qwen3.5:4b" and tres["provider"] == "ollama", str(tres))
check("candidate ai.test does not overwrite saved openrouter config", ai.provider() == "openrouter" and ai.models() == ["google/gemini-2.5-flash"])
check("ollama test sets reasoning_effort=none initially, drops on 400, and caps max_tokens=128",
      len(test_reqs) == 2 and test_reqs[0][1].get("reasoning_effort") == "none" and "reasoning_effort" not in test_reqs[1][1] and test_reqs[0][1].get("max_tokens") == 128,
      str(test_reqs))
check("ai.explain with candidate settings identifies candidate provider",
      "Ollama" in ai.explain(ai.httpx.ConnectError("connection refused"), settings=cand))

# ---- clip_words moment isolation, polish_voiceover moment grounding, per-window checkpoints, and retry_job
from pathlib import Path  # noqa: E402
from studio import jobs  # noqa: E402

with ctx.as_user(u1.id):
    ai.save("openai", "model-a", "", "test-key-123456")
    # 1. polish_voiceover grounds on the trimmed clip's words
    polish_prompts = []
    def polish_post(url, json=None, headers=None, timeout=None, **_k):  # noqa: A002
        polish_prompts.append(json["messages"][0]["content"])
        return Reply(200, {"choices": [{"message": {"content": '{"script": "Refined narration for the exact moment."}'}}],
                           "usage": {"prompt_tokens": 15, "completion_tokens": 8}})
    ai.httpx.post = polish_post
    polished = brain.polish_voiceover("make it punchy", 15.0, words=[{"w": "clutch_only_phrase", "s": 502.0, "e": 503.0}], hook="WILD CLUTCH")
    ai.httpx.post = fake_post
    check("polish_voiceover embeds clip moment transcript in AI prompt",
          len(polish_prompts) == 1 and "clutch_only_phrase" in polish_prompts[0] and polished == "Refined narration for the exact moment.",
          str((polished, polish_prompts)))

    # 2. clip_words excludes double-offset words on piece-downloaded clips (src_offset > 0)
    jdir = Path(os.environ["PEAKCUT_DATA"]) / "clip-words-test"
    (jdir / "clips").mkdir(parents=True, exist_ok=True)
    (jdir / "words.json").write_text(json.dumps([
        {"w": "in_moment", "s": 505.0, "e": 506.0},
        {"w": "wrong_double_offset", "s": 997.0, "e": 998.0},
    ]), encoding="utf-8")
    mock_job = {"id": "jwords", "user": u1.id, "dir": str(jdir), "clips": []}
    mock_clip = {"id": "clip01", "start": 500.0, "end": 520.0, "src_offset": 492.0}
    sliced = jobs.clip_words(mock_job, mock_clip, 500.0, 520.0)
    check("clip_words isolates [start, end] cleanly without src_offset double-addition",
          [w["w"] for w in sliced] == ["in_moment"], str(sliced))

    # 3. find_clips skips completed windows in checkpoint and invokes on_window per new window
    seen_wins = []
    saved_ck = {"0.00-900.00": {"status": "done", "model": "model-a", "candidates": [dict(CLIP, start=10, end=25)]}}
    ck_words = [{"w": f"w{i}.", "s": float(i), "e": float(i) + 0.5} for i in range(960)]
    import numpy as _np
    def ck_post(url, json=None, headers=None, timeout=None, **_k):  # noqa: A002
        return Reply(200, {"choices": [{"message": {"content": json_text({"items": [dict(CLIP, start=850, end=870)]})}}],
                           "usage": {"prompt_tokens": 20, "completion_tokens": 10}})
    ai.httpx.post = ck_post
    ck_clips, ck_info = brain.find_clips(
        ck_words, _np.zeros(960), 960.0, max_clips=4, min_len=15, max_len=60,
        checkpoint=saved_ck, on_window=lambda k, v: seen_wins.append((k, v["status"]))
    )
    ai.httpx.post = fake_post
    check("find_clips skips done checkpoint window and resumes remaining window",
          len(seen_wins) == 1 and seen_wins[0] == ("840.00-960.00", "done") and ck_info["windows_done"] == 2 and len(ck_clips) == 2,
          str((seen_wins, ck_info, len(ck_clips))))

    # 4. retry_job retry_ai drops unedited acoustic clips, preserves AI/edited clips, and requeues cleanly
    rjob = jobs.create({"type": "url", "url": "https://example.com/v", "name": "v"}, {}, enqueue=False)
    rdir = Path(rjob["dir"])
    (rdir / "clips").mkdir(exist_ok=True)
    (rdir / "words.json").write_text('[{"w":"hi","s":1.0,"e":1.5}]', encoding="utf-8")
    (rdir / "clips" / "clip02.mp4").write_bytes(b"old")
    rjob.update(status="done", outcome="partial", done_blocks=1, ai={"model": None, "windows_failed": 1, "note": "loudness"}, clips=[
        {"id": "clip01", "start": 10, "end": 25, "status": "done", "file": "clip01.mp4", "version": 0, "artifact_revision": 0},
        {"id": "clip02", "start": 40, "end": 55, "status": "done", "file": "clip02.mp4", "selection_source": "acoustic", "version": 0, "artifact_revision": 0},
        {"id": "clip03", "start": 70, "end": 90, "status": "done", "file": "clip03.mp4", "selection_source": "acoustic", "version": 2, "artifact_revision": 2},
    ])
    jobs._q.discard_job(rjob["id"])
    retried = jobs.retry_job(rjob["id"], mode="retry_ai")
    jobs._q.discard_job(rjob["id"])
    check("retry_ai removes unedited acoustic clips, keeps AI & edited clips, and queues resume",
          [c["id"] for c in retried["clips"]] == ["clip01", "clip03"] and retried["status"] == "queued" and not (rdir / "clips" / "clip02.mp4").exists(),
          str((retried["clips"], retried["status"])))

    # 5. Arabic caption translation translates strictly to English even when AI merges lines in batch
    ar_words = [{"w": "أولاً", "s": 1.0, "e": 1.4}, {"w": "وقبل", "s": 1.4, "e": 1.8}, {"w": "كل", "s": 1.8, "e": 2.1}, {"w": "شيء", "s": 2.1, "e": 2.5}]
    def ar_post(url, json=None, headers=None, timeout=None, **_k):  # noqa: A002
        return Reply(200, {"choices": [{"message": {"content": '["First and foremost"]'}}],
                           "usage": {"prompt_tokens": 20, "completion_tokens": 5}})
    ai.httpx.post = ar_post
    en_out = brain.english_captions(ar_words, "ar", "AI talk")
    ai.httpx.post = fake_post
    check("english_captions turns Arabic strictly into English cleanly",
          " ".join(w["w"] for w in en_out) == "First and foremost" and not any(brain.roman.needs_roman(w["w"]) for w in en_out),
          str(en_out))

    # 6. polish_voiceover instructs AI to condense overlong draft to shortened trimmed duration
    polish_prompts.clear()
    ai.httpx.post = polish_post
    long_draft = " ".join(["word"] * 45)
    polished = brain.polish_voiceover(long_draft, 8.0, words=[{"w": "boom", "s": 10.0, "e": 10.4}], hook="Big moment")
    ai.httpx.post = fake_post
    check("polish_voiceover instructs tightening when draft exceeds trimmed clip max_words",
          bool(polished) and bool(polish_prompts) and "Tighten and condense" in polish_prompts[-1],
          str(polish_prompts[-1:] if polish_prompts else polished))

print("ALL PASSED" if not fails else f"{len(fails)} failed")
import shutil  # noqa: E402
db.engine.dispose()
shutil.rmtree(os.environ["PEAKCUT_DATA"], ignore_errors=True)
sys.exit(1 if fails else 0)
