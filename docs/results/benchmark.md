# Benchmark results

- Date: 2026-12-17T18:48:45.480Z
- Kernel: 7.3.6-200.fc44.x86_64
- CPU: Intel(R) Core(TM) i5-6300U CPU @ 2.40GHz x4, 7.6 GB RAM
- Virtualization of this machine (systemd-detect-virt): none (bare metal)
- Engines: sandbox, microvm; same guest-image Python in both
- Profile: 5000 ms, 128 MB, 32 processes
- Method: 30 measured runs per case and engine after 3 discarded warm-up runs; engines interleaved run by run to cancel drift; each run is a fresh environment destroyed afterwards

## Startup: print one line

```python
print("hello")
```

| Metric | Engine | n | Median | P95 | Min | Max | Mean | Std dev |
|---|---|--:|--:|--:|--:|--:|--:|--:|
| Total wall time (ms) | sandbox | 30 | 54.4 | 59.2 | 50.6 | 68.7 | 54.8 | 3.5 |
| Total wall time (ms) | microvm | 30 | 1157 | 1173 | 1121 | 1177 | 1154 | 12.8 |
| Startup (ms) | sandbox | 0 | n/a | | | | | |
| Startup (ms) | microvm | 30 | 1091 | 1103 | 1058 | 1105 | 1089 | 10.7 |
| Program time (ms) | sandbox | 30 | 52.5 | 57.5 | 48.0 | 67.0 | 53.2 | 3.5 |
| Program time (ms) | microvm | 30 | 65.0 | 70.5 | 55.0 | 72.0 | 64.8 | 3.9 |
| CPU time (ms) | sandbox | 30 | 30.0 | 40.0 | 30.0 | 50.0 | 31.3 | 4.3 |
| CPU time (ms) | microvm | 30 | 36.0 | 36.0 | 35.0 | 37.0 | 35.7 | 0.5 |
| Peak memory (KB) | sandbox | 30 | 9044 | 9096 | 8908 | 9128 | 9036 | 55.1 |
| Peak memory (KB) | microvm | 30 | 9760 | 9768 | 9744 | 9768 | 9760 | 6.3 |

Non-completed runs (excluded from statistics): sandbox: 0, microvm: 0

## CPU: integer loop (3M iterations)

```python
t = 0
for i in range(3_000_000):
    t += i * i
print(t)
```

| Metric | Engine | n | Median | P95 | Min | Max | Mean | Std dev |
|---|---|--:|--:|--:|--:|--:|--:|--:|
| Total wall time (ms) | sandbox | 30 | 867 | 909 | 792 | 920 | 858 | 43.6 |
| Total wall time (ms) | microvm | 30 | 1970 | 2006 | 1901 | 2026 | 1956 | 41.5 |
| Startup (ms) | sandbox | 0 | n/a | | | | | |
| Startup (ms) | microvm | 30 | 1087 | 1103 | 1062 | 1106 | 1087 | 8.2 |
| Program time (ms) | sandbox | 30 | 866 | 907 | 790 | 918 | 856 | 43.6 |
| Program time (ms) | microvm | 30 | 885 | 916 | 812 | 922 | 868 | 39.9 |
| CPU time (ms) | sandbox | 30 | 845 | 886 | 760 | 900 | 833 | 44.5 |
| CPU time (ms) | microvm | 30 | 854 | 886 | 777 | 892 | 836 | 40.9 |
| Peak memory (KB) | sandbox | 30 | 9038 | 9090 | 8912 | 9096 | 9020 | 55.2 |
| Peak memory (KB) | microvm | 30 | 9760 | 9768 | 9684 | 9768 | 9759 | 15.0 |

Non-completed runs (excluded from statistics): sandbox: 0, microvm: 0

## I/O: write and read 8 MB in /tmp

```python
import os
block = os.urandom(1024 * 1024)
with open('/tmp/bench.bin', 'wb') as f:
    for _ in range(8):
        f.write(block)
n = 0
with open('/tmp/bench.bin', 'rb') as f:
    while chunk := f.read(1024 * 1024):
        n += len(chunk)
print(n)
```

| Metric | Engine | n | Median | P95 | Min | Max | Mean | Std dev |
|---|---|--:|--:|--:|--:|--:|--:|--:|
| Total wall time (ms) | sandbox | 30 | 69.7 | 74.8 | 65.0 | 78.3 | 69.9 | 3.3 |
| Total wall time (ms) | microvm | 30 | 1184 | 1195 | 1162 | 1258 | 1185 | 16.1 |
| Startup (ms) | sandbox | 0 | n/a | | | | | |
| Startup (ms) | microvm | 30 | 1089 | 1100 | 1069 | 1155 | 1091 | 14.3 |
| Program time (ms) | sandbox | 30 | 68.0 | 72.5 | 64.0 | 76.0 | 68.3 | 3.1 |
| Program time (ms) | microvm | 30 | 92.5 | 101 | 88.0 | 102 | 93.3 | 3.6 |
| CPU time (ms) | sandbox | 30 | 40.0 | 50.0 | 40.0 | 60.0 | 44.7 | 5.7 |
| CPU time (ms) | microvm | 30 | 62.0 | 64.0 | 60.0 | 69.0 | 62.0 | 1.6 |
| Peak memory (KB) | sandbox | 30 | 11872 | 11914 | 11792 | 11916 | 11874 | 32.9 |
| Peak memory (KB) | microvm | 30 | 11624 | 11628 | 11604 | 11628 | 11621 | 6.0 |

Non-completed runs (excluded from statistics): sandbox: 0, microvm: 0

## Memory: allocate and touch 64 MB

```python
b = bytearray(64 * 1024 * 1024)
for i in range(0, len(b), 4096):
    b[i] = 1
print(len(b))
```

| Metric | Engine | n | Median | P95 | Min | Max | Mean | Std dev |
|---|---|--:|--:|--:|--:|--:|--:|--:|
| Total wall time (ms) | sandbox | 30 | 117 | 123 | 111 | 127 | 117 | 3.8 |
| Total wall time (ms) | microvm | 30 | 1298 | 1319 | 1270 | 1326 | 1298 | 12.6 |
| Startup (ms) | sandbox | 0 | n/a | | | | | |
| Startup (ms) | microvm | 30 | 1086 | 1104 | 1055 | 1110 | 1087 | 11.7 |
| Program time (ms) | sandbox | 30 | 115 | 121 | 109 | 125 | 115 | 3.8 |
| Program time (ms) | microvm | 30 | 212 | 218 | 199 | 229 | 211 | 5.8 |
| CPU time (ms) | sandbox | 30 | 90.0 | 100 | 80.0 | 100 | 91.7 | 4.6 |
| CPU time (ms) | microvm | 30 | 174 | 180 | 166 | 184 | 173 | 4.2 |
| Peak memory (KB) | sandbox | 30 | 74280 | 74348 | 74176 | 74352 | 74288 | 48.5 |
| Peak memory (KB) | microvm | 30 | 74212 | 74220 | 74192 | 74224 | 74211 | 8.0 |

Non-completed runs (excluded from statistics): sandbox: 0, microvm: 0

## Charts

![total](benchmark-total.svg)

![program](benchmark-program.svg)

![startup](benchmark-startup.svg)

![memory](benchmark-memory.svg)
