#!/usr/bin/env python3
"""Stand-in for Firecracker in host-side tests: reads the same config file, then runs
the real guest agent against the code drive and prints its serial output."""
import json, os, subprocess, sys, time
config = json.load(open(sys.argv[sys.argv.index("--config-file") + 1]))
drive = next(d["path_on_host"] for d in config["drives"] if d["drive_id"] == "code")
env = dict(os.environ, SCB_AGENT_TEST="1", SCB_AGENT_DRIVE=drive,
           SCB_AGENT_WORK=os.path.dirname(drive) + "/guest-work",
           SCB_AGENT_PYTHON=sys.executable)
agent = os.path.join(os.path.dirname(__file__), "../../../../engines/firecracker/guest/agent.py")
time.sleep(0.2)  # pretend to boot
sys.stdout.write("[    0.1] Linux version fake\r\n"); sys.stdout.flush()
subprocess.run([sys.executable, agent], env=env, check=False)
time.sleep(30)  # a real VM would still be running: the engine must kill it
