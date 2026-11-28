import subprocess, sys, json, pathlib
root = pathlib.Path(sys.argv[1]); muts = json.load(open(sys.argv[2]))
for m in muts:
    p = root / m['file']; src = p.read_text()
    if src.count(m['old']) != 1:
        print(f"{m['id']}\tBADPATTERN({src.count(m['old'])})"); continue
    p.write_text(src.replace(m['old'], m['new']))
    try:
        r = subprocess.run(['bun','test','test/unit'], cwd=root, capture_output=True, text=True, timeout=120)
        out = r.stdout + r.stderr
        fails = [l for l in out.splitlines() if l.strip().startswith('(fail)')]
        status = 'KILLED' if r.returncode != 0 else 'SURVIVED'
        print(f"{m['id']}\t{status}\t{len(fails)}\t{m['desc']}")
    finally:
        p.write_text(src)
