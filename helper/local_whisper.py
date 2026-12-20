"""Mac の中で動く Whisper（mlx-whisper）。拡張から起動される常駐プロセス。
引数: モデルのフォルダ
stdin に {"file","prompt"} を1行送ると、stdout に {"text"} か {"error"} を1行返す。
"""
import json
import sys
import wave

import numpy as np

out = sys.stdout
sys.stdout = sys.stderr  # ライブラリの表示が応答に混ざらないようにする


def reply(obj):
    out.write(json.dumps(obj) + "\n")
    out.flush()


def load(path):
    with wave.open(path) as w:
        data = w.readframes(w.getnframes())
    return np.frombuffer(data, dtype=np.int16).astype(np.float32) / 32768.0


def main():
    import mlx_whisper

    model = sys.argv[1]

    def run(audio, prompt):
        r = mlx_whisper.transcribe(
            audio,
            path_or_hf_repo=model,
            language="ja",
            initial_prompt=prompt or None,
            condition_on_previous_text=False,
        )
        return r["text"].strip()

    run(np.zeros(16000, dtype=np.float32), "")  # モデルを先に読み込んでおく
    reply({"ready": True})
    for line in sys.stdin:
        try:
            req = json.loads(line)
            reply({"text": run(load(req["file"]), req.get("prompt"))})
        except Exception as e:  # 1回の失敗で常駐を止めない
            reply({"error": str(e)})


main()
