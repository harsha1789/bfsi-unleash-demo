#!/usr/bin/env python3
"""Seed a local Unleash (OSS) with the Meridian Bank BFSI demo: 6 regional banking apps,
flags targeted by country and customer tier.
Safe to re-run: anything that already exists is skipped. Existing context fields are only
extended (new legal values added); nothing used by other demos is removed.

Usage: python3 seed.py [--url http://localhost:4242] [--user admin] [--password unleash4all]
"""
import argparse
import http.cookiejar
import json
import os
import sys
import urllib.error
import urllib.request

PROJECT = "default"  # OSS has one project; bank flags use the "bank." prefix and tag domain:bfsi
REGIONS = ["GB", "US", "ZA", "IN", "AE", "SG"]
TIERS = ["standard", "premium"]

# Daily transfer limits per region, in local currency. Served as one JSON payload so a
# risk officer (or an agent) can change a single region's limit without a deploy.
TRANSFER_LIMITS = {"GB": 10000, "US": 15000, "ZA": 25000, "IN": 100000, "AE": 50000, "SG": 20000}


def json_payload(obj):
    return {"type": "json", "value": json.dumps(obj)}


def default_on():
    return {"on": True, "strategies": [{"name": "default"}]}


FLAGS = [
    {
        "name": "bank.ops.maintenance-banner",
        "type": "operational", "team": "platform",
        "description": "Planned-maintenance notice in every regional banking app.",
        "envs": {"development": default_on(), "production": {"on": False, "strategies": [{"name": "default"}]}},
    },
    {
        "name": "bank.payments.instant-pay",
        "type": "kill-switch", "team": "payments",
        "description": "Instant payments (Faster Payments / RTP / UPI). Kill switch if the payment gateway degrades.",
        "envs": {"development": default_on(), "production": default_on()},
    },
    {
        "name": "bank.lending.preapproved-loan",
        "type": "release", "team": "lending",
        "description": "Pre-approved personal loan offer. Released region by region: GB and IN first.",
        "envs": {"development": default_on(), "production": {"on": True, "strategies": [{
            "name": "default",
            "constraints": [{"contextName": "country", "operator": "IN", "values": ["GB", "IN"]}],
        }]}},
    },
    {
        "name": "bank.risk.ai-fraud-model-v2",
        "type": "release", "team": "risk",
        "description": "New AI fraud-scoring model. Gradual rollout across customers (sticky on userId); roll back to 0% instantly on false positives.",
        "envs": {"development": default_on(), "production": {"on": True, "strategies": [{
            "name": "flexibleRollout",
            "parameters": {"rollout": "10", "stickiness": "userId", "groupId": "bank.risk.ai-fraud-model-v2"},
        }]}},
    },
    {
        "name": "bank.risk.transfer-limits",
        "type": "permission", "team": "risk",
        "description": "Daily transfer limit per region as a JSON payload. Regulators change a limit: edit the payload, no release.",
        "envs": {"development": default_on(), "production": {"on": True, "strategies": [{
            "name": "flexibleRollout", "title": "Regional limits",
            "parameters": {"rollout": "100", "stickiness": "default", "groupId": "bank.risk.transfer-limits"},
            "variants": [{"name": "regional-limits", "weight": 1000, "weightType": "variable", "stickiness": "default",
                          "payload": json_payload(TRANSFER_LIMITS)}],
        }]}},
    },
    {
        "name": "bank.onboarding.video-kyc",
        "type": "release", "team": "onboarding",
        "description": "Video KYC for new customers. Piloting in India first.",
        "envs": {"development": default_on(), "production": {"on": True, "strategies": [{
            "name": "default",
            "constraints": [{"contextName": "country", "operator": "IN", "values": ["IN"]}],
        }]}},
    },
    {
        "name": "bank.insurance.travel-cover",
        "type": "release", "team": "insurance",
        "description": "Travel insurance cross-sell, premium customers only (segment).",
        "envs": {"development": default_on(), "production": {"on": True, "strategies": [{
            "name": "default", "segment": "bank-premium-customers"}]}},
    },
    {
        "name": "bank.cards.virtual-card-design",
        "type": "experiment", "team": "cards",
        "description": "A/B test: classic virtual card vs metal design.",
        "envs": {"development": default_on(), "production": {"on": True, "strategies": [{
            "name": "flexibleRollout",
            "parameters": {"rollout": "100", "stickiness": "userId", "groupId": "bank.cards.virtual-card-design"},
            "variants": [
                {"name": "classic", "weight": 500, "weightType": "variable", "stickiness": "userId",
                 "payload": {"type": "string", "value": "Classic"}},
                {"name": "metal", "weight": 500, "weightType": "variable", "stickiness": "userId",
                 "payload": {"type": "string", "value": "Metal"}},
            ],
        }]}},
    },
    {
        "name": "bank.ai.wealth-copilot",
        "type": "release", "team": "wealth",
        "description": "GenAI wealth copilot. Still being validated in development only.",
        "envs": {"development": default_on()},
    },
    {
        "name": "bank.legacy.netbanking-v1",
        "type": "release", "team": "platform",
        "description": "Old netbanking statements screen. Fully rolled out long ago; marked stale to show clean-up.",
        "stale": True,
        "envs": {"development": default_on(), "production": default_on()},
    },
]


