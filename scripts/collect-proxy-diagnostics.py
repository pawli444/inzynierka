"""Bounded, read-only sample from the currently running private k6 fixture."""
import datetime
import json
import pathlib
import re
import subprocess
import sys

directory = pathlib.Path(sys.argv[1]).resolve()
root = pathlib.Path("testing/load-results").resolve()
if not directory.is_relative_to(root):
    raise ValueError("Only isolated load-results directories are supported")
log = (directory.parent / (directory.name + ".log")).read_text()
project = re.search(r'"project":"(nutriplan-load-[a-f0-9]{8})"', log)
if not project:
    raise ValueError("Private fixture project missing")
container = project[1] + "-tls-proxy-1"
template = '{"state":{{json .State}},"restartCount":{{.RestartCount}},"ulimits":{{json .HostConfig.Ulimits}},"imageId":{{json .Image}}}'
inspect = subprocess.run(["docker", "inspect", "--format", template, container],
                         capture_output=True, text=True, check=True, timeout=10)
logs = subprocess.run(["docker", "logs", "--since", "60s", "--tail", "3000", container],
                      stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True, timeout=10)
if logs.returncode:
    raise RuntimeError("Cannot read private proxy logs")
lines = logs.stderr.splitlines()
record = {"at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
          "container": container, **json.loads(inspect.stdout),
          "scope": "last 60 seconds, bounded to 3000 log lines; samples may overlap",
          "stderrLines": len(lines), "stderrSample": lines[-300:]}
with (directory / "proxy-diagnostics.jsonl").open("a") as file:
    file.write(json.dumps(record) + "\n")
print(json.dumps({"container": container, "stderrLines": len(lines),
                  "restartCount": record["restartCount"], "oomKilled": record["state"]["OOMKilled"]}))
