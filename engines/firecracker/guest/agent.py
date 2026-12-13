"""Guest agent: runs inside the MicroVM as PID 1's only job.

Reads the job from the second virtual disk, runs the program as an
unprivileged user and prints one result on the serial console, in lines that
the host recognises: SCB-READY, SCB-DATA <base64 chunk>..., SCB-END.
The agent never prints program output directly: it is always inside the
base64 payload, so a program cannot forge a marker.
"""
import base64
import json
import os
import resource
import signal
import subprocess
import sys
import threading
import time

TEST = os.environ.get("SCB_AGENT_TEST") == "1"  # host-side tests: no demotion
DRIVE = os.environ.get("SCB_AGENT_DRIVE", "/dev/vdb")
PYTHON = os.environ.get("SCB_AGENT_PYTHON", "/usr/local/bin/python3")
WORK = os.environ.get("SCB_AGENT_WORK", "/tmp/work")
NOBODY = 65534


def emit(line):
    sys.stdout.write(line + "\n")
    sys.stdout.flush()


def read_job():
    with open(DRIVE, "rb") as drive:
        raw = drive.read(512 * 1024)
    header, _, rest = raw.partition(b"\n")
    magic, length, timeout_ms, max_out, max_procs = header.decode().split()
    if magic != "SCB1":
        raise ValueError("bad job header")
    return rest[: int(length)], int(timeout_ms), int(max_out), int(max_procs)


def main():
    code, timeout_ms, max_out, max_procs = read_job()
    os.makedirs(WORK, exist_ok=True)
    path = os.path.join(WORK, "main.py")
    with open(path, "wb") as f:
        f.write(code)
    if not TEST:
        os.chown(WORK, NOBODY, NOBODY)
        os.chmod(WORK, 0o755)
        os.chmod(path, 0o644)

    def demote():
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        resource.setrlimit(resource.RLIMIT_NOFILE, (64, 64))
        resource.setrlimit(resource.RLIMIT_NPROC, (max_procs, max_procs))
        os.setgroups([])
        os.setgid(NOBODY)
        os.setuid(NOBODY)

    emit("SCB-READY")
    started = time.monotonic()
    proc = subprocess.Popen(
        [PYTHON, "-I", "-B", path],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        cwd=WORK,
        start_new_session=True,
        preexec_fn=None if TEST else demote,
        env={"PATH": "/usr/local/bin:/usr/bin:/bin", "LANG": "C.UTF-8", "PYTHONDONTWRITEBYTECODE": "1"},
    )

    state = {"timed_out": False, "truncated": False}
    buffers = {"out": bytearray(), "err": bytearray()}

    def kill_group():
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass

    def drain(name, stream):
        buf = buffers[name]
        while True:
            chunk = os.read(stream.fileno(), 65536)
            if not chunk:
                return
            room = max_out - len(buf)
            if len(chunk) > room:
                state["truncated"] = True
                kill_group()
            if room > 0:
                buf += chunk[:room]

    def on_timeout():
        state["timed_out"] = True
        kill_group()

    readers = [
        threading.Thread(target=drain, args=("out", proc.stdout), daemon=True),
        threading.Thread(target=drain, args=("err", proc.stderr), daemon=True),
    ]
    timer = threading.Timer(timeout_ms / 1000, on_timeout)
    for t in readers:
        t.start()
    timer.start()
    returncode = proc.wait()
    timer.cancel()
    kill_group()  # also removes children that kept the pipes open
    for t in readers:
        t.join(timeout=5)
    usage = resource.getrusage(resource.RUSAGE_CHILDREN)

    stderr = bytes(buffers["err"])
    result = {
        "exit": returncode if returncode >= 0 else None,
        "signal": -returncode if returncode < 0 else None,
        "timedOut": state["timed_out"],
        "truncated": state["truncated"],
        "oom": (returncode == -9 and not state["timed_out"] and not state["truncated"])
        or b"MemoryError" in stderr[-4096:],
        "stdout": base64.b64encode(bytes(buffers["out"])).decode(),
        "stderr": base64.b64encode(stderr).decode(),
        "cpuMs": int((usage.ru_utime + usage.ru_stime) * 1000),
        "peakKb": usage.ru_maxrss,
        "runMs": int((time.monotonic() - started) * 1000),
    }
    payload = base64.b64encode(json.dumps(result).encode()).decode()
    for i in range(0, len(payload), 900):
        emit("SCB-DATA " + payload[i : i + 900])
    emit("SCB-END")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:  # reported to the host, never to the program
        emit("SCB-ERROR " + type(error).__name__)
        raise
