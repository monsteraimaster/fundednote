import os, json, urllib.request, urllib.error, re
REF="domljajbuqudirpwgdrb"; SB=f"https://{REF}.supabase.co"; LIVE="https://fundednote.in"
TOK=os.environ["SUPABASE_ACCESS_TOKEN"]
def http(url, method="GET", headers=None, body=None):
    h={"User-Agent":"Mozilla/5.0 fn-smoke"}; h.update(headers or {})
    data=json.dumps(body).encode() if body is not None else None
    if data: h["Content-Type"]="application/json"
    req=urllib.request.Request(url, data=data, method=method, headers=h)
    class NoRedir(urllib.request.HTTPRedirectHandler):
        def redirect_request(self,*a,**k): return None
    try:
        r=urllib.request.build_opener(NoRedir).open(req, timeout=40); return r.status, dict(r.headers), r.read()
    except urllib.error.HTTPError as e: return e.code, dict(e.headers), e.read()
def mgmt(path, method="GET", body=None):
    s,h,b=http("https://api.supabase.com/v1/projects/"+REF+path, method, {"Authorization":"Bearer "+TOK}, body); return s, json.loads(b or b"null")
def sql(q):
    s,r=mgmt("/database/query","POST",{"query":q}); assert s<300,(s,r); return r
def keys():
    s,r=mgmt("/api-keys?reveal=true"); d={k["name"]:k["api_key"] for k in r}; return d["anon"], d["service_role"]
R=[]
def ok(name, cond, note=""):
    R.append((name,bool(cond),note)); print(("PASS " if cond else "FAIL ")+name+(" — "+str(note) if note else ""))