class Api:
    def __init__(self, base):
        self.base = base.rstrip("/")
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

    def call(self, method, path, body=None):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base + path, data=data, method=method)
        if data is not None:
            req.add_header("Content-Type", "application/json")
        try:
            with self.opener.open(req) as res:
                raw = res.read()
                return res.status, json.loads(raw) if raw else None
        except urllib.error.HTTPError as err:
            raw = err.read()
            try:
                return err.code, json.loads(raw)
            except ValueError:
                return err.code, raw.decode(errors="replace")


def ok(status):
    return 200 <= status < 300


def step(label, status, body, skip_codes=(409,)):
    if ok(status):
        print(f"  ✓ {label}")
    elif status in skip_codes:
        print(f"  · {label} (already exists)")
    else:
        print(f"  ✗ {label}: HTTP {status} {body}")
        sys.exit(1)


def ensure_context(api, name, description, values):
    """Create the context field, or add any missing legal values to an existing one."""
    _, fields = api.call("GET", "/api/admin/context")
    existing = next((f for f in fields if f["name"] == name), None)
    if existing is None:
        step(name, *api.call("POST", "/api/admin/context", {
            "name": name, "description": description, "legalValues": [{"value": v} for v in values]}))
        return
    have = [v["value"] for v in existing.get("legalValues", [])]
    missing = [v for v in values if v not in have]
    if not missing:
        print(f"  · {name} (already has {', '.join(values)})")
        return
    body = {k: existing[k] for k in ("name", "description", "stickiness") if k in existing}
    body["legalValues"] = existing.get("legalValues", []) + [{"value": v} for v in missing]
    step(f"{name}: added {', '.join(missing)}", *api.call("PUT", f"/api/admin/context/{name}", body))


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--url", default="http://localhost:4242")
    p.add_argument("--user", default="admin")
    p.add_argument("--password", default="unleash4all")
    args = p.parse_args()

    api = Api(args.url)
    status, body = api.call("POST", "/auth/simple/login", {"username": args.user, "password": args.password})
    if not ok(status):
        sys.exit(f"Login failed: HTTP {status} {body}")
    print("Logged in.")

    print("Tag types:")
    step("team", *api.call("POST", "/api/admin/tag-types", {"name": "team", "description": "Owning team"}))
    step("domain", *api.call("POST", "/api/admin/tag-types", {"name": "domain", "description": "Demo domain / product line"}))

    print("Context fields:")
    ensure_context(api, "country", "Country / region of the banking app", REGIONS)
    ensure_context(api, "tier", "Customer tier", TIERS)

    print("Segment 'bank-premium-customers':")
    _, segs = api.call("GET", "/api/admin/segments")
    segment_ids = {s["name"]: s["id"] for s in segs["segments"]}
    if "bank-premium-customers" not in segment_ids:
        status, body = api.call("POST", "/api/admin/segments", {
            "name": "bank-premium-customers",
            "description": "Meridian Bank premium-tier customers",
            "constraints": [{"contextName": "tier", "operator": "IN", "values": ["premium"]}],
        })
        step("bank-premium-customers", status, body)
        segment_ids["bank-premium-customers"] = body["id"]
    else:
        print("  · bank-premium-customers (already exists)")

    base = f"/api/admin/projects/{PROJECT}/features"
    for flag in FLAGS:
        name = flag["name"]
        print(f"Flag {name}:")
        status, body = api.call("POST", base, {"name": name, "type": flag["type"], "description": flag["description"]})
        step("create", status, body)
        if not ok(status):
            continue  # leave existing flags exactly as they are
        for tag in ({"type": "team", "value": flag["team"]}, {"type": "domain", "value": "bfsi"}):
            step(f"tag {tag['type']}:{tag['value']}", *api.call("POST", f"/api/admin/features/{name}/tags", tag))
        for env, cfg in flag["envs"].items():
            for strat in cfg["strategies"]:
                payload = {k: strat[k] for k in ("name", "title") if k in strat}
                payload.update({"parameters": strat.get("parameters", {}), "constraints": strat.get("constraints", []),
                                "variants": strat.get("variants", [])})
                if "segment" in strat:
                    payload["segments"] = [segment_ids[strat["segment"]]]
                step(f"{env}: strategy {strat.get('title', strat['name'])}",
                     *api.call("POST", f"{base}/{name}/environments/{env}/strategies", payload))
            step(f"{env}: {'on' if cfg['on'] else 'off'}",
                 *api.call("POST", f"{base}/{name}/environments/{env}/{'on' if cfg['on'] else 'off'}"))
        if flag.get("stale"):
            step("mark stale", *api.call("PATCH", f"{base}/{name}", [{"op": "replace", "path": "/stale", "value": True}]))

    print("Frontend API token for the demo app:")
    _, tokens = api.call("GET", "/api/admin/api-tokens")
    existing = next((t for t in tokens["tokens"] if t["tokenName"] == "meridian-bank-demo-app"), None)
    if existing:
        token = existing["secret"]
        print("  · meridian-bank-demo-app (already exists)")
    else:
        status, body = api.call("POST", "/api/admin/api-tokens", {
            "tokenName": "meridian-bank-demo-app", "type": "frontend", "environment": "production", "projects": [PROJECT]})
        step("meridian-bank-demo-app", status, body)
        token = body["secret"]
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".demo-token"), "w") as fh:
        fh.write(token)
    print("\nDone. Token saved to .demo-token (used by server.mjs).")


if __name__ == "__main__":
    main()
