"""Worker without a public port: answers "ping" with "pong" and reports that it is alive.

Events come from a local source so the example runs without any external service:
a periodic self test, plus lines written to /tmp/eventos (try `echo ping > /tmp/eventos`
from the terminal).
"""

import json
import os
import queue
import signal
import threading
import time
from pathlib import Path

VERSION = json.loads(Path(__file__).with_name("version.json").read_text(encoding="utf-8"))
FIFO = Path("/tmp/eventos")
HEARTBEAT_SECONDS = 10
SELF_TEST_SECONDS = 15

events: "queue.Queue[str]" = queue.Queue()
stopping = threading.Event()


def read_fifo() -> None:
    if not FIFO.exists():
        os.mkfifo(FIFO)
    while not stopping.is_set():
        with FIFO.open(encoding="utf-8") as stream:
            for line in stream:
                events.put(line.strip())


def produce_self_test() -> None:
    while not stopping.wait(SELF_TEST_SECONDS):
        events.put("ping")


def main() -> None:
    signal.signal(signal.SIGTERM, lambda *_: stopping.set())
    signal.signal(signal.SIGINT, lambda *_: stopping.set())
    threading.Thread(target=read_fifo, daemon=True).start()
    threading.Thread(target=produce_self_test, daemon=True).start()
    print(f"bot-ping {VERSION['version']} iniciado", flush=True)
    events.put("ping")

    answered = 0
    next_heartbeat = time.monotonic()
    while not stopping.is_set():
        if time.monotonic() >= next_heartbeat:
            print("sinal de vida: processo ativo", flush=True)
            next_heartbeat += HEARTBEAT_SECONDS
        try:
            event = events.get(timeout=0.5)
        except queue.Empty:
            continue
        if event == "ping":
            answered += 1
            suffix = f" (resposta {answered})" if VERSION["count"] else ""
            print(f"evento ping recebido -> pong{suffix}", flush=True)
        elif event:
            print(f"evento ignorado: {event[:80]}", flush=True)
    print("encerrando de forma limpa", flush=True)


if __name__ == "__main__":
    main()
