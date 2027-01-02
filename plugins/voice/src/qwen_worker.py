"""
Speech to text with Qwen3-ASR on Apple's MLX, kept loaded between recordings (app/server/src/plugins/voice/qwen.ts starts it).

One JSON object per line. In: {"id", "wav", "context", "language"}. Out: {"ready": true} once the model is loaded, then
{"id", "text", "language"} or {"id", "error"} for each request. It ends when its input closes, so it never outlives LazyWhale.
It reads only the model folder it is given and the wav files it is sent, and LazyWhale starts it with HF_HUB_OFFLINE=1.
"""
import json
import os
import sys

# Only answers may go to standard output: what a library prints goes to the error stream instead.
answers = os.fdopen(os.dup(1), "w", encoding="utf-8", buffering=1)
os.dup2(2, 1)


def answer(o):
    answers.write(json.dumps(o, ensure_ascii=False) + "\n")
    answers.flush()


def main():
    import mlx.core as mx
    from mlx_qwen3_asr import Session

    session = Session(sys.argv[1])
    answer({"ready": True})
    for line in iter(sys.stdin.readline, ""):
        if not line.strip():
            continue
        q = json.loads(line)
        try:
            r = session.transcribe(q["wav"], context=q.get("context") or "", language=q.get("language"))
            answer({"id": q["id"], "text": r.text, "language": r.language})
        except Exception as e:  # one bad recording must not end the worker
            answer({"id": q["id"], "error": f"{type(e).__name__}: {e}"})
        mx.clear_cache()


main()
