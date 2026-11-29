#!/usr/bin/env python3
"""Isolated restore drill: loads the machine-local backup export into a throwaway Postgres container
and compares per-table row counts and content hashes with the in-database backup schema.
Never connects to production for writes. Usage: python3 tests/restore_test.py <backup_dir>"""
import json, os, subprocess, sys, time
sys.path.insert(0, "/home/ubuntu/beta")
from common import sql  # read-only Management API helper (machine-local, not committed)

BK = sys.argv[1] if len(sys.argv) > 1 else "/home/ubuntu/backups/sec-20261129"
SCHEMA = "backup_20261129_sec"
N = "fn2-restore"
HASH = "select count(*)::int n, md5(coalesce(string_agg(md5(t::text), '' order by md5(t::text)), '')) h from {} t"

def psql(q, data=None):
    r = subprocess.run(["docker", "exec", "-i", N, "psql", "-U", "postgres", "-v", "ON_ERROR_STOP=1", "-qtAX", "-c", q] if data is None else
                       ["docker", "exec", "-i", N, "psql", "-U", "postgres", "-v", "ON_ERROR_STOP=1", "-qtAX"], input=data, capture_output=True, text=True)
    if r.returncode: raise RuntimeError(r.stderr)
    return r.stdout.strip()

subprocess.run(["docker", "rm", "-f", N], capture_output=True)
subprocess.run(["docker", "run", "-d", "--name", N, "-e", "POSTGRES_PASSWORD=x", "-e", "TZ=UTC", "postgres:16-alpine"], check=True, capture_output=True)
try:
    for _ in range(40):
        if subprocess.run(["docker", "exec", N, "pg_isready", "-U", "postgres"], capture_output=True).returncode == 0: break
        time.sleep(1)
    time.sleep(2)
    psql("alter database postgres set timezone to 'UTC'")
    psql(None, data="set timezone='UTC';\n" + open(os.path.join(BK, "schema.sql")).read())
    tables = [l.split("public.")[1].split(" ")[0] for l in open(os.path.join(BK, "schema.sql")) if l.startswith("create table")]
    ok = fail = 0
    for t in sorted(tables):
        rows = json.load(open(os.path.join(BK, t + ".json")))
        lit = json.dumps(rows).replace("$fnj$", "")
        psql(None, data=f"set timezone='UTC'; insert into public.{t} select * from jsonb_populate_recordset(null::public.{t}, $fnj${lit}$fnj$::jsonb);")
        a = psql("set timezone='UTC'; " + HASH.format("public." + t)).splitlines()[-1].split("|")
        b = sql(HASH.format(f"{SCHEMA}.{t}"))[0]
        same = int(a[0]) == b["n"] and a[1] == b["h"]
        ok += same; fail += not same
        print(f"{'PASS' if same else 'FAIL'} {t}: restored {a[0]} rows, backup {b['n']} rows, hash {'match' if a[1] == b['h'] else 'DIFF'}")
    print(f"\n{ok} / {ok + fail} tables restored identically")
    sys.exit(1 if fail else 0)
finally:
    subprocess.run(["docker", "rm", "-f", N], capture_output=True)
